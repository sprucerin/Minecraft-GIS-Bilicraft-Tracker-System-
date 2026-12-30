import type {PlayerTrajectoryPoint as Point,RailFix} from "../types.ts";
import type {RecordSet} from "./replay.ts";
import {sessionEnd} from "../sessionTime.ts";
import {maxRideGap,possibleMotion,validKph} from "../ride.ts";

export function rideLabel(f:RailFix){
  if(f.express)return f.origin && f.destination?f.origin+" → "+f.destination:
    f.destination?"快速车 · 往 "+f.destination:"快速车";
  return f.lineName??"乘车";
}

export function sameRide(a:Point,b:Point) {
  return !!a.ride && !a.ride.end && a.ride.run===b.ride?.run &&
    a.world===b.world && !b.isBreak && b.timestamp-a.endTime<=maxRideGap;
}

export type RideTrip={name:string;world:string;start:RailFix;last:RailFix;matched:boolean};

// Require both observed ends. A clipped window or a lost signal at a station
// must not discard the visible portion of a longer ride.
function withoutShortBoardings(points:Point[]){
  const omit=new Set<number>();
  let first:RailFix|undefined;
  for(const p of points)for(const f of p.railFixes??[]){
    if(f.run!==first?.run)first=f;
    if(first.time!==first.run || f.time-first.time>=60000 || (f.end!=="left" && f.end!=="gone"))continue;
    if(first.station && first.station===f.station)omit.add(f.run);
  }
  if(!omit.size)return points;
  return points.map(p=>p.railFixes?.some(f=>omit.has(f.run))
    ?{...p,railFixes:p.railFixes.filter(f=>!omit.has(f.run))}:p);
}

// A confirmed passenger run can span a break in the independent player
// feed. Only bridge the two observed rail samples, never a walking segment.
function continuousAcross(a:Point,b:Point){
  const prev=a.railFixes?.at(-1),next=b.railFixes?.[0];
  return prev && next && !prev.end && prev.run===next.run && next.time>prev.time &&
    next.time-prev.time<=maxRideGap && possibleMotion(Math.hypot(next.x-prev.x,next.z-prev.z),next.time-prev.time);
}

// Project coverage for the playback clock only. Keep the unobserved parts
// of a Dynmap gap skippable on either side of the actual ride.
function playbackSessions(record:RecordSet,trips:RideTrip[]){
  if(!trips.length)return record.sessions;
  const sessions=record.sessions.map(s=>{
    if(!s.gaps?.length)return s;
    const gaps:[number,number][]=[];
    for(const [a,b] of s.gaps){
      let cursor=a;
      for(const {start,last} of trips){
        if(start.time>=b)break;
        if(last.time<=cursor)continue;
        if(start.time>cursor)gaps.push([cursor,start.time]);
        cursor=last.time;
      }
      if(cursor<b)gaps.push([cursor,b]);
    }
    return {...s,endTime:sessionEnd(s),gaps};
  });
  const ordered=[...sessions].sort((a,b)=>a.startTime-b.startTime);
  let i=0;
  for(const {name,world,start,last} of trips){
    while(i<ordered.length && sessionEnd(ordered[i])<start.time)i++;
    // A clipped query can consist solely of train fixes with no session.
    if(ordered[i] && ordered[i].startTime<=start.time && sessionEnd(ordered[i])>=last.time)continue;
    sessions.push({id:"rail-"+name+"-"+start.time,playerName:name,world,startTime:start.time,endTime:last.time,
      durationSeconds:(last.time-start.time)/1000,distance:0});
  }
  return sessions;
}

// A selected start time may fall between two Dynmap polls. Retain the train
// samples inside the window without exposing the earlier player's location.
export function railAnchor(p:Point,from:number,to:number):Point|undefined{
  const railFixes=p.railFixes?.filter(f=>f.time>=from && f.time<=to);
  const first=railFixes?.[0];
  if(!first)return;
  return {railFixes,railOnly:true,x:first.x,z:first.z,y:p.y,world:p.world,sessionStart:p.sessionStart,
    timestamp:first.time,endTime:first.time,repeatCount:0,isBreak:true};
}

