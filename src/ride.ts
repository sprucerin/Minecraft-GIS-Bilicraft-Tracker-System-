import type {RailFix} from "./types.ts";

export const maxRideSpeed=400; // m/s
export const maxRideGap=8000;
export const validKph=(v:number|undefined):v is number=>
  v!=null && Number.isFinite(v) && v>=0 && v<=maxRideSpeed*3.6;
export const possibleMotion=(meters:number,ms:number)=>meters*1000<=maxRideSpeed*ms;

// Only an observation of this passenger can override the classifier. Check
// both ends so a teleport just after leaving a train is not swallowed.
type Location={x:number;z:number};
// The feeds are asynchronous. Allow a carriage offset, one second of
// source skew and acceleration, but not a whole teleport after alighting.
export function nearRide(p:Location,f:RailFix,ms:number){
  const speed=(f.kph??0)/3.6;
  const limit=f.kph==null?maxRideSpeed:Math.min(maxRideSpeed,40+1.6*speed);
  return ms>=0 && ms<=maxRideGap && Math.hypot(p.x-f.x,p.z-f.z)<=64+speed+limit*ms/1000;
}
export function confirmsRide(a:Location,b:Location,from:number,to:number,fixes?:RailFix[],next?:RailFix){
  if(!fixes?.length && !next || to<=from || !possibleMotion(Math.hypot(a.x-b.x,a.z-b.z),to-from))return false;
  let first:RailFix|undefined,last:RailFix|undefined;
  for(const f of fixes??[]){
    if(f.time<from || f.time>to || f.kph!=null && !validKph(f.kph))continue;
    if(!last || last.end || last.run!==f.run || f.time-last.time>maxRideGap)first=f;
    else if(!possibleMotion(Math.hypot(f.x-last.x,f.z-last.z),f.time-last.time))continue;
    last=f;
  }
  // A fast Dynmap poll can fall entirely between train observations. The
  // next sample must explicitly belong to an already continuous run.
  if(!first || !last)return !!next && next.run<=from && next.time>=to &&
    (next.kph==null || validKph(next.kph)) && nearRide(a,next,next.time-from) && nearRide(b,next,next.time-to);
  return nearRide(a,first,first.time-from) && nearRide(b,last,to-last.time) &&
    (first!==last || first.run<from || (first.kph??0)>0 || Math.hypot(b.x-a.x,b.z-a.z)<=64);
}
