import {jumpKind,type JumpKind,type TravelRule} from "../travel.ts";
import type {OnlineSession} from "../types.ts";
import {sessionEnd} from "../sessionTime.ts";
import {sameRide} from "./rideReplay.ts";
import {disconnected, distance, isIdle, type Point} from "../shared.ts";
import {teleport,metersPerSecond,pathPoint,frame} from "./track.ts";
import RBush from "ol/structs/RBush.js";
import type {XY} from "../map/coordinates.ts";

export const playerColors=["#60e9ce","#ffab60","#88baff","#f492cd","#e3e97b"];
export type ReplayPlayer={name:string;tint:string};
export function togglePlayer(roster:ReplayPlayer[],name:string) {
  if(roster.some(p=>p.name===name))return roster.filter(p=>p.name!==name);
  if(roster.length>=playerColors.length)return roster;
  const tint=playerColors.find(color=>!roster.some(p=>p.tint===color));
  return tint && name ? [...roster,{name,tint}] : roster;
}
export type RecordSet={name:string; trajectory:Point[]; sessions:OnlineSession[]};
export type Trail="all"|"past"|"position"|"30"|"60"|"300";
export const trailOptions:Record<Trail,string>={all:"完整路线",past:"仅已走过",position:"仅显示位置",30:"最近 30 秒",60:"最近 1 分钟",300:"最近 5 分钟"};
export const eventLabels={move:"活跃",ride:"乘车",idle:"挂机",off:"离线",jump:"传送",world:"换维度",unknown:"记录缺失"};
export type EventKind=keyof typeof eventLabels;
export type Span={start:number;end:number;kind:EventKind;world?:string;name:string;route?:string};

export function events(record:RecordSet,speed:TravelRule) {
  const {name,trajectory:rows,sessions}=record;
  const list:Span[]=[];
  function put(start:number,end:number,kind:EventKind,world?:string){
    const prev=list.at(-1);
    if(prev && prev.kind===kind && prev.end===start && prev.world===world && kind!=="jump" && kind!=="world")prev.end=end;
    else list.push({start,end,kind,world,name});
  }
  for(const s of sessions)put(s.startTime,sessionEnd(s),"unknown");
  const flags:Span[]=[];
  for(let i=0;i<rows.length;i++){
    const p=rows[i],a=rows[i-1];
    if(a && (a.sessionStart===p.sessionStart || sameRide(a,p))) {
      if(a.world!==p.world || teleport(a,p,speed)) flags.push({start:p.timestamp,end:p.timestamp,
        kind:a.world!==p.world?"world":"jump",world:p.world,name,route:a.world===p.world?p.jump?.route??p.analysis?.route:undefined});
      else if(!disconnected(a,p,speed)) put(a.endTime,p.timestamp,sameRide(a,p)?"ride":"move",p.world);
    }
    put(p.timestamp,p.endTime,p.ride?"ride":isIdle(p)?"idle":"move",p.world);
  }
  return [...list,...flags];
}

export function inWorld(rows:Point[],world:string) {
  const slice:Point[]=[];
  for(let i=0;i<rows.length;i++){
    const p=rows[i];
    if(p.world===world) slice.push(rows[i-1]?.world!==world ? {...p,isBreak:true}:p);
  }
  return slice;
}

export function atTime(rows:Point[],time:number,speed:TravelRule,smooth:boolean) {
  if(!rows.length || time<rows[0].timestamp || time>rows[rows.length-1].endTime)return null;
  return frame(rows,time,speed,smooth);
}

export type JumpVisit={a:Point;b:Point;name:string;kind:JumpKind;rule:TravelRule;miss:number};

// Separate from normal visits so an artificial line can never be interpolated
// as real travel. Hit the whole dashed line, including gaps between dashes.
export function jumpIndex(rows:Point[],name:string,rule:TravelRule){
  const tree=new RBush<{i:number;kind:JumpKind}>();
  for(let i=1;i<rows.length;i++){
    const a=rows[i-1],b=rows[i];
    const kind=jumpKind(a,b,distance(a,b),rule);
    if(kind)tree.insert([Math.min(a.x,b.x),Math.min(a.z,b.z),Math.max(a.x,b.x),Math.max(a.z,b.z)],{i,kind});
  }
  return (q:XY,r:number,from:number,to:number)=>{
    const matches:JumpVisit[]=[];
    for(const {i,kind} of tree.getInExtent([q.x-r,q.z-r,q.x+r,q.z+r])){
      const a=rows[i-1],b=rows[i];
      if(b.timestamp<from || b.timestamp>to)continue;
      const dx=b.x-a.x,dz=b.z-a.z;
      const t=Math.max(0,Math.min(1,((q.x-a.x)*dx+(q.z-a.z)*dz)/(dx*dx+dz*dz||1)));
      const miss=Math.hypot(q.x-a.x-dx*t,q.z-a.z-dz*t);
      if(miss<=r)matches.push({a,b,name,kind,rule,miss});
    }
    return matches;
  };
}

