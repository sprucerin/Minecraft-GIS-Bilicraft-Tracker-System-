import type {RequestHandler,Response} from "express";

type Totals={requests:number;elapsed:number;bytes:number;hits:number;lookups:number;errors:number};
const empty=():Totals=>({requests:0,elapsed:0,bytes:0,hits:0,lookups:0,errors:0});
const hour=3600000;

// Counters are process-local. Never use raw URLs, names or query strings as dimensions.
export function traffic(){
  const started=Date.now();
  const endpoints=new Map<string,Totals>();
  const buckets=new Map<number,number>();
  const cache=new WeakMap<Response,boolean>();
  const observe=(role:"admin"|"visitor"):RequestHandler=>(req,res,next)=>{
    const start=performance.now();
    const api=req.path.startsWith("/api/");
    const asset=req.path.startsWith("/assets/");
    if(!api && !asset && req.path!=="/" && req.path!=="/index.html")return next();
    let bytes=0;
    const count=(chunk:unknown,encoding:unknown)=>{
      if(req.method==="HEAD" || res.statusCode===304 || res.statusCode===204)return;
      if(typeof chunk==="string")bytes+=Buffer.byteLength(chunk,typeof encoding==="string"?encoding as BufferEncoding:"utf8");
      else if(chunk instanceof Uint8Array)bytes+=chunk.byteLength;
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
      t.elapsed+=performance.now()-start;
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
    const routes=[...endpoints].map(([key,t])=>({key,...t,meanMs:t.elapsed/t.requests})).sort((a,b)=>b.bytes-a.bytes);
    return {started,hourly,routes};
  }
  return {observe,report,cache:(res:Response,hit:boolean)=>cache.set(res,hit)};
}

// Store bounded serialized JSON, not player objects or SQLite handles.
export function responseCache(){
  const entries=new Map<string,{body:Buffer;until:number}>();
  const limit=12*1024*1024;
  let bytes=0;
  return (key:string,compute:()=>unknown)=>{
    const now=Date.now();
    const previous=entries.get(key);
    if(previous && previous.until>now)return {body:previous.body,hit:true};
    const body=Buffer.from(JSON.stringify(compute()));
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
  };
}
