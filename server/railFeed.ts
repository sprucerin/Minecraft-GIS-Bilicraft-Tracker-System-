import type {ServerStatus} from "../src/types.ts";
import {maxRideGap} from "../src/ride.ts";
import {normalizeUUID} from "../src/shared.ts";
import {railRoot} from "./addresses.ts";
import {railway,type Remote} from "./remote.ts";
import {classify,httpFailure,retryDelay} from "./sourceMetrics.ts";
import type {Train} from "./rideRoute.ts";

export type RailStatus=NonNullable<ServerStatus["railMonitor"]>;
export const initialRailStatus=():RailStatus=>({
  mode:"idle",at:0,trains:0,riders:0,failed:false,geometry:false,
  reconnects:0,rejected:0,polls:0,pollErrors:0
});
const cap=4*1024**2;
type Receiver={
  status:RailStatus;
  receive:(trains:Map<string,Train>,time:number,changed?:Set<string>)=>void;
  interrupt:()=>void;
  network:(v:unknown)=>void;
  lineNames:(v:unknown)=>void;
};
const validCoord=(v:number)=>Number.isFinite(v) && Math.abs(v)<=3e7;
export function snapshots(value:unknown){
  if(!Array.isArray(value) || value.length>1000)throw Error("列车快照无效");
  const trains=new Map<string,Train>();
  for(const t of value){
    if(!t || typeof t.trainId!=="string" || !t.trainId || trains.has(t.trainId) ||
      typeof t.world!=="string" || !validCoord(t.head?.x) || !validCoord(t.head?.z) ||
      !Array.isArray(t.passengers) || t.passengers.length>500 ||
      t.passengers.some((p:Train["passengers"][number])=>!p || typeof p.name!=="string" && !normalizeUUID(p.uuid)) ||
      [t.routeNodeIds,t.routeLineIds].some(ids=>ids!=null && (!Array.isArray(ids) || ids.length>4096 ||
        ids.some((id:unknown)=>typeof id!=="string" && id!=null))))throw Error("列车快照无效");
    trains.set(t.trainId,t);
  }
  return trains;
}