export type Visit=XY & {ride?:boolean;target?:import("../learning").Target;time:number;y:number;speed:number;distance:number;name:string;miss:number};
// Index short chunks, not individual OpenLayers features. Project onto the
// displayed polyline, then recover observation time, altitude and mileage.
export function routeIndex(rows:Point[],name:string,speed:TravelRule,smooth:boolean){
  const tree=new RBush<{lo:number;hi:number}>();
  const total=new Float64Array(rows.length);
  for(let lo=0;lo<rows.length;lo+=32){
    let x=Infinity,z=Infinity,X=-Infinity,Z=-Infinity;
    const hi=Math.min(rows.length,lo+32);
    for(let i=Math.max(0,lo-1);i<hi;i++){
      const p=rows[i],a=rows[i-1];
      x=Math.min(x,p.x);X=Math.max(X,p.x);z=Math.min(z,p.z);Z=Math.max(Z,p.z);
      if(a)total[i]=total[i-1]+(disconnected(a,p,speed)?0:distance(a,p));
    }
    tree.insert([x,z,X,Z],{lo,hi});
  }
  return (q:XY,r:number,from:number,to:number)=>{
    const matches:Visit[]=[];
    const near=tree.getInExtent([q.x-r,q.z-r,q.x+r,q.z+r]).sort((a,b)=>a.lo-b.lo);
    let last=-2;
    for(const {lo,hi} of near)for(let i=lo;i<hi;i++){
      const b=rows[i],a=rows[i-1];
      const linked=!!a&&!disconnected(a,b,speed);
      if((linked?a.endTime:b.timestamp)>to || b.endTime<from)continue;
      if(linked && (q.x<Math.min(a.x,b.x)-r || q.x>Math.max(a.x,b.x)+r || q.z<Math.min(a.z,b.z)-r || q.z>Math.max(a.z,b.z)+r))continue;
      let fraction=1,miss=Math.hypot(q.x-b.x,q.z-b.z);
      if(linked){
        const steps=smooth && !sameRide(a,b)?8:1;
        let p:XY=a;
        for(let j=1;j<=steps;j++){
          const next=pathPoint(rows,i-1,j/steps,speed,smooth);
          const dx=next.x-p.x,dz=next.z-p.z;
          const t=Math.max(0,Math.min(1,((q.x-p.x)*dx+(q.z-p.z)*dz)/(dx*dx+dz*dz||1)));
          const d=Math.hypot(q.x-p.x-dx*t,q.z-p.z-dz*t);
          if(d<miss){fraction=(j-1+t)/steps;miss=d}
          p=next;
        }
      }
      if(miss>r)continue;
      const time=linked?Math.round(a.endTime+(b.timestamp-a.endTime)*fraction):b.timestamp;
      if(time>to || time<from && (fraction<1 || b.endTime<from))continue;
      const v:Visit={name,ride:linked && sameRide(a,b),target:linked && b.id && !a.ride?{name,id:b.id,time:b.timestamp}:undefined,time:Math.max(time,from),miss,...(linked?pathPoint(rows,i-1,fraction,speed,smooth):{x:b.x,z:b.z}),
        y:linked?a.y+(b.y-a.y)*fraction:b.y,speed:linked?metersPerSecond(a,b):0,
        distance:total[i]-(linked?(1-fraction)*distance(a,b):0)};
      // Collapse adjacent segments only when their shared vertex is also near.
      if(last===i-1 && linked && Math.hypot(q.x-a.x,q.z-a.z)<=r){
        const previous=matches.at(-1)!;
        if(previous.miss>miss || !previous.target && v.target && previous.miss===miss)matches[matches.length-1]=v;
      }else matches.push(v);
      last=i;
    }
    return matches;
  };
}

export function lastWhere<T>(items:T[], check:(item:T)=>boolean) {
  for(let i=items.length-1;i>=0;i--)if(check(items[i]))return items[i];
}
