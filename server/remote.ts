import { dynRoot, railRoot } from "./addresses.ts";
import { normalizeUUID } from "../src/shared.ts";
import { cleanDynmapLabel } from "../src/labels.ts";
import { object } from "./validation.ts";
import type { MapMarkerItem } from "../src/types.ts";
const cache = new Map<string, { time: number; value: unknown; etag?: string }>();
const requests = new Map<string, Promise<unknown>>();

export async function json(url: string, ttl = 300000, timeout = 20000) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.time < ttl) return hit.value;
  const active = requests.get(url);
  if (active) return active;
  const job = fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error",
    headers: hit?.etag ? { "If-None-Match": hit.etag } : undefined
  }).then(async response => {
    if (response.status === 304 && hit) {
      hit.time = Date.now();
      return hit.value;
    }
    if (!response.ok) throw Error("外部数据源返回 HTTP " + response.status);
    const value: unknown = await response.json();
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(url, { time: Date.now(), value, etag: response.headers.get("etag") ?? undefined });
    return value;
  }).finally(() => requests.delete(url));
  requests.set(url, job);
  return job;
}

// Dynmap publishes the actual world border independently of map zoom and tile origin.
export function worldBorder(world: string, areas: unknown) {
  const key = "_worldborder_" + world;
  if (!areas || typeof areas !== "object" || !Object.hasOwn(areas,key)) return;
  const border = (areas as Record<string,{x?:unknown;z?:unknown}>)[key];
  const {x,z} = border ?? {};
  if (!Array.isArray(x) || !Array.isArray(z) || x.length !== z.length ||
      x.length < 2 || x.length > 1024 || ![...x,...z].every(n=>Number.isFinite(n) && Math.abs(n)<=3e7)) return;
  const minX=Math.min(...x), maxX=Math.max(...x), minZ=Math.min(...z), maxZ=Math.max(...z);
  if (maxX>minX && maxZ>minZ) return {minX,maxX,minZ,maxZ};
}

export async function landmarks(world: string, site: string, refresh = false) {
  const data = object(await json(dynRoot(site) + "tiles/_markers_/marker_" + encodeURIComponent(world) + ".json", refresh ? 0 : 300000));
  const markers: MapMarkerItem[] = [];
  const bounds = worldBorder(world, (object(data.sets).markers as {areas?:unknown}|undefined)?.areas);
  for (const [key, raw] of Object.entries(object(data.sets))) {
    const items = object(raw).markers;
    if (!items) continue;
    for (const [id, value] of Object.entries(object(items))) {
      const m = object(value);
      if (typeof m.x !== "number" || typeof m.z !== "number") continue;
      const text = cleanDynmapLabel(String(m.label || String(m.desc ?? "").match(/<b>Name:<\/b>\s*([^<]+)/i)?.[1] || id));
      markers.push({
        id: key + "-" + id,
        x: m.x,
        z: m.z,
        y: Number(m.y ?? 64),
        label: text,
        cleanLabel: text,
        type: /gate|portal/i.test(key) ? "stargate" : "marker"
      });
    }
  }
  return {
    world,
    bounds,
    markers
  };
}

// Do not embed large base64 strings in every map response or persistent vector cache.
export function logoData(value: unknown) {
  if (typeof value !== "string" || value.length > 4 * 1024 * 1024) return;
  const prefix = /^data:(image\/(?:png|jpeg|webp|gif));base64,/i.exec(value);
  if (prefix) return { mime: prefix[1], body: value.slice(prefix[0].length) };
}

export const railwayKinds = ["geojson", "config", "lines", "systems", "stations"] as const;
export function railway(path: typeof railwayKinds[number], site: string, refresh = false) {
  if (!railwayKinds.includes(path)) throw Error("未知图层");
  return json(railRoot(site) + path, refresh ? 0 : 300000, path === "geojson" ? 45000 : 10000);
}

export async function officialUUID(name: string) {
  if (!/^[a-zA-Z0-9_]{1,16}$/.test(name)) return;
  try {
    const data = object(await json("https://api.mojang.com/users/profiles/minecraft/" + encodeURIComponent(name), 86400000));
    if (String(data.name).toLowerCase() === name.toLowerCase()) return normalizeUUID(data.id);
  } catch {
    return;
  }
}
