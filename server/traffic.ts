import type {RequestHandler,Response} from "express";
import {percentiles} from "./sourceMetrics.ts";

type Totals={requests:number;elapsed:number;bytes:number;hits:number;lookups:number;errors:number};
const empty=():Totals & {times:number[]}=>({requests:0,elapsed:0,bytes:0,hits:0,lookups:0,errors:0,times:[]});
const hour=3600000;

// Counters are process-local. Never use raw URLs, names or query strings as dimensions.
export function traffic(){
  const started=Date.now();
  const endpoints=new Map<string,ReturnType<typeof empty>>();
  const buckets=new Map<number,number>();
  type Minute={at:number;requests:number;bytes:number;peak:number};
  const minutes=new Map<number,Minute>();
  let second=0,transferred=0,peak=0;
  const tabs=new Map<string,number>(),loads:number[]=[];
  function minute(at:number){
    const key=Math.floor(at/60000)*60000;
    let m=minutes.get(key);
    if(!m){
      minutes.set(key,m={at:key,requests:0,bytes:0,peak:0});
      for(const k of minutes.keys())if(k<=key-hour)minutes.delete(k);
    }
    return m;
  }
  function browser(tab?:string,load?:string){
    if(!tab || !/^[a-f0-9]{32}$/.test(tab))return;
    for(const [id,at] of tabs){
      if(Date.now()-at<=60000)break;
      tabs.delete(id);
    }
    tabs.delete(tab);
    if(tabs.size>=4096)tabs.delete(tabs.keys().next().value!);
    tabs.set(tab,Date.now());
    if(load && /^\d{1,6}$/.test(load) && Number(load)>0 && Number(load)<=180000){
      loads.push(Number(load));
      if(loads.length>512)loads.shift();
    }
  }
  const cache=new WeakMap<Response,boolean>();
  const observe=(role:"admin"|"visitor"):RequestHandler=>(req,res,next)=>{
    const start=performance.now();
    const api=req.path.startsWith("/api/");
    const asset=req.path.startsWith("/assets/");
    if(!api && !asset && req.path!=="/" && req.path!=="/index.html")return next();
    minute(Date.now()).requests++;
    let bytes=0;
    const count=(chunk:unknown,encoding:unknown)=>{
      if(req.method==="HEAD" || res.statusCode===304 || res.statusCode===204)return;
      const length=typeof chunk==="string"?Buffer.byteLength(chunk,typeof encoding==="string"?encoding as BufferEncoding:"utf8"):
        chunk instanceof Uint8Array?chunk.byteLength:0;
      if(!length)return;
      const now=Date.now(),s=Math.floor(now/1000),m=minute(now);
      if(s!==second){second=s;transferred=0}
      bytes+=length;m.bytes+=length;transferred+=length;
      m.peak=Math.max(m.peak,transferred);
      peak=Math.max(peak,transferred);
    };
    const write=res.write, end=res.end;
    res.write=function(this:Response,...args:Parameters<typeof write>){
      count(args[0],args[1]);
      return Reflect.apply(write,this,args);
    } as typeof write;
    res.end=function(this:Response,...args:Parameters<typeof end>){
      count(args[0],args[1]);
      return Reflect.apply(end,this,args);
    } as typeof end;
    const finish=()=>{
      res.off("finish",finish);
      res.off("close",finish);
      const path=api ? (typeof req.route?.path==="string" ? req.route.path : "/api/*") : asset?"/assets/*":"/";
      const key=role+" "+req.method+" "+path;
      const t=endpoints.get(key)??empty();
      t.requests++;
      const elapsed=performance.now()-start;
      t.elapsed+=elapsed;t.times.push(elapsed);
      if(t.times.length>512)t.times.shift();
      t.bytes+=bytes;
      if(res.statusCode>=400 || !res.writableFinished)t.errors++;
      if(cache.has(res)){
        t.lookups++;
        if(cache.get(res))t.hits++;
      }
      endpoints.set(key,t);
      const slot=Math.floor(Date.now()/hour)*hour;
      buckets.set(slot,(buckets.get(slot)??0)+bytes);
      for(const at of buckets.keys())if(at<=slot-24*hour)buckets.delete(at);
    };
    res.once("finish",finish);
    res.once("close",finish);
    next();
  };
  function report(){
    const slot=Math.floor(Date.now()/hour)*hour;
    const first=Math.max(slot-23*hour,Math.floor(started/hour)*hour);
    const hourly=Array.from({length:Math.max(1,1+Math.floor((slot-first)/hour))},(_,i)=>{
      const at=first+i*hour;
      return {at,bytes:buckets.get(at)??0};
    });
    const routes=[...endpoints].map(([key,{times,...t}])=>({key,...t,...percentiles(times),meanMs:t.elapsed/t.requests})).sort((a,b)=>b.bytes-a.bytes);
    const now=Date.now();
    for(const [id,at] of tabs)if(now-at>60000)tabs.delete(id);
    const current=minute(now).at;
    const perMinute=Array.from({length:Math.min(60,1+Math.floor(now/60000)-Math.floor(started/60000))},(_,i)=>{
      const at=current-i*60000;
      return minutes.get(at)??{at,requests:0,bytes:0,peak:0};
    });
    return {started,hourly,routes,perMinute,peak,activeTabs:tabs.size,
      mapLoad:{samples:loads.length,latest:loads.at(-1),...percentiles(loads)}};
  }
  return {observe,report,browser,cache:(res:Response,hit:boolean)=>cache.set(res,hit)};
}

// Store bounded serialized JSON, not player objects or SQLite handles.
export function responseCache(){
  const entries=new Map<string,{body:Buffer;until:number}>();
  const limit=12*1024*1024;
  let bytes=0;
  function lookup(key:string){
    const previous=entries.get(key);
    if(previous && previous.until>Date.now())return previous.body;
  }
  function cache(key:string,compute:()=>unknown){
    const previous=lookup(key);
    if(previous)return {body:previous,hit:true};
    const value=compute();
    const body=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));
    const now=Date.now();
    if(body.length<=limit/4 && key.length<=4096){
      for(const [k,item] of entries){
        if(k===key || item.until<=now || entries.size>=160 || bytes+body.length>limit){
          entries.delete(k);
          bytes-=item.body.length;
        }
      }
      entries.set(key,{body,until:now+15000});
      bytes+=body.length;
    }
    return {body,hit:false};
  }
  return Object.assign(cache,{lookup});
}
