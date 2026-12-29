import type {MapStorage} from "./mapStorage.ts";

export type ProviderName="dynmap"|"railway";
export type Channel="poll"|"dynmap"|"railway"|"dynmapTiles"|"railwayTiles";
type Reason="timeout"|"connection"|"http"|"invalid"|"local";
export function classify(error:unknown):Reason {
  const e=error as {name?:string;statusCode?:number;cause?:unknown};
  if(e?.name==="TimeoutError" || e?.name==="AbortError")return "timeout";
  if(e?.statusCode)return "http";
  if(e?.cause || error instanceof TypeError && /fetch failed/i.test(error.message))return "connection";
  return "invalid";
}
export function httpFailure(statusCode:number){
  return Object.assign(Error("数据源 HTTP "+statusCode),{statusCode});
}
export function retryDelay(response:Response){
  const value=response.headers.get("retry-after")??"";
  const wait=/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-Date.now();
  return wait>0?Math.min(wait,300000):0;
}
export function percentiles(times:number[]){
  const sorted=[...times].sort((a,b)=>a-b);
  return {p95:sorted[Math.ceil(times.length*.95)-1],p99:sorted[Math.ceil(times.length*.99)-1]};
}
function row(){
  return {attempts:0,ok:0,elapsed:0,timeout:0,connection:0,http:0,invalid:0,local:0,
    lastHTTP:0,lastAt:0,lastOK:0,hits:0,lookups:0,stale:0,throttled:0};
}
const hour=3600000;
type Incident={start:number;end?:number;failures:number;reason:Reason;status?:number};
const historyKey="mgis:poll-history:1";
export class SourceMetrics{
  private recent:Record<Channel,number[]>={poll:[],dynmap:[],railway:[],dynmapTiles:[],railwayTiles:[]};
  private totals={poll:row(),dynmap:row(),railway:row(),dynmapTiles:row(),railwayTiles:row()};
  private hours=new Map<number,ReturnType<typeof row>>();
  private incidents:Incident[]=[];
  private open?:Incident;
  private storage?:MapStorage;
  private savedAt=0;
  private dirty=false;
  // Only aggregated counts and interruption times survive restart. Missing cache is fine.
  attach(storage:MapStorage){
    this.storage=storage;
    const saved=storage.read(historyKey);
    if(!saved || saved.mime!=="mgis/poll-history" || saved.bytes.length>128*1024)return;
    try{
      const {hours,incidents}=JSON.parse(saved.bytes.toString());
      if(!Array.isArray(hours)||!Array.isArray(incidents))return;
      for(const [at,item] of hours.slice(-24)){
        if(!Number.isSafeInteger(at) || !item || Object.keys(row()).some(k=>!Number.isFinite(item[k])))continue;
        this.hours.set(at,item);
      }
      this.incidents=incidents.slice(0,100).filter(x=>x && Number.isFinite(x.start) && Number.isFinite(x.failures) &&
        ["timeout","connection","http","invalid","local"].includes(x.reason));
      const unfinished=this.incidents[0];
      if(unfinished && !unfinished.end)unfinished.end=Math.max(unfinished.start,saved.expires);
    }catch{this.hours.clear();this.incidents=[]}
  }
  flush(){
    if(!this.dirty || !this.storage)return;
    this.savedAt=Date.now();
    const bytes=Buffer.from(JSON.stringify({hours:[...this.hours],incidents:this.incidents}));
    this.storage.write(historyKey,{bytes,mime:"mgis/poll-history",expires:this.savedAt});
    this.dirty=false;
  }
  get pollUnhealthy(){return !!this.open && this.open.failures>=2}
  cache(channel:Channel,hit:boolean,stale=false){
    const t=this.totals[channel];t.lookups++;if(hit)t.hits++;if(stale)t.stale++;
  }
  throttle(channel:Channel){this.totals[channel].throttled++}
  record(channel:Channel,start:number,reason?:Reason,status?:number){
    const now=Date.now(),ms=performance.now()-start;
    const times=this.recent[channel];times.push(ms);if(times.length>512)times.shift();
    const update=(t:ReturnType<typeof row>)=>{
      t.attempts++;t.lastAt=now;t.elapsed+=ms;
      if(reason){t[reason]++;if(status)t.lastHTTP=status}
      else {t.ok++;t.lastOK=now}
    };
    update(this.totals[channel]);
    if(channel!=="poll")return;
    this.dirty=true;
    const at=Math.floor(now/hour)*hour;
    const bucket=this.hours.get(at)??row();update(bucket);this.hours.set(at,bucket);
    for(const k of this.hours.keys())if(k<=at-24*hour)this.hours.delete(k);
    if(reason){
      if(!this.open){
        this.open={start:now-Math.round(ms),reason,status,failures:0};
        this.incidents.unshift(this.open);
        if(this.incidents.length>100)this.incidents.pop();
      }
      this.open.failures++;
    }else this.finishIncident();
    if(this.open?.failures===1 || now-this.savedAt>=60000)this.flush();
  }
  finishIncident(){
    if(this.open){this.open.end=Date.now();this.open=undefined;this.dirty=true;this.flush()}
  }
  report(){
    return {
      sources:(Object.keys(this.totals) as Channel[]).map(channel=>{
        const t=this.totals[channel];
        return {channel,...t,meanMs:t.attempts?t.elapsed/t.attempts:undefined,...percentiles(this.recent[channel])};
      }),
      pollHours:[...this.hours].filter(([at])=>at>Math.floor(Date.now()/hour)*hour-24*hour)
        .map(([at,t])=>({at,...t})).reverse(),
      incidents:this.incidents
    };
  }
}
