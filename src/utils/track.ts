import {jumpKind,type TravelRule} from "../travel.ts";
import type { Point } from "../shared.ts";
import { disconnected, isIdle, distance } from "../shared.ts";
import type { OnlineSession } from "../types.ts";
import {observedParts} from "../sessionTime.ts";
import {possibleMotion,validKph} from "../ride.ts";
import {sameRide} from "./rideReplay.ts";
import type {RecordSet} from "./replay.ts";

type Interval = {start:number;end:number;offset:number};

// Skip only time for which every online player has an idle observation.
// An online session without a location is not evidence that the player is idle.
function idlePeriods(records:RecordSet[]){
  const changes=new Map<number,{online:number;idle:number}>();
  function event(t:number){
    let e=changes.get(t);
    if(!e)changes.set(t,e={online:0,idle:0});
    return e;
  }
  for(const {sessions,trajectory} of records){
    if(!sessions.length && trajectory.length){
      event(trajectory[0].timestamp).online++;
      event(trajectory.at(-1)!.endTime).online--;
    }
    for(const s of sessions)for(const [a,b] of observedParts(s)){
      event(a).online++;
      event(b).online--;
    }
    for(const p of trajectory)if(isIdle(p) && !p.ride && p.endTime>p.timestamp){
      event(p.timestamp).idle++;
      event(p.endTime).idle--;
    }
  }
  let online=0,idle=0,from:number|undefined;
  const periods:{start:number;end:number}[]=[];
  for(const [t,e] of [...changes].sort(([a],[b])=>a-b)){
    online+=e.online;
    idle+=e.idle;
    if(idle>0 && idle===online)from??=t;
    else if(from!==undefined){
      periods.push({start:from,end:t});
      from=undefined;
    }
  }
  return periods;
}

function excludeIdle(base:Interval[],idle:ReturnType<typeof idlePeriods>){
  const kept:Interval[]=[];
  let i=0;
  for(const {start,end} of base){
    let cursor=start;
    while(i<idle.length && idle[i].end<=start)i++;
    for(let j=i;j<idle.length && idle[j].start<end;j++){
      if(cursor<idle[j].start)kept.push({start:cursor,end:idle[j].start,offset:0});
      cursor=idle[j].end;
    }
    if(cursor<end || start===end)kept.push({start:cursor,end,offset:0});
  }
  return kept;
}

// Keep the cursor in absolute time. Only the slider and the playback clock
// change scale. Session boundaries also preserve online time without a fix.
export function playbackAxis(start: number, end: number, sessions: OnlineSession[], trim: boolean,skipIdle?:RecordSet[]) {
  const observed:Interval[]=[];
  const gaps=sessions.flatMap(s=>(s.gaps??[]).map(([a,b])=>({a,b,name:s.playerName})));
  const interrupted=(t:number,name?:string)=>gaps.some(g=>g.a<t && t<g.b && (!name || name===g.name));
  if (sessions.length) {
    const parts=sessions.flatMap(s=>Array.from(observedParts(s))).sort((a,b)=>a[0]-b[0]);
    for (const [left,right] of parts) {
      const a = Math.max(start,left);
      const b = Math.min(end,right);
      if (b < a) continue;
      const last = observed.at(-1);
      if (last && last.end >= a) last.end = Math.max(last.end,b);
      else observed.push({start:a,end:b,offset:0});
    }
  }
  const full=[{start,end,offset:0}];
  if (!observed.length) observed.push(...full);
  const base=trim?observed:full;
  const spans=skipIdle?excludeIdle(base,idlePeriods(skipIdle)):base;
  const empty=!spans.length;
  if(empty)spans.push({start:end,end,offset:0});
  let length = 0;
  for (const span of spans) {
    span.offset = length;
    // Let an isolated login with just one observation remain selectable.
    length += Math.max(1,span.end-span.start);
  }
  function find(value:number, key:"start"|"offset",list=spans) {
    let lo=0, hi=list.length;
    while (lo+1<hi) {
      const i = (lo+hi) >>> 1;
      if (list[i][key] <= value) lo=i; else hi=i;
    }
    return lo;
  }
  const offset = (t:number) => {
    if (t>=end) return length;
    const span = spans[find(t,"start")];
    return span.offset + Math.max(0,Math.min(span.end,t)-span.start);
  };
  const time = (v:number) => {
    const span = spans[find(v,"offset")];
    return Math.min(span.end,span.start+Math.max(0,v-span.offset));
  };
  function snap(t:number) {
    const i = find(t,"start"), span=spans[i];
    return t>span.end ? spans[i+1]?.start ?? span.end : Math.max(span.start,t);
  }
  function online(t:number) {
    const span = observed[find(t,"start",observed)];
    return t>=span.start && t<=span.end;
  }
  return {spans,length,empty,offset,time,snap,online,interrupted};
}

export function teleport(a: Point, b: Point, speed:TravelRule) {
  return !!jumpKind(a,b,distance(a,b),speed);
}

