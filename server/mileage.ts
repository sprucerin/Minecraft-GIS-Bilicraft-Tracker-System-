import {gateWorlds,jumpColors,minThreshold,type JumpKind,type JumpSummary,type MileageSummary,type ScoreDetail,type Position,type TeleportZone,type TravelRule} from "../src/travel.ts";
import {routeName} from "./teleportPlaces.ts";
import {scoreStream} from "./travelScore.ts";
import {rideEvidence} from "./rideEvidence.ts";
import {maxRideGap} from "../src/ride.ts";
import type {RailFix} from "../src/types.ts";
import {moveFixes,type Store} from "./store.ts";
import type {calendar} from "./calendar.ts";

type Reader=Pick<Store,"cfg"|"sql"> & Partial<Pick<Store,"generation">>;
type Days=ReturnType<typeof calendar>;
// One compact row per non-structural move. No per-viewer values enter SQLite.
// Cache by session, independent of filters or time zone. Appends replace the
// open session, trimming changes firstId, and imports/deletions bump generation.
type Moves={end:number;firstId:number;firstTime:number;blocks:Float64Array[];weight:number;pending?:number};
type Cache={generation?:number;bytes:number;entries:Map<string,Moves>};
const caches=new WeakMap<Reader,Cache>();
const limit=64*1024*1024;
// Reserve space for keys and Map entries even for short or empty sessions.
const entryBytes=384;
// Arrival, elapsed time, distance, world, XYZ for both endpoints destination ID, and passenger evidence.
const stride=12;
const worlds=["",...gateWorlds];
const blockSize=stride*4096;

function moves(s:Reader,name:string,start:number,end:number,firstId:number,visit:(block:Float64Array,firstTime:number)=>void){
  let cache=caches.get(s);
  if(!cache || cache.generation!==s.generation){
    cache={generation:s.generation,bytes:0,entries:new Map()};
    caches.set(s,cache);
  }
  const key=name+":"+start;
  const hit=cache.entries.get(key);
  if(hit){
    cache.entries.delete(key);
    if(hit.end===end && hit.firstId===firstId &&
      (!hit.pending || !s.sql("SELECT 1 FROM rail_fixes WHERE pointId=? LIMIT 1").get(hit.pending))){
      cache.entries.set(key,hit);
      for(const block of hit.blocks)visit(block,hit.firstTime);
      return hit.firstTime;
    }
    cache.bytes-=hit.weight;
  }
  const fixes=s.sql("SELECT 1 FROM rail_fixes LIMIT 1").get()?","+moveFixes:"";
  const stmt=s.sql("SELECT timestamp,endTime,world,isBreak,x,y,z,id"+fixes+" FROM points WHERE name=? AND timestamp BETWEEN ? AND ? AND sessionStart=? ORDER BY timestamp,id");
  stmt.setReturnArrays(true);
  let firstTime=Infinity;
  type Row=[number,number,string,number,number,number,number,number,string?];
  const riding=rideEvidence(q=>s.sql(q));
  let previous:Row|undefined;
  let samples:RailFix[]|undefined,lastFix:RailFix|undefined,pending:number|undefined;
  let reset=true;
  // Stream very large sessions instead of allocating an unbounded array
  // before discovering that it would never fit in the cache.
  const blocks:Float64Array[]=[];
  let data=new Float64Array(0),size=0,weight=entryBytes;
  function flush(){
    if(!size)return;
    const block=data.slice(0,size);
    visit(block,firstTime);
    weight+=block.byteLength+block.length/stride*Uint16Array.BYTES_PER_ELEMENT+128;
    if(weight<=limit)blocks.push(block);
    else blocks.length=0;
    size=0;
  }
  for(const record of stmt.iterate(name,start,end,start)){
    const row=record as unknown as Row;
    const [time,,world,split,x,y,z]=row;
    const next:RailFix[]|undefined=row[8] && row[8]!=="[]"?JSON.parse(row[8]):undefined;
    pending=undefined;
    if(!previous)firstTime=time;
    else if(!split && previous[2]===world){
      if(size===blockSize)flush();
      if(size===data.length){
        const expanded=new Float64Array(Math.max(stride*8,size*2));
        expanded.set(data);
        data=expanded;
      }
      data[size++]=time;
      data[size++]=time-previous[1];
      data[size++]=Math.hypot(previous[4]-x,previous[5]-y,previous[6]-z);
      // A negative world code starts a new continuous run, even within a session.
      const code=1+Math.max(0,worlds.indexOf(world));
      data[size++]=reset?-code:code;
      data[size++]=previous[4];data[size++]=previous[5];data[size++]=previous[6];
      data[size++]=x;data[size++]=y;data[size++]=z;data[size++]=row[7];
      data[size++]=fixes && riding(name,start,world,row[7],{x:previous[4],z:previous[6]},{x,z},previous[1],time,samples,next,reset)?1:0;
      reset=false;
      // Only a first passenger fix on the open tail can change the decision
      // without another Dynmap point. Closed sessions keep their LRU hits.
      if(!next && lastFix && !lastFix.end && time-lastFix.time<=maxRideGap)pending=row[7];
    }else {reset=true;lastFix=undefined}
    previous=row;
    samples=next;
    if(samples)lastFix=samples.at(-1);
  }
  flush();
  if(weight<=limit){
    if(cache.bytes+weight>limit){
      for(const [oldest,item] of cache.entries){
        cache.bytes-=item.weight;
        cache.entries.delete(oldest);
        if(cache.bytes+weight<=limit*.9)break;
      }
    }
    cache.entries.set(key,{end,firstId,firstTime,blocks,weight,pending});
    cache.bytes+=weight;
  }
  return firstTime;
}

