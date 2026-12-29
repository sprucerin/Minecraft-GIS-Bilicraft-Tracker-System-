import type { Request } from "express";
import { setImmediate } from "node:timers/promises";
import { asPoint, fields, type Store } from "./store.ts";
import { AFK_MS, timeWindow, disconnected, type Point } from "../src/shared.ts";
import { label } from "./validation.ts";

// A missing boundary must never silently turn a viewport request into a world scan.

function windowFor(q: Request["query"]) {
  const values = ["minX", "maxX", "minZ", "maxZ"].map(key => {
    const raw = q[key];
    if (typeof raw !== "string" || !raw.trim() || !Number.isFinite(Number(raw))) throw Error("缺少有效的视野边界");
    return Number(raw);
  });
  const [x0, x1, z0, z1] = values;
  if (x0 >= x1 || z0 >= z1) throw Error("视野范围无效");
  const [from, to] = timeWindow(String(q.timeRange ?? "all"), Number(q.customStartTime), Number(q.customEndTime));
  return {
    values,
    where: [label(q.world), from, to, AFK_MS] as const
  };
}
const filter = "world=? AND endTime>=? AND timestamp<=? AND endTime-timestamp<? AND id NOT IN (SELECT pointId FROM clipped_idle)";
const rect = "x BETWEEN ? AND ? AND z BETWEEN ? AND ?";

// Only the data needed by one finished picture and its hover labels crosses
// the local connection. Repeated player names are replaced by small indices.

export function viewport(s: Store, q: Request["query"]) {
  const {
    values,
    where
  } = windowFor(q);
  const names = new Map<string, number>();
  const triples: number[] = [];
  const rows = s.sql("SELECT x,z,name FROM points WHERE " + filter + " AND " + rect);
  for (const row of rows.iterate(...where, ...values)) {
    const name = String(row.name);
    let id = names.get(name);
    if (id === undefined) {
      id = names.size;
      names.set(name, id);
    }
    triples.push(Number(row.x), Number(row.z), id);
  }
  return {
    names: [...names.keys()],
    triples,
    snapshotId: s.snapshotId
  };
}

// A box can extend beyond the saved image. Its per-player denominator still
// refers to the whole selected world and time window, never just the viewport.

export function areaCounts(s: Store, q: Request["query"], window = windowFor(q)) {
  const { values, where } = window;
  return s.sql("SELECT name, count(*) AS total, sum(" + rect + ") AS n FROM points WHERE " + filter + " GROUP BY name HAVING n>0").all(...values, ...where);
}

// Clip the same linear segment in time and on each horizontal axis. Both
// observations may lie outside the box even when most of the move is inside.
function travelMs(a:Point,b:Point,box:number[],from:number,to:number) {
  const dt=b.timestamp-a.endTime;
  if (dt<=0) return 0;
  let enter=Math.max(0,(from-a.endTime)/dt), exit=Math.min(1,(to-a.endTime)/dt);
  for (let i=0;i<4;i+=2) {
    const start=i===0?a.x:a.z, delta=(i===0?b.x:b.z)-start;
    if (!delta) {
      if (start<box[i] || start>box[i+1]) return 0;
    } else {
      const first=(box[i]-start)/delta, last=(box[i+1]-start)/delta;
      enter=Math.max(enter,Math.min(first,last));
      exit=Math.min(exit,Math.max(first,last));
    }
    if (enter>=exit) return 0;
  }
  return dt*(exit-enter);
}

export async function areaStats(s:Store,q:Request["query"],signal?:AbortSignal) {
  const window=windowFor(q);
  const {values:box,where:[world,from,to]}=window;
  const players=areaCounts(s,q,window);
  const version=s.generation;
  const blocked=new Set(s.cfg.blacklist.map(n=>n.toLowerCase()));
  const speed=s.cfg.teleportSpeedThreshold;
  const maxId=Number(s.sql("SELECT max(id) id FROM points").get()?.id??0);
  const select="SELECT "+fields+" FROM points WHERE name=? AND ";
  const before=s.sql(select+"timestamp<? AND id<=? ORDER BY timestamp DESC,id DESC LIMIT 1");
  const after=s.sql(select+"timestamp>? AND id<=? ORDER BY timestamp,id LIMIT 1");
  const chunk=s.sql(select+"(timestamp,id)>(?,?) AND timestamp<=? AND id<=? ORDER BY timestamp,id LIMIT 2048");
  let workMs=0, tick=performance.now();
  for(const player of s.all()){
    const {name}=player;
    if(blocked.has(name.toLowerCase()) || player.lastSeen<from || player.firstSeen>to)continue;
    let prev:Point|undefined;
    function add(p:Point) {
      if(p.world===world) {
        if(p.x>=box[0] && p.x<=box[1] && p.z>=box[2] && p.z<=box[3]) {
          workMs+=Math.max(0,Math.min(to,p.endTime)-Math.max(from,p.timestamp));
        }
        if(prev && !disconnected(prev,p,speed)) workMs+=travelMs(prev,p,box,from,to);
      }
      prev=p;
    }
    // Include the neighbours on both sides of the time window. Preserve
    // dimension changes by reading in player order before filtering on world.
    const left=before.get(name,from,maxId);
    if(left)add(asPoint(left));
    let time=from,id=0;
    while(true){
      signal?.throwIfAborted();
      if(version!==s.generation)throw Error("历史记录已更改，请重新统计");
      const rows=chunk.all(name,time,id,to,maxId);
      for(const row of rows)add(asPoint(row));
      if(performance.now()-tick>8){
        await setImmediate();
        tick=performance.now();
      }
      if(rows.length<2048)break;
      time=Number(rows.at(-1)!.timestamp);
      id=Number(rows.at(-1)!.id);
    }
    const right=after.get(name,to,maxId);
    if(right)add(asPoint(right));
  }
  if(version!==s.generation)throw Error("历史记录已更改，请重新统计");
  return {players,workMs:Math.round(workMs),from,to};
}
