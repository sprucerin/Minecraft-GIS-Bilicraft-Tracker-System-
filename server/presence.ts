import type {ServerActivity} from "../src/activity.ts";
import {AFK_MS} from "../src/shared.ts";
import type {Store} from "./store.ts";

type Interval={start:number;end:number;interrupted:boolean};
type Change={online:number;idle:number;returns:number;at?:number;confirmed?:boolean};
const maxInterruption=180_000;

// Keep identities on the server. Count returns for each player before combining
// events, so an unrelated group arriving at the same time cannot bridge a gap.
export function presenceSeries(s:Pick<Store,"sql">,from:number,to:number){
  const changes=new Map<number,Change>();
  function event(t:number){
    let e=changes.get(t);
    if(!e)changes.set(t,e={online:0,idle:0,returns:0});
    return e;
  }
  // Include a stationary observation straddling the left boundary. Restrict
  // the rest of the scan to this window using the player_time index.
  const idleRows=s.sql(`SELECT timestamp,endTime FROM points WHERE name=?
    AND timestamp>=coalesce((SELECT max(timestamp) FROM points WHERE name=? AND timestamp<?),?)
    AND timestamp<=? AND endTime>=? AND (endTime-timestamp>=? OR id IN (SELECT pointId FROM clipped_idle)) ORDER BY timestamp,id`);
  function add(name:string,parts:Interval[],lastSeen:number,liveIdle:boolean){
    if(!parts.length)return;
    const spans:Interval[]=[];
    for(const part of parts.sort((a,b)=>a.start-b.start)){
      const last=spans.at(-1);
      if(!last || part.start>last.end+1)spans.push(part);
      else if(part.end>last.end){
        last.end=part.end;
        last.interrupted=part.interrupted;
      }
    }
    for(const [i,span] of spans.entries()){
      event(span.start).online++;
      if(span.end>=to)continue;
      const exit=event(span.end+1);
      exit.online--;
      const next=spans[i+1];
      if(!next || next.start-span.end>maxInterruption)continue;
      // Different return times invalidate this candidate, as does a solo
      // relogin without an explicit collection gap in the same session.
      if(exit.at===undefined)exit.at=next.start;
      if(exit.at===next.start)exit.returns++;
      if(span.interrupted)exit.confirmed=true;
    }
    let i=0,covered=-Infinity;
    for(const row of idleRows.iterate(name,name,from,from,to,from,AFK_MS)){
      const a=Number(row.timestamp),b=Number(row.endTime);
      const end=liveIdle && b===lastSeen?to:b;
      while(i<spans.length && spans[i].end<a)i++;
      for(let j=i;j<spans.length && spans[j].start<=end;j++){
        const left=Math.max(a,spans[j].start,covered+1),right=Math.min(end,spans[j].end);
        if(right<left)continue;
        event(left).idle++;
        if(right<to)event(right+1).idle--;
        covered=right;
      }
    }
  }

  function finish(){
    const timeline:ServerActivity["timeline"]=[],presence:ServerActivity["presence"]=[];
    event(from);event(to);
    let online=0,idle=0;
    let candidate:Change|undefined;
    for(const [t,e] of [...changes].sort(([a],[b])=>a-b)){
      const before=online;
      online+=e.online;
      idle+=e.idle;
      const boundary=t===from || t===to;
      if(e.online || boundary)timeline.push([t,online]);
      if(!e.online && !e.idle && !boundary)continue;
      if(candidate && candidate.at===t && candidate.returns===online){
        // Hold both counts at the last observed values until recovery.
        presence.pop();
      }
      candidate=online===0 && before>0 && e.returns===before && (before>1 || e.confirmed)?e:undefined;
      const prev=presence.at(-1);
      if(boundary || !prev || prev[1]!==online || prev[2]!==idle)presence.push([t,online,idle]);
    }
    return {timeline,presence};
  }
  return {add,finish};
}
