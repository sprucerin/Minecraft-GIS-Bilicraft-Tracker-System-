import type {StatementSync} from "node:sqlite";
import type {RailFix} from "../src/types.ts";
import {confirmsRide,maxRideGap,nearRide,possibleMotion,validKph} from "../src/ride.ts";

// Only search forward when there is an actual, recent passenger observation
// behind a leg with no attached samples. Stop at the first split or sample.
const following=`SELECT isBreak,world,sessionStart,
  (SELECT sample FROM rail_fixes WHERE pointId=points.id ORDER BY at LIMIT 1) AS fix
  FROM points WHERE name=? AND (timestamp,id)>(?,?) AND timestamp<=?
  AND (isBreak OR world<>? OR sessionStart<>? OR EXISTS(SELECT 1 FROM rail_fixes WHERE pointId=points.id))
  ORDER BY timestamp,id LIMIT 1`;

type XZ={x:number;z:number};
export function rideEvidence(prepare:(sql:string)=>StatementSync){
  let query:StatementSync|undefined;
  let prior:RailFix|undefined;
  return (name:string,session:number,world:string,id:number,a:XZ,b:XZ,from:number,to:number,
          left?:RailFix[],right?:RailFix[],reset=false)=>{
    if(reset)prior=undefined;
    if(left?.length)prior=left.at(-1);
    if(left?.length || right?.length)return confirmsRide(a,b,from,to,left,right?.[0]);
    if(!prior || prior.end || prior.time>from || to-prior.time>maxRideGap)return false;
    query??=prepare(following);
    const row=query.get(name,to,id,prior.time+maxRideGap,world,session);
    if(!row?.fix || row.isBreak || row.world!==world || row.sessionStart!==session)return false;
    const next=JSON.parse(String(row.fix)) as RailFix;
    if(prior.run!==next.run || next.time<=prior.time || next.time-prior.time>maxRideGap ||
       (prior.kph!=null && !validKph(prior.kph)) ||
       !nearRide(a,prior,from-prior.time) || !nearRide(b,prior,to-prior.time) ||
       !possibleMotion(Math.hypot(next.x-prior.x,next.z-prior.z),next.time-prior.time))return false;
    return confirmsRide(a,b,from,to,undefined,next);
  };
}
