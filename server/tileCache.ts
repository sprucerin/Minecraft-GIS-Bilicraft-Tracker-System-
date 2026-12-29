import {type MapStorage} from "./mapStorage.ts";
import {classify,SourceMetrics,type ProviderName} from "./sourceMetrics.ts";

export type TileImage = { bytes: Buffer; mime: string; etag?:string; modified?:string };
type Entry = { image?: TileImage; expires: number };
type Job = { result: Promise<TileImage>; callers: number };

export function missingTile() {
  return Object.assign(Error("当前位置没有瓦片"), { status: 404 });
}

// Limit compressed payload and entry count independently. Even a region consisting
// entirely of missing tiles cannot fill memory with negative cache keys.
export class TileCache {
  private entries = new Map<string, Entry>();
  private jobs = new Map<string, Job>();
  private waiting: {provider:ProviderName;stale:boolean;ready:()=>void}[] = [];
  private background=0;
  private diskHits=0;
  private limits={
    dynmap:{errors:0,quick:0,until:0,cap:4,running:0},
    railway:{errors:0,quick:0,until:0,cap:4,running:0}
  };
  private disk?:MapStorage;
  private metrics:SourceMetrics;
  private active = 0;
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private merged = 0;
  private errors = 0;
  private started = 0;
  private duration = 0;
  private version = 0;
  private limit: number;
  private capacity: number;
  private concurrency: number;

