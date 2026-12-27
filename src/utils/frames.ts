import type { Bounds, Camera, ViewState } from "../map/coordinates";
import type { HeatStyle } from "./renderHeat";
import type { Range } from "./api";
export type Capture = {
  world: string;
  bounds: Bounds;
  at: number;
  picture: Blob | null;
};
export type HeatCapture = Capture & {
  kind: "heat";
  range: Range;
  style: HeatStyle;
  histogram?:Uint32Array;
  count?:number;
  points: Float64Array;
  names: string[];
};
type Saved = {
  tag: string;
  data: HeatCapture;
};

// One replaceable record per layer and world. Keep the current session usable
// even when IndexedDB is blocked or the browser declines a quota request.
const memory = new Map<string, Saved>();
let connection: Promise<IDBDatabase> | undefined;

function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("bilicraft-views", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("frames");
    req.onerror = req.onblocked = () => reject(Error("无法打开快照缓存"));
    req.onsuccess = () => {
      req.result.onversionchange = () => {
        req.result.close();
        connection = undefined;
      };
      resolve(req.result);
    };
  });
}

async function access(key: string, value?: Saved) {
  const db = await database();
  return new Promise<Saved | undefined>((resolve, reject) => {
    const tx = db.transaction("frames", value ? "readwrite" : "readonly");
    const table = tx.objectStore("frames");
    const request = value ? table.put(value, key) : table.get(key);
    tx.oncomplete = () => resolve(value ?? request.result);
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error("快照存储失败"));
  });
}

export async function savedFrame(key: string, tag: string) {
  if (memory.get(key)?.tag !== tag) {
    memory.delete(key);
    const saved = await access(key).catch(() => undefined);
    if (saved?.tag === tag && !memory.has(key)) memory.set(key, saved);
  }
  const found = memory.get(key);
  return found?.tag === tag ? found.data : undefined;
}

export async function saveFrame(key: string, tag: string, data: HeatCapture) {
  const value = {
    tag,
    data
  };
  memory.set(key, value);
  await access(key, value);
}

export function keepView(id: string, c: Camera) {
  const view = c.view;
  try {
    localStorage.setItem("bilicraft:camera:" + c.world, JSON.stringify({
      id,
      view
    }));
  } catch {}
}

export function previousView(id: string, world: string): ViewState | undefined {
  try {
    const {
      id: saved,
      view
    } = JSON.parse(localStorage.getItem("bilicraft:camera:" + world) || "{}");
    if (saved === id && Number.isFinite(view?.x) && Number.isFinite(view?.z) && view?.zoom >= .2 && view.zoom <= 4096) return view;
  } catch {}
}

export function boundQuery(b: Bounds) {
  return new URLSearchParams(Object.entries(b).map(([k, v]) => [k, String(v)])).toString();
}

// Compact linked lists avoid allocating several Maps and a JS object per point.
// Reuse this index across all cameras for the same set of points.

export function hoverBuckets(points:Float64Array){
  const head=new Map<number,number>(),next=new Int32Array(points.length/3);
  for(let i=0;i<points.length;i+=3){
    const key=Math.floor(points[i]/128)*1000000+Math.floor(points[i+1]/128);
    next[i/3]=head.get(key)??-1;
    head.set(key,i);
  }
  return {head,next};
}

export class HoverIndex {
  readonly positions: Float64Array;
  readonly names: string[];
  private head: Map<number, number>;
  private next: Int32Array;
  constructor(points: Float64Array, names: string[], buckets=hoverBuckets(points)) {
    this.positions = points;
    this.names = names;
    this.head = buckets.head;
    this.next = buckets.next;
  }
  hover(x: number, z: number) {
    let nearby = 0,
      name = "",
      best = Infinity;
    const points = this.positions;
    for (let u = Math.floor((x - 150) / 128); u <= Math.floor((x + 150) / 128); u++) for (let v = Math.floor((z - 150) / 128); v <= Math.floor((z + 150) / 128); v++) for (let i = this.head.get(u * 1000000 + v) ?? -1; i >= 0; i = this.next[i / 3]) {
      const d = (points[i] - x) ** 2 + (points[i + 1] - z) ** 2;
      if (d > 22500) continue;
      nearby++;
      if (d < best) {
        best = d;
        name = this.names[points[i + 2]];
      }
    }
    return {
      nearby,
      name
    };
  }
}

// Switching pages can reuse the index without keeping superseded frames alive.
const indices = new WeakMap<Float64Array, HoverIndex>();
export function hoverFor(snap: Pick<HeatCapture,"points"|"names">, buckets?:ReturnType<typeof hoverBuckets>) {
  let index = indices.get(snap.points);
  if (!index) {
    index = new HoverIndex(snap.points, snap.names, buckets);
    indices.set(snap.points, index);
  }
  return index.hover.bind(index);
}