type ScoredMove={
  a:Position;b:Position;world:string;meters:number;ms:number;time:number;
  confirmedRide:boolean;id:number;scores:Uint16Array;offset:number;
};
// Low byte = score, high byte = category. Both are independent of the slider.
const kinds=Object.keys(jumpColors) as JumpKind[];
const kindCodes=Object.fromEntries(kinds.map((kind,index)=>[kind,index]));
// Blocks are immutable. Reclamation/invalidation follows the bounded raw LRU.
const scores=new WeakMap<Float64Array,{key:string;values:Uint16Array}>();
// The store replaces the zone array on edits/import. Avoid copying zone
// geometry into every cached player's key.
const zoneKeys=new WeakMap<ReadonlyArray<TeleportZone>,number>();
let revision=0;
function zoneKey(zones:ReadonlyArray<TeleportZone>){
  let key=zoneKeys.get(zones);
  if(!key){key=++revision;zoneKeys.set(zones,key)}
  return key;
}

export type MileageOptions={
  days?:Days;evidence?:Map<number,ScoreDetail>;totals?:MileageSummary;
  candidates?:Map<number,JumpSummary>;patchFrom?:number;
  onJump?:(world:string,x:number,z:number,toX:number,toZ:number,move:{kind:JumpKind;time:number;ms:number;meters:number})=>void;
};

export function mileage(s:Reader,name:string,rule:TravelRule,{days,evidence,totals,onJump,candidates,patchFrom=0}:MileageOptions){
  const key=typeof rule==="number"?"":JSON.stringify([rule.speed,rule.radius,rule.catalog?.id,
    rule.displacement,rule.zones && zoneKey(rule.zones),rule.back,rule.model?.run.id,rule.model?.mode]);
  const firstId=Number(s.sql("SELECT id FROM points WHERE name=? ORDER BY timestamp,id LIMIT 1").get(name)?.id??0);
  return (start:number,end:number,from:number,to:number,stored:number)=>{
    const full=from===start && to===end;
    let sum=0,baseline=0;
    const threshold=typeof rule==="number"?100:rule.threshold;
    function accepted(world:string,x:number,z:number,toX:number,toZ:number,time:number,ms:number,meters:number,id:number,score:number,kind:JumpKind){
      if(candidates && time>=patchFrom){
        const route=routeName(rule,world,kind,{x,z},{x:toX,z:toZ});
        candidates.set(id,route?{score,kind,route}:{score,kind});
      }
      onJump?.(world,x,z,toX,toZ,{time,ms,meters,kind});
    }
    function credit(time:number,meters:number,score:number){
      if(time<from || time>to)return;
      if(totals){
        totals.retained+=meters;
        if(score>=threshold){totals.excluded+=meters;totals.count++}
        else if(score>=40)totals.uncertain+=meters;
      }
      if(score>=threshold)return true;
      sum+=meters;
      if(days)days.days[days.index(time)].distance+=meters;
    }
    const stream=typeof rule==="number"?undefined:scoreStream<ScoredMove>(rule,(move,detail)=>{
      const {time,meters,id,scores,offset}=move;
      scores[offset]=(kindCodes[detail.kind]<<8)|detail.score;
      if(evidence && time>=patchFrom && time>=from && time<=to && detail.score>=minThreshold){
        const route=routeName(rule,move.world,detail.kind,move.a,move.b);
        if(route)detail.route=route;
        evidence.set(id,detail);
      }
      if(credit(time,meters,detail.score) && (candidates || onJump))accepted(move.world,move.a.x,move.a.z,move.b.x,move.b.z,
        time,move.ms,meters,id,detail.score,detail.kind);
    },{explain:evidence?(leg,score)=>leg.time>=patchFrom && leg.time>=from && leg.time<=to && score>=minThreshold:undefined});
    const first=moves(s,name,start,end,firstId,(data,firstTime)=>{
      const trimmed=full && firstTime>start;
      // Either all blocks of this session hit or all are rebuilt in order.
      // Replay requests regenerate explanations, which are never held in the LRU.
      const cached=stream && !evidence?scores.get(data):undefined;
      const reused=cached?.key===key?cached.values:undefined;
      const values=stream && !reused?new Uint16Array(data.length/stride):undefined;
      if(values)scores.set(data,{key,values});
      for(let i=0,j=0;i<data.length;i+=stride,j++){
        const time=data[i],ms=data[i+1],meters=data[i+2],code=data[i+3];
        const confirmedRide=!!data[i+11];
        if(trimmed && (confirmedRide || meters<=s.cfg.teleportSpeedThreshold*ms/1000))baseline+=meters;
        if(typeof rule==="number" || reused){
          const packed=typeof rule==="number"?(!confirmedRide && meters>Math.max(0,ms)*rule/1000?100:0):reused![j];
          const kind=kinds[packed>>>8];
          if(credit(time,meters,packed&255) && (candidates || onJump))accepted(worlds[Math.abs(code)-1],
            data[i+4],data[i+6],data[i+7],data[i+9],time,ms,meters,data[i+10],packed&255,kind);
        }else stream!.add({time,ms,meters,confirmedRide,world:worlds[Math.abs(code)-1],
          a:{x:data[i+4],y:data[i+5],z:data[i+6]},b:{x:data[i+7],y:data[i+8],z:data[i+9]},
          id:data[i+10],scores:values!,offset:j},code<0);
      }
    });
    stream?.finish();
    // A trimmed session has a known residual, but no timestamps for it.
    const archived=full && first>start?Math.max(0,stored-baseline):0;
    if(totals)totals.archived+=archived;
    if(days && archived && days.index(start)===days.index(end))days.days[days.index(start)].distance+=archived;
    return sum+archived;
  };
}
