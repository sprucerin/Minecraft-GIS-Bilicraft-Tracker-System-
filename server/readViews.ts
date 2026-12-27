import type {Request,Response} from "express";
import {createHash} from "node:crypto";
import type {TravelRule} from "../src/travel.ts";
import type {Store} from "./store.ts";
import type {monitor} from "./performance.ts";
import {activity,range,statistics,trajectory} from "./queries.ts";
import {sessionsIn} from "./statistics.ts";

type Audience="visitor"|"admin";
type Monitor=ReturnType<typeof monitor>;

export function eventPage(events:{id:string}[],after:unknown){
  const index=after?events.findIndex(e=>e.id===after):-1;
  return index<0?{events}:{events:events.slice(0,index),keep:events.length-index};
}

function digest(value:unknown){
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,32);
}

// Keep private model and catalogue identifiers out of visitor responses.
export function ruleKey(store:Store,role:Audience,rule?:TravelRule){
  const profile=typeof rule==="object"?[rule.speed,rule.threshold,rule.radius,rule.catalog?.id,
    rule.displacement,rule.back,!!rule.zones,rule.rail?.id,rule.model?.run.id,rule.model?.mode]:rule;
  return digest([role,store.snapshotId,store.generation,store.settingsRevision,profile]);
}

// A cursor is a hint for an already authorized all-world read. An older
// client, a different model, trimming or a backwards seek requires a full read.
export function replayPacket(store:Store,name:string,q:Request["query"],rule:TravelRule|undefined,role:Audience){
  if(q.sync!=="1" || q.view || (q.world && q.world!=="all")){
    const data=trajectory(store,name,q,rule,role);
    return role==="admin"?data:{trajectory:data.trajectory,sessions:data.sessions};
  }
  const [from,to]=range(q);
  const first=store.sql("SELECT id FROM points WHERE name=? ORDER BY timestamp,id LIMIT 1").get(name)?.id;
  const scope=digest([ruleKey(store,role,rule),name,first]);
  const version=digest(store.find(name));
  // scoreStream looks ahead three moves. Re-send four points including the
  // mutable stay, and all ties at the cut, with full scoring context.
  const tail=store.sql("SELECT timestamp FROM points WHERE name=? AND timestamp<=? ORDER BY timestamp DESC,id DESC LIMIT 4").all(name,to);
  const cut=Number(tail.at(-1)?.timestamp??0);
  const cursor=JSON.stringify([scope,version,from,to,cut]);
  if(q.cursor===cursor)return {cursor,from,to,unchanged:true,trajectory:[],sessions:[]};
  let patchFrom:number|undefined;
  if(typeof q.cursor==="string" && q.cursor.length<=200){
    try{
      const old=JSON.parse(q.cursor);
      if(Array.isArray(old) && old.length===5 && old[0]===scope && old.slice(2).every(Number.isSafeInteger) &&
          old[2]<=from && old[3]<=to && from<old[4] && old[4]<=old[3])patchFrom=old[4];
    }catch{ /* Invalid cursors simply miss. */ }
  }
  const window={...q,timeRange:"custom",customStartTime:String(from),customEndTime:String(to)};
  const {trajectory:points,sessions}=trajectory(store,name,window,rule,role,patchFrom);
  return {cursor,from,to,patchFrom,trajectory:points,sessions};
}

// Retain the latest corrected totals for a few active rules. A new viewer can
// reuse the same distances even if an intervening poll expired the JSON result.
type Ranking={revision:number;distances:Map<string,number>};
const rankings=new WeakMap<Store,Map<string,Ranking>>();
function replayRanking(store:Store,profile:string,rule:TravelRule|undefined,since:number){
  let profiles=rankings.get(store);
  if(!profiles)rankings.set(store,profiles=new Map());
  const previous=profiles.get(profile);
  const updates=previous && store.changedPlayers(previous.revision,store.generation);
  const next=previous && updates?new Map(previous.distances):new Map<string,number>();
  const players=updates?Array.from(updates,name=>store.find(name)!):store.all();
  for(const p of players){
    const rows=rule===undefined?[]:sessionsIn(store,p.name,0,Number.MAX_SAFE_INTEGER,{rule});
    next.set(p.name,rows.length?rows.reduce((sum,r)=>sum+r.distance,0):p.totalDistanceTraveled);
  }
  const revision=store.playersRevision;
  profiles.delete(profile);
  if(next.size<=4096){
    if(profiles.size>=4)profiles.delete(profiles.keys().next().value!);
    profiles.set(profile,{revision,distances:next});
  }
  const delta=store.changedPlayers(since,store.generation);
  const distances=delta?Array.from(delta,name=>[name,next.get(name)]):Array.from(next);
  return {distances,partial:!!delta,cursor:profile,revision};
}

export function readStats(store:Store,stats:Monitor,role:Audience,req:Request,res:Response,rule?:TravelRule){
  const kind=req.route.path as string;
  const q=req.query;
  const profile=ruleKey(store,role,rule);
  // Serialize only after audience filtering, and never cache a failed read.
  const key=JSON.stringify([kind,profile,store.playersRevision,Object.keys(q).sort().map(k=>[k,q[k]])]);
  if(kind==="/api/statistics/replay"){
    // The picker already has the roster. Compute only corrected distances for
    // names changed since the previous reading, using the exact ranking rule.
    const since=q.cursor===profile?Number(q.since):NaN;
    stats.cachedJSON(res,key,"回放玩家里程",()=>replayRanking(store,profile,rule,since));
  }else if(kind==="/api/statistics/activity"){
    stats.cachedJSON(res,key,"活动统计",()=>{
      const data=activity(store,q,rule);
      return role==="visitor" && "sessions" in data?{sessions:data.sessions,activity:data.activity}:data;
    });
  }else stats.cachedJSON(res,key,"时段统计",()=>statistics(store,q,rule));
}
