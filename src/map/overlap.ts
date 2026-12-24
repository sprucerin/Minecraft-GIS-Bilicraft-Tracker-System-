import type {TravelRule} from "../travel.ts";
import RBush from "ol/structs/RBush.js";
import {squaredDistanceToSegment,type Coordinate} from "ol/coordinate.js";
import {boundingExtent} from "ol/extent.js";
import {disconnected,type Point} from "../shared.ts";
import {frame,pathPoint} from "../utils/track.ts";
import {toMap} from "./coordinates.ts";
import type {Railway} from "./railway.ts";

// Cache empty networks as null: testing RBush.isEmpty() on each frame
// would enumerate the full ID map, even for an isolated player.
const indices=new WeakMap<Railway,RBush<Coordinate[]>|null>();
export function overlapColor(value:number|undefined){
  if(value===undefined)return "#b2c2d4";
  return value>80?"#51ed97":value>=30?"#ffe05c":value>=10?"#ff9b40":"#ff5b61";
}
const radius=12;
const minTravel=0.5; // Ignore sub-block position jitter when estimating a bearing.
type Sample=NonNullable<ReturnType<typeof frame>>;

function indexFor(rail:Railway) {
  let index=indices.get(rail);
  if(index===undefined){
    const segments:Coordinate[][]=[];
    for(const {path} of rail.tracks){
      for(let i=1;i<path.length;i++){
        const a=path[i-1],b=path[i];
        if(a[0]!==b[0] || a[1]!==b[1])segments.push([a,b]);
      }
    }
    index=segments.length?new RBush<Coordinate[]>():null;
    index?.load(segments.map(s=>boundingExtent(s)),segments);
    indices.set(rail,index);
  }
  return index;
}

// Estimate the local tangent on the same continuous leg as the replay cursor.
// At observations prefer the incoming leg, except at the start of a new run.
function heading(rows:Point[],sample:Sample,speed:TravelRule,smooth:boolean){
  let {i,fraction}=sample;
  if(!fraction){
    if(sample.p.endTime>sample.p.timestamp)return; // A recorded stop has no heading.
    if(i>0 && !disconnected(rows[i-1],rows[i],speed)){
      i--;
      fraction=1;
    }
  }
  const a=rows[i],b=rows[i+1];
  if(!b || disconnected(a,b,speed) || Math.hypot(b.x-a.x,b.z-a.z)<minTravel)return;
  // A chord spanning up to 0.5 seconds on each side follows smoothed bends
  // without measuring across a corner, stop or gap.
  const half=500/(b.timestamp-a.endTime);
  const start=smooth?pathPoint(rows,i,Math.max(0,fraction-half),speed,true):a;
  const end=smooth?pathPoint(rows,i,Math.min(1,fraction+half),speed,true):b;
  const [dx,dy]=toMap(end.x-start.x,end.z-start.z);
  const length=Math.hypot(dx,dy);
  if(length>0)return [dx/length,dy/length] as const;
}

// Distances use map units, independent of resolution, stroke width and line selection.
export function overlap(rail:Railway,rows:Point[],time:number,speed:TravelRule,smooth:boolean){
  if(!rail.tracks.length || !rows.length || time<rows[0].timestamp || time>rows.at(-1)!.endTime)return;
  const index=indexFor(rail);
  if(!index)return;
  const score=(p:Sample)=>{
    const xy=toMap(p.x,p.z),[x,y]=xy;
    const nearby=index.getInExtent([x-radius,y-radius,x+radius,y+radius]);
    if(!nearby.length)return 0;
    const direction=heading(rows,p,speed,smooth);
    let best=0;
    for(const segment of nearby){
      const proximity=1-Math.sqrt(squaredDistanceToSegment(xy,segment))/radius;
      if(proximity<=best)continue;
      if(!direction){
        best=proximity;
        continue;
      }
      // Score distance and alignment on the SAME segment at junctions.
      // Squaring the dot product gives cos²(theta) for either travel direction.
      const [a,b]=segment;
      const dx=b[0]-a[0],dy=b[1]-a[1];
      const dot=direction[0]*dx+direction[1]*dy;
      best=Math.max(best,proximity*dot*dot/(dx*dx+dy*dy));
    }
    return Math.min(1,best);
  };
  const p=frame(rows,time,speed,smooth);
  if(!p || p.gap)return;
  const current=score(p);
  let i=p.i, sum=0, n=0;
  for(let t=time-1000;t>=time-30000 && t>=rows[0].timestamp;t-=1000){
    while(i>0 && rows[i].timestamp>t){
      if(disconnected(rows[i-1],rows[i],speed))
        return percent();
      i--;
    }
    const sample=frame(rows,t,speed,smooth);
    if(!sample || sample.gap)break;
    sum+=score(sample);
    n++;
  }
  return percent();
  function percent(){
    const value=n?(current+sum/n)/2:current;
    return 1-value<1e-10?100:Math.min(99,Math.round(value*100));
  }
}
