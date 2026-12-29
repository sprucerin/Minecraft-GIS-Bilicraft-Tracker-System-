import {disconnected,type Point} from "../shared.ts";
import type {TravelRule} from "../travel.ts";
import {metersPerSecond,seek,type playbackAxis} from "./track.ts";
import {sameRide} from "./rideReplay.ts";
import {validKph} from "../ride.ts";

type Segment={x0:number;x1:number;v:number;y0:number;y1:number;join:boolean};

// Project actual legs rather than sampling at fixed times. A brief speed peak
// remains visible even when the entire day is compressed to a few pixels.
export function replayProfile(rows:Point[],rule:TravelRule,axis:ReturnType<typeof playbackAxis>,start:number,span:number){
  const segments:Segment[]=[];
  let low=Infinity,high=-Infinity,peak=0,previous=-Infinity;
  const x=(t:number)=>(axis.offset(t)-start)/span;
  function add(a:number,b:number,v:number,from:number,to:number){
    if(b<=a)return;
    const left=x(a),right=x(b);
    if(right<=0 || left>=1 || right<=left)return;
    const x0=Math.max(0,left),x1=Math.min(1,right);
    const height=(u:number)=>from+(to-from)*(u-left)/(right-left);
    const y0=height(x0),y1=height(x1);
    low=Math.min(low,y0,y1);
    high=Math.max(high,y0,y1);
    peak=Math.max(peak,v);
    segments.push({x0,x1,y0,y1,v,join:previous===a});
    previous=b;
  }
  const until=axis.time(start+span);
  for(let i=seek(rows,axis.time(start));i<rows.length;i++){
    const p=rows[i],next=rows[i+1];
    if(p.timestamp>until)break;
    add(p.timestamp,p.endTime,0,p.y,p.y);
    if(!next || disconnected(p,next,rule))continue;
    const v=sameRide(p,next) && validKph(p.ride?.kph)?p.ride.kph/3.6:metersPerSecond(p,next);
    add(p.endTime,next.timestamp,v,p.y,next.y);
  }
  const speedY=(v:number)=>.92-.84*v/(peak||1);
  const altitudeY=(y:number)=>high===low?.5:.92-.84*(y-low)/(high-low);
  return {segments,peak,low,high,speedY,altitudeY};
}