  constructor(limit = 128 * 1024 ** 2, capacity = 16384, concurrency = 6,disk?:MapStorage,metrics=new SourceMetrics()) {
    this.disk=disk;this.metrics=metrics;
    this.limit = limit;
    this.capacity = capacity;
    this.concurrency = concurrency;
  }
  clear() {
    this.version++;
    this.entries.clear();
    this.jobs.clear();
    this.bytes = 0;
    for(const state of Object.values(this.limits))Object.assign(state,{errors:0,quick:0,until:0,cap:4});
  }
  report() {
    return { bytes: this.bytes, limit: this.limit, entries: this.entries.size,
      hits: this.hits, misses: this.misses, merged: this.merged, errors: this.errors,
      disk:this.disk?.report(),diskHits:this.diskHits,limits:{dynmap:{...this.limits.dynmap,
        cap:this.metrics.pollUnhealthy?1:this.limits.dynmap.cap},railway:{...this.limits.railway}},
      active:this.active,queued:this.waiting.length,
      meanMs: this.started ? this.duration / this.started : null };
  }
  private put(key: string, image?: TileImage, ttl = image ? 300000 : 60000) {
    const size = image?.bytes.length ?? 0;
    if (size > this.limit) return;
    this.bytes -= this.entries.get(key)?.image?.bytes.length ?? 0;
    this.entries.delete(key);
    this.entries.set(key, { image, expires: Date.now() + ttl });
    this.bytes += size;
    while (this.bytes > this.limit || this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)?.image?.bytes.length ?? 0;
      this.entries.delete(oldest);
    }
  }
  async get(key:string,load:(old?:TileImage)=>Promise<TileImage>,signal?:AbortSignal,report?:(hit:boolean,stale:boolean)=>void,
      provider:ProviderName="dynmap",ttl=6*3600000):Promise<TileImage>{
    signal?.throwIfAborted();
    const channel=provider==="dynmap"?"dynmapTiles":"railwayTiles";
    const state=this.limits[provider];
    let old=this.entries.get(key);
    if(!old){
      const saved=this.disk?.read(key);
      if(saved?.mime==="missing" && saved.expires>Date.now()){
        this.diskHits++;
        old={expires:saved.expires};
        this.put(key,undefined,old.expires-Date.now());
      }else if(saved && ["image/png","image/jpeg","image/webp"].includes(saved.mime)){
        this.diskHits++;
        old={image:saved,expires:saved.expires};
        this.put(key,saved,old.expires-Date.now());
      }
    }
    const now=Date.now(),fresh=!!old && old.expires>now;
    const stale=!fresh && !!old?.image;
    report?.(fresh||stale,stale);
    this.metrics.cache(channel,fresh||stale,stale);
    if(fresh || stale){
      this.hits++;
      this.entries.delete(key);this.entries.set(key,old!);
      if(!old?.image)throw missingTile();
      if(fresh || this.jobs.has(key) || this.waiting.length>=64 || state.until>now ||
        provider==="dynmap" && this.metrics.pollUnhealthy)return old.image;
    }
    let job=this.jobs.get(key);
    if(job)this.merged++;
    else {
      if(state.until>now || this.waiting.length>=128){
        this.metrics.throttle(channel);
        throw Object.assign(Error("底图源暂缓访问"),{status:503});
      }
      if(!stale)this.misses++;
      const version=this.version;
      const result=this.schedule(provider,stale,async()=>{
        if(!job?.callers || version!==this.version)throw Error("地图请求已取消");
        if(state.until>Date.now() || stale && provider==="dynmap" && this.metrics.pollUnhealthy){
          this.metrics.throttle(channel);
          throw Object.assign(Error("底图源暂缓访问"),{status:503});
        }
        const start=performance.now();
        try{
          const image=await load(old?.image);
          this.metrics.record(channel,start);
          state.errors=0;
          if(performance.now()-start>1500 || provider==="dynmap" && this.metrics.pollUnhealthy){state.cap=3;state.quick=0}
          else if(++state.quick>=24){state.cap=Math.min(6,state.cap+1);state.quick=0}
          if(version===this.version){
            this.put(key,image,ttl);
            this.disk?.write(key,{...image,expires:Date.now()+ttl});
          }
          return image;
        }catch(error){
          const e=error as {status?:number;statusCode?:number;retryMs?:number};
          if(e.status===404){
            this.metrics.record(channel,start);
            state.errors=0;
            if(version===this.version){
              // Empty ocean / boundary cells are frequently requested at overview zoom.
              const lifetime=old?.image?300000:900000;
              this.put(key,old?.image,lifetime);
              if(!old?.image)this.disk?.write(key,{bytes:Buffer.alloc(0),mime:"missing",expires:Date.now()+lifetime});
            }
          }else{
            this.errors++;
            this.metrics.record(channel,start,classify(error),e.statusCode);
            state.cap=3;state.quick=0;
            if(++state.errors>=3 || e.status===429 || e.status===503){
              state.until=Math.max(state.until,Date.now()+Math.max(e.retryMs??0,Math.min(60000,10000*2**Math.min(3,Math.max(0,state.errors-3)))));
            }
            if(version===this.version && old?.image)this.put(key,old.image,60000);
          }
          throw error;
        }finally{
          this.duration+=performance.now()-start;
          this.started++;
        }
      }).finally(()=>{
        if(this.jobs.get(key)===job)this.jobs.delete(key);
      });
      job={result,callers:0};this.jobs.set(key,job);
    }
    job.callers++;
    if(stale){
      void job.result.catch(()=>{});
      return old!.image!;
    }
    const detach=()=>{job.callers--};
    signal?.addEventListener("abort",detach,{once:true});
    try{return await job.result}
    finally{signal?.removeEventListener("abort",detach)}
  }
  private available(provider:ProviderName,stale:boolean){
    if(stale && this.background)return false;
    const state=this.limits[provider];
    const cap=provider==="dynmap" && this.metrics.pollUnhealthy?1:state.cap;
    return this.active<this.concurrency && state.running<cap;
  }
  private async schedule(provider:ProviderName,stale:boolean,load:()=>Promise<TileImage>){
    await new Promise<void>(resolve=>{
      const ready=()=>{
        this.active++;this.limits[provider].running++;
        if(stale)this.background++;
        resolve();
      };
      if(this.available(provider,stale))ready();
      else this.waiting.push({provider,stale,ready});
    });
    try{return await Promise.resolve().then(load)}
    finally{
      this.limits[provider].running--;this.active--;
      if(stale)this.background--;
      while(this.active<this.concurrency){
        // A visible cold tile always takes precedence over refreshing a stale tile.
        let index=this.waiting.findIndex(item=>!item.stale && this.available(item.provider,false));
        if(index<0)index=this.waiting.findIndex(item=>this.available(item.provider,item.stale));
        if(index<0)break;
        this.waiting.splice(index,1)[0].ready();
      }
    }
  }
}