// Expand only the displayed path. The synchronized raw points, IDs, heatmap
// and backups retain the original Dynmap observations.
export function rideReplay(record:RecordSet) {
  const trips:RideTrip[]=[];
  if(!record.trajectory.some(p=>p.railFixes?.length))return {record,trips};
  const raw=withoutShortBoardings(record.trajectory);
  const rows:Point[]=[];
  for(let begin=0;begin<raw.length;){
    let end=begin+1;
    const first=raw[begin];
    while(end<raw.length && raw[end].world===first.world &&
      ((!raw[end].isBreak && raw[end].sessionStart===raw[end-1].sessionStart) ||
        continuousAcross(raw[end-1],raw[end])))end++;
    // A final train snapshot can arrive after the last Dynmap fix. Keep it
    // even if the player logs off before the next player poll.
    const until=end<raw.length?raw[end].timestamp-1:Infinity;
    const startIndex=rows.length;
    let trip:RideTrip|undefined, cursor=begin, resume=first.timestamp;
    const appendRaw=(before:number)=>{
      while(cursor<end && raw[cursor].timestamp<before){
        const p=raw[cursor];
        // Never invent a return to a stale Dynmap position 1 ms after the
        // last train fix. Only the end of a merged stay is observed again.
        const start=p.timestamp<resume?p.endTime:p.timestamp;
        if(start>=resume && start<=p.endTime && start<before){
          const stop=Math.min(p.endTime,before);
          if(start===p.timestamp && stop===p.endTime)rows.push(p);
          else rows.push({...p,timestamp:start,endTime:stop,isBreak:start!==p.timestamp || !!p.isBreak,
            isAfk:stop-start>=60000,...(start!==p.timestamp?{analysis:undefined,jump:undefined,isTeleport:false}:{})});
        }
        if(p.endTime>before)break;
        cursor++;
      }
    };
    for(let i=begin;i<end;i++)for(const fix of raw[i].railFixes??[]){
      if(fix.time<first.timestamp || fix.time>until || fix.time<resume || fix.kph!=null && !validKph(fix.kph))continue;
      const prev=trip?.last;
      const linked=prev && !prev.end && prev.run===fix.run && fix.time>prev.time && fix.time-prev.time<=maxRideGap;
      if(linked && !possibleMotion(Math.hypot(fix.x-prev.x,fix.z-prev.z),fix.time-prev.time))continue;
      let boardingBreak=false;
      if(!linked){
        const before=rows.length;
        appendRaw(fix.time);
        // A player fix just before boarding and the train head can be only
        // milliseconds apart. Omit one ordinary fix in this replay block,
        // never the preceding run, a different session or a clipped start.
        const last=rows.at(-1);
        if(fix.time===fix.run && rows.length>before && last && fix.time-last.endTime<=maxRideGap){
          boardingBreak=!!(last.isBreak || last.isTeleport || last.jump);
          rows.pop();
        }
        trip={name:record.name,world:first.world,start:fix,last:fix,matched:fix.matched};
        trips.push(trip);
      }else{
        trip!.last=fix;
        trip!.matched &&= fix.matched;
      }
      const p=raw[i],next=i+1<end?raw[i+1]:p;
      const f=Math.max(0,Math.min(1,(fix.time-p.endTime)/Math.max(1,next.timestamp-p.endTime)));
      const y=p.y+(next.y-p.y)*f;
      const add=(x:number,z:number,at:number,height:number,ride:RailFix)=>{
        const prior=rows.at(-1);
        const split=boardingBreak || (rows.length===startIndex?!!first.isBreak:
          !linked && !!prior && (!!prior.ride || at-prior.endTime>maxRideGap));
        rows.push({x,y:height,z,timestamp:at,endTime:at,world:p.world,sessionStart:p.sessionStart,
          isBreak:split,repeatCount:0,ride});
      };
      // Allocate the elapsed time by actual distance along each bend. Do not
      // interpolate past a passenger change, a lost signal or a disconnected run.
      if(linked && prev && fix.matched && fix.via?.length){
        const a=rows.at(-1)!;
        let x=prev.x,z=prev.z,total=0;
        const distances=fix.via.map(([u,v])=>{
          total+=Math.hypot(u-x,v-z);x=u;z=v;return total;
        });
        total+=Math.hypot(fix.x-x,fix.z-z);
        if(!possibleMotion(total,fix.time-prev.time))trip!.matched=false;
        else for(let j=0;total>0 && j<distances.length;j++){
          const ratio=distances[j]/total;
          const time=prev.time+Math.round((fix.time-prev.time)*ratio);
          if(time<=rows.at(-1)!.timestamp || time>=fix.time)continue;
          const [u,v]=fix.via[j];
          add(u,v,time,a.y+(y-a.y)*ratio,prev);
        }
      }
      add(fix.x,fix.z,fix.time,y,fix);
      resume=fix.time+1;
    }
    appendRaw(Infinity);
    begin=end;
  }
  const sessions=playbackSessions(record,trips);
  return {record:{...record,trajectory:rows,sessions},trips};
}