// The public socket and HTTP snapshots have one owner. A new connection
// takes over only after its full snapshot has been checked and applied.
export class RailFeed {
  private root:string;
  private site:string;
  private target:Receiver;
  private remote?:Remote;
  private stop=new AbortController();
  private ws?:WebSocket;
  private watchdog?:NodeJS.Timeout;
  private retry?:NodeJS.Timeout;
  private refresh?:NodeJS.Timeout;
  private pollTimer?:NodeJS.Timeout;
  private polling?:AbortController;
  private failures=0;
  private retries=0;
  private httpAfter=0;
  private geoAt=0;
  private linesAt=0;
  private graph?:unknown;
  private loadedVersion="";
  constructor(site:string,target:Receiver,remote?:Remote){
    this.root=railRoot(site);
    this.site=site;
    this.target=target;
    this.remote=remote;
  }
  private get status(){return this.target.status}
  start(){
    this.status.mode="connecting";
    // Slow handshakes must not stall recording on an older installation.
    this.pollTimer=setTimeout(()=>void this.poll(),2500);
    void this.metadata();
    void this.connect();
  }
  cancel(){
    this.stop.abort();
    this.polling?.abort();
    clearTimeout(this.pollTimer);
    clearTimeout(this.retry);
    clearTimeout(this.refresh);
    clearTimeout(this.watchdog);
    const socket=this.ws;
    this.ws=undefined;
    socket?.close();
  }
  private async json(path:string,signal:AbortSignal){
    const res=await fetch(this.root+path,{
      headers:{Accept:"application/json","Cache-Control":"no-cache"},redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])
    });
    if(!res.ok || !res.body || Number(res.headers.get("content-length"))>cap){
      const retryMs=retryDelay(res);
      await res.body?.cancel();
      throw Object.assign(httpFailure(res.status),{retryMs});
    }
    const reader=res.body.getReader(),chunks:Uint8Array[]=[];
    let size=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>cap){await reader.cancel();throw Error("铁路数据过大")}
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  private async metadata(){
    const {signal}=this.stop,remote=this.remote,started=Date.now(),clock=performance.now();
    let interval=60000,version="";
    try{
      const meta=await this.json("meta",signal);
      if(signal.aborted)return;
      if(typeof meta?.online!=="boolean" || !Number.isSafeInteger(meta.serverTime))throw Error("铁路状态无效");
      const now=Date.now();
      this.status.metaAt=now;
      this.status.clockOffset=Math.round(meta.serverTime-(started+now)/2);
      this.status.pluginOnline=meta.online;
      if(!meta.online){
        interval=15000;
        this.target.interrupt();
        this.status.trains=0;
        this.status.riders=0;
      }
      if(typeof meta.geoVersion==="string" && meta.geoVersion.length<=160)version=meta.geoVersion;
      this.status.geoVersion=version||undefined;
      if(version)remote?.railVersion(this.root,version);
      remote?.metrics.record("railway",clock);
    }catch(err){
      if(signal.aborted)return;
      const e=err as {retryMs?:number;statusCode?:number};
      remote?.metrics.record("railway",clock,classify(err),e.statusCode);
      interval=Math.max(interval,e.retryMs??0);
      this.status.pluginOnline=undefined;
      this.status.clockOffset=undefined;
    }
    this.refresh=setTimeout(()=>void this.metadata(),interval);
    if(!remote)return;
    const now=Date.now();
    if(now>=this.linesAt){
      void railway("lines",this.site,false,remote).then(v=>{
        if(!signal.aborted){this.target.lineNames(v);this.linesAt=Date.now()+900000}
      }).catch(()=>{});
    }
    if(version ? !this.graph || !remote.hasRailVersion(this.root,version) || this.loadedVersion!==version : now>=this.geoAt){
      try{
        const data=await railway("geojson",this.site,false,remote);
        if(signal.aborted)return;
        if(data!==this.graph){this.target.network(data);this.graph=data}
        if(version && remote.hasRailVersion(this.root,version))this.loadedVersion=version;
        this.geoAt=Date.now()+900000;
      }catch{ /* Continue tracking unsnapped, retry on the next metadata tick. */ }
    }
  }
  private async connect(){
    let url=new URL("realtime",this.root);
    if(this.remote){
      try{
        const cfg=await railway("config",this.site,false,this.remote) as {realtimeWsPath?:string};
        if(cfg.realtimeWsPath){
          const configured=new URL(cfg.realtimeWsPath,this.root);
          if(configured.origin===url.origin && !configured.username && !configured.password &&
            !configured.hash && !configured.pathname.includes("/internal/"))url=configured;
        }
      }catch{ /* Older sites use the default public endpoint. */ }
    }
    if(this.stop.signal.aborted)return;
    url.protocol=url.protocol==="https:"?"wss:":"ws:";
    let socket:WebSocket;
    try{socket=this.ws=new WebSocket(url.href)}
    catch{this.fallback();return}
    const drop=()=>{
      if(socket!==this.ws)return;
      this.ws=undefined;
      clearTimeout(this.watchdog);
      socket.close();
      this.fallback();
    };
    socket.onclose=socket.onerror=drop;
    this.watchdog=setTimeout(drop,8000);
    let trains:Map<string,Train>|undefined;
    let offset=0,last=0,lastUpdate=0;
    socket.onmessage=event=>{
      if(this.ws!==socket)return;
      try{
        if(typeof event.data!=="string" || Buffer.byteLength(event.data)>cap)throw Error("列车消息过大");
        const {type,data,ts}=JSON.parse(event.data);
        if(!Number.isSafeInteger(ts) || ts<=0)throw Error("时间无效");
        const now=Date.now();
        if(ts<last){this.status.rejected++;return}
        if(type==="snapshot"){
          trains=snapshots(data);
          offset=this.status.clockOffset!=null && Math.abs(now-ts+this.status.clockOffset)<2000
            ? -this.status.clockOffset : now-ts;
        }else if(!trains)throw Error("缺少列车快照");
        let changed:Set<string>|undefined;
        if(type==="update"){
          const incoming=snapshots(data);
          changed=new Set(incoming.keys());
          for(const [id,t] of incoming)trains.set(id,t);
          if(trains.size>1000)throw Error("列车数量异常");
        }else if(type==="remove"){
          if(!Array.isArray(data) || data.length>1000 || data.some(id=>typeof id!=="string"))throw Error("移除消息无效");
          changed=new Set(data);
          for(const id of data)trains.delete(id);
        }else if(type!=="snapshot" && type!=="ping")throw Error("未知列车消息");
        last=ts;
        // Project server intervals onto the local timeline. A delayed burst
        // must not be interpreted as several kilometres in one millisecond.
        const at=Math.min(now,ts+offset);
        if(now-at>maxRideGap)throw Error("列车消息积压");
        if(type!=="ping"){
          lastUpdate=now;
          if(this.status.pluginOnline!==false)this.target.receive(trains,at,changed);
        }
        this.status.lastFrame=now;
        this.status.mode="ws";
        this.status.failed=false;
        this.retries=this.failures=0;
        this.polling?.abort();
        this.polling=undefined;
        clearTimeout(this.pollTimer);
        clearTimeout(this.watchdog);
        // Empty maps have a 30 s heartbeat. With trains on the map, give
        // HTTP a chance to take over before the 8 s continuity limit.
        const active=trains.size && this.status.pluginOnline!==false;
        this.watchdog=setTimeout(drop,active?Math.max(0,lastUpdate+6000-now):65000);
      }catch{drop()}
    };
  }
  private fallback(){
    if(this.stop.signal.aborted)return;
    this.status.mode="http";
    this.status.reconnects++;
    this.retry=setTimeout(()=>void this.connect(),Math.min(60000,4000*2**Math.min(4,this.retries++)));
    if(!this.polling){
      clearTimeout(this.pollTimer);
      this.pollTimer=setTimeout(()=>void this.poll(),Math.max(0,this.httpAfter-Date.now()));
    }
  }
  private async poll(){
    if(this.stop.signal.aborted || this.polling || this.status.mode==="ws")return;
    const task=this.polling=new AbortController();
    let delay=4000;
    try{
      const data=await this.json("trains",task.signal);
      if(task.signal.aborted)return;
      const trains=snapshots(data);
      if(this.status.pluginOnline!==false)this.target.receive(trains,Date.now());
      this.status.mode="http";
      this.status.failed=false;
      this.failures=0;
      this.status.polls++;
      if(trains.size)delay=2000;
    }catch(err){
      if(task.signal.aborted)return;
      this.status.failed=true;
      this.status.pollErrors++;
      this.status.polls++;
      const backoff=Math.min(60000,4000*2**Math.min(4,this.failures++));
      delay=Math.max(backoff,(err as {retryMs?:number}).retryMs??0);
      if(Date.now()-this.status.at>maxRideGap)this.target.interrupt();
    }finally{
      if(this.polling===task && !task.signal.aborted){
        this.polling=undefined;
        this.httpAfter=Date.now()+delay;
        this.pollTimer=setTimeout(()=>void this.poll(),delay);
      }
    }
  }
}
