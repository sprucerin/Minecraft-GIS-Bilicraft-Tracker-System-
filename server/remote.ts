import { dynRoot, railRoot } from "./addresses.ts";
import { normalizeUUID } from "../src/shared.ts";
import { cleanDynmapLabel } from "../src/labels.ts";
import { object } from "./validation.ts";
import type { MapMarkerItem } from "../src/types.ts";
import {type MapStorage,conditional,validators} from "./mapStorage.ts";
import {classify,httpFailure,retryDelay,SourceMetrics,type ProviderName} from "./sourceMetrics.ts";

type CachedJSON={expires:number;value:unknown;etag?:string;modified?:string;geoVersion?:string};
export class Remote {
  private cache=new Map<string,CachedJSON>();
  private requests=new Map<string,Promise<unknown>>();
  private retry=new Map<string,number>();
  private geo?:{url:string;version:string;until:number};
  // Only the GeoJSON is covered by geoVersion. Expire this hint if /meta
  // goes away so the normal conditional TTL refresh still works.
  railVersion(root:string,version:string){
    this.geo={url:root+"geojson",version,until:Date.now()+150000};
  }
  hasRailVersion(root:string,version:string){
    return this.cache.get(root+"geojson")?.geoVersion===version;
  }
  private disk?:MapStorage;
  readonly metrics:SourceMetrics;
  private stop=new AbortController();
  constructor(disk?:MapStorage,metrics=new SourceMetrics()){this.disk=disk;this.metrics=metrics}
  close(){this.stop.abort()}
  get signal(){return this.stop.signal}
  private remember(url:string,item:CachedJSON){
    this.cache.delete(url);
    if(this.cache.size>=64)this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(url,item);
  }
  async json(url:string,ttl=300000,timeout=20000,source?:ProviderName,validate?:(v:unknown)=>void){
    this.signal.throwIfAborted();
    let hit=this.cache.get(url);
    if(!hit && source){
      const disk=this.disk?.read(url);
      if(disk?.mime==="application/json"){
        try{
          const value:unknown=JSON.parse(disk.bytes.toString());
          validate?.(value);
          hit={value,etag:disk.etag,modified:disk.modified,expires:disk.expires};
          this.remember(url,hit);
        }catch{/* Ignore unusable cache entries. */}
      }
    }
    const now=Date.now();
    const version=this.geo?.url===url && this.geo.until>now?this.geo.version:undefined;
    const current=version?hit?.geoVersion===version:!!hit && hit.expires>now;
    if(source)this.metrics.cache(source,!!hit,!!hit && !current);
    if(hit && ttl && current)return hit.value;
    if(hit && ttl && source==="dynmap" && this.metrics.pollUnhealthy)return hit.value;
    const active=this.requests.get(url);
    if(active)return hit && ttl && !version?hit.value:active;
    if((this.retry.get(url)??0)>now){
      if(hit)return hit.value;
      if(source)this.metrics.throttle(source);
      throw Error("数据源暂缓访问");
    }
    if(this.requests.size>=24){
      if(hit)return hit.value;
      throw Error("等待数据源响应");
    }
    const start=performance.now();
    const job=fetch(url,{signal:AbortSignal.any([this.signal,AbortSignal.timeout(timeout)]),
      redirect:"error",headers:conditional(hit)}).then(async r=>{
        const expires=Date.now()+(ttl||300000);
        const geoVersion=r.headers.get("x-geo-version")||version;
        if(r.status===304 && hit){
          hit.geoVersion=geoVersion;
          hit.expires=expires;
          if(source)this.disk?.write(url,{...hit,bytes:Buffer.from(JSON.stringify(hit.value)),mime:"application/json"});
          return hit.value;
        }
        if(!r.ok){
          await r.body?.cancel();
          throw Object.assign(httpFailure(r.status),{retryMs:retryDelay(r)});
        }
        const bytes=Buffer.from(await r.arrayBuffer());
        const value:unknown=JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,""));
        validate?.(value);
        const item={value,expires,geoVersion,...validators(r)};
        this.remember(url,item);
        if(source)this.disk?.write(url,{...item,bytes,mime:"application/json"});
        return value;
      }).then(value=>{
        if(source)this.metrics.record(source,start);
        this.retry.delete(url);
        return value;
      }).catch(e=>{
        if(source)this.metrics.record(source,start,classify(e),e.statusCode);
        if(this.retry.size>=128)this.retry.delete(this.retry.keys().next().value!);
        this.retry.set(url,Date.now()+Math.max(60000,e.retryMs??0));
        if(hit)return hit.value;
        throw e;
      }).finally(()=>this.requests.delete(url));
    this.requests.set(url,job);
    if(hit && ttl && !version){
      void job.catch(()=>{});
      return hit.value;
    }
    return job;
  }
}
const remote=new Remote();
export const json=remote.json.bind(remote);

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

export async function landmarks(world: string, site: string, refresh = false, client=remote) {
  const data = object(await client.json(dynRoot(site) + "tiles/_markers_/marker_" + encodeURIComponent(world) + ".json", refresh ? 0 : 900000,10000,"dynmap",v=>{object(object(v).sets)}));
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
export function railway(path: typeof railwayKinds[number], site: string, refresh = false, client=remote) {
  if (!railwayKinds.includes(path)) throw Error("未知图层");
  return client.json(railRoot(site)+path,refresh?0:900000,path==="geojson"?45000:10000,"railway",v=>{
    if(path==="geojson" && !Array.isArray(object(v).features))throw Error("铁路线数据无效");
    if(path==="config")object(v);
  });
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
