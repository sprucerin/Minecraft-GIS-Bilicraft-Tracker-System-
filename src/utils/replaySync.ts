import type {RecordSet} from "./replay.ts";
import {railAnchor} from "./rideReplay.ts";

export type ReplayData=RecordSet & {cursor:string};
export type ReplayUpdate=Omit<ReplayData,"name"> & {
  from:number;to:number;patchFrom?:number;unchanged?:boolean;
};

// Patches replace the mutable suffix, never append blindly. As the left edge
// advances a long stay can straddle it. Incoming motion at the first point is
// hidden exactly as it is in a new trajectory query.
export function mergeReplay(name:string,update:ReplayUpdate,old?:ReplayData):ReplayData{
  const {cursor,from,patchFrom}=update;
  if(update.unchanged && old)return old;
  if(patchFrom===undefined || !old)return {name,cursor,trajectory:update.trajectory,sessions:update.sessions};
  const trajectory=old.trajectory.filter(p=>p.endTime>=from && p.timestamp<patchFrom);
  let prior:RecordSet["trajectory"][number]|undefined;
  for(const p of old.trajectory){
    if(p.timestamp>=from)break;
    prior=p;
  }
  if(prior && prior.endTime<from){
    const anchor=railAnchor(prior,from,update.to);
    if(anchor)trajectory.unshift(anchor);
  }
  for(const p of update.trajectory)trajectory.push(p);
  if(trajectory.length){
    const first={...trajectory[0],isBreak:true,timestamp:Math.max(from,trajectory[0].timestamp)};
    delete first.jump;
    delete first.analysis;
    delete first.isTeleport;
    if(first.railFixes)first.railFixes=first.railFixes.filter(f=>f.time>=from);
    trajectory[0]=first;
  }
  const changed=new Set(update.sessions.map(s=>s.id));
  const stable=old.sessions.filter(s=>s.startTime>=from && s.endTime!=null && s.endTime<patchFrom && !changed.has(s.id));
  const sessions=stable.concat(update.sessions).sort((a,b)=>b.startTime-a.startTime);
  return {name,cursor,trajectory,sessions};
}