export function metersPerSecond(a: Point,b: Point) {
  if(sameRide(a,b) && validKph(b.ride?.kph))return b.ride.kph/3.6;
  const dt = b.timestamp-a.endTime;
  const meters=distance(a,b);
  return dt>0 && (!(a.ride || b.ride) || possibleMotion(meters,dt)) ? meters*1000/dt : 0;
}

// Monotone cubic Hermite interpolation per horizontal axis. Harmonic means
// limit tangents at corners, so turns cannot overshoot either endpoint.
function tangent(a:number,b:number) {
  return a*b>0 ? 2*a*b/(a+b) : 0;
}
export function pathPoint(rows: Point[], i: number, t: number, speed:TravelRule, smooth: boolean) {
  const a=rows[i], b=rows[i+1] ?? a;
  if (!t || a===b) return {x:a.x,z:a.z};
  if(sameRide(a,b))return {x:a.x+t*(b.x-a.x),z:a.z+t*(b.z-a.z)};
  const prev = smooth && rows[i-1] && !disconnected(rows[i-1],a,speed) ? rows[i-1] : undefined;
  const next = smooth && rows[i+2] && !disconnected(b,rows[i+2],speed) ? rows[i+2] : undefined;
  function axis(k:"x"|"z") {
    const d = b[k]-a[k];
    if (!smooth) return a[k]+t*d;
    const m = prev ? tangent(a[k]-prev[k],d) : d;
    const n = next ? tangent(d,next[k]-b[k]) : d;
    return a[k] + t*(m+t*(3*d-2*m-n+t*(m+n-2*d)));
  }
  return {x:axis("x"),z:axis("z")};
}

export function seek(rows: Point[], t: number) {
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = low + high >>> 1;
    if (rows[mid].timestamp <= t) low = mid + 1;else high = mid;
  }
  return Math.max(0, low - 1);
}

export function frame(rows: Point[], t: number, speed:TravelRule, smooth=false) {
  const i = seek(rows, t),
    p = rows[i],
    next = rows[i + 1];
  if (!p) return null;
  const idle = isIdle(p) && t <= p.endTime,
    gap = !!next && t > p.endTime && !!disconnected(p, next, speed);
  const a = next && !gap && t > p.endTime ? (t - p.endTime) / Math.max(1, next.timestamp - p.endTime) : 0;
  const xy = pathPoint(rows,i,a,speed,smooth);
  return {
    i,
    p,
    world: p.world,
    x: +xy.x.toFixed(2),
    y: +(p.y+((next?.y ?? p.y)-p.y)*a).toFixed(2),
    z: +xy.z.toFixed(2),
    fraction:a,
    ride:t===p.timestamp || next && sameRide(p,next)?p.ride:undefined,
    teleport:gap && teleport(p,next,speed),
    idle,
    gap
  };
}

export function speedAt(rows:Point[],cursor:ReturnType<typeof frame>,speed:TravelRule) {
  if(!cursor || cursor.gap || cursor.idle)return 0;
  if(validKph(cursor.ride?.kph))return cursor.ride.kph/3.6;
  const {p,i,fraction}=cursor;
  if(fraction && rows[i+1])return metersPerSecond(p,rows[i+1]);
  if(p.timestamp===p.endTime && i>0 && !disconnected(rows[i-1],p,speed))return metersPerSecond(rows[i-1],p);
  return 0;
}

export function metrics(rows: Point[], speed:TravelRule) {
  let dist = 0, railDistance = 0,
    min = Infinity,
    max = -Infinity,
    ms = 0, fastest = 0;
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i],
      prev = rows[i - 1];
    min = Math.min(min, p.y);
    max = Math.max(max, p.y);
    ms += p.endTime - p.timestamp;
    if (prev && !disconnected(prev, p, speed)) {
      const meters=distance(prev,p);
      dist+=meters;
      if(sameRide(prev,p))railDistance+=meters;
      fastest = Math.max(fastest,metersPerSecond(prev,p));
      ms += Math.max(0, p.timestamp - prev.endTime);
    }
  }
  return {
    dist,railDistance,railShare:dist?100*railDistance/dist:null,
    min,
    max,
    ms,
    fastest,
    kmh: ms > 0 ? dist * 3600 / ms : 0
  };
}
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function gpx(tracks: {name:string;rows:Point[]}[], speed:TravelRule) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?><gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Minecraft GIS">'];
  for(const {name,rows} of tracks){
    if(!rows.length)continue;
    out.push("<trk><name>"+escape(name)+"</name>");
    rows.forEach((p, i) => {
      if (!i || disconnected(rows[i - 1], p, speed)) out.push((i ? "</trkseg>" : "") + "<trkseg>");
      // Retain legacy coordinate projection; game coordinates are not GPS coordinates.
      for (const t of new Set([p.timestamp, p.endTime])) {
        out.push(`<trkpt lat="${(p.z / 10000).toFixed(6)}" lon="${(p.x / 10000).toFixed(6)}"><ele>${p.y}</ele><time>${new Date(t).toISOString()}</time></trkpt>`);
      }
    });
    out.push("</trkseg></trk>");
  }
  return out.join("")+"</gpx>";
}
