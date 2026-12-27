import {jumpColors,breakReason,type TravelRule} from "../travel.ts";
import {asArray} from "ol/color.js";
import {overlap,overlapColor} from "./overlap.ts";
import type {Railway} from "./railway.ts";
import Feature from "ol/Feature.js";
import LineString from "ol/geom/LineString.js";
import MultiLineString from "ol/geom/MultiLineString.js";
import MultiPoint from "ol/geom/MultiPoint.js";
import Point from "ol/geom/Point.js";
import { liveVectors } from "./vectorOptions.ts";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import { Circle, Fill, Stroke, Style, Text } from "ol/style.js";
import { distance, isIdle, type Point as Sample } from "../shared.ts";
import { pathPoint, seek, type frame } from "../utils/track.ts";
import type { ColorScale } from "./trackColors.ts";
import { jumpIndex,routeIndex,type Trail } from "../utils/replay.ts";
import { toMap, type XY } from "./coordinates.ts";

type Playback = {
  width?:number; opacity?:number; labels?:boolean;
  rows: Sample[]; name: string; scale: ColorScale; speed:TravelRule;
  smooth: boolean; showTeleports: boolean; trail:Trail; fade:boolean;
};
const size = 512;
const curveSteps = 8;
const layer = (samples = false) => new VectorLayer({ ...liveVectors,
  source: new VectorSource<Feature>({ wrapX: false }), declutter: samples
});

function dot(color: string, radius = 2.4, thin = false) {
  return new Circle({ radius, fill: new Fill({ color }), declutterMode: thin ? "declutter" : "none",
    stroke: radius > 3 ? new Stroke({ color:"#142434", width:2 }) : undefined });
}

// Group runs into a few multi-geometries per block. The test for a break always
// uses the real predecessor, including the first point in a new block.
export function segments(rows: Sample[], world: string, speed:TravelRule, palette: ColorScale | string,
  begin: number, end: number, smooth=false, showTeleports=false, alpha=1, from=-Infinity,width=1) {
  // A string draws the faint, not-yet-played path in the same player's colour.
  const scale=typeof palette==="string"?undefined:palette;
  const future=typeof palette==="string" && palette ? palette+"66" : "#c1d2e466";
  type Run = {flat:number[]; ends:number[]};
  const groups = new Map<string,Run>();
  const stops: number[] = [], starts: number[] = [], samples:number[] = [];
  const jumps=new Map<string,Run>();
  let active: Run | undefined;
  for (let i=begin;i<end;i++) {
    const p = rows[i], prev = rows[i-1];
    if (p.world !== world) { active=undefined; continue; }
    const split = prev?breakReason(prev,p,distance(prev,p),speed):"gap";
    if (scale) (isIdle(p) ? stops : split ? starts : samples).push(...toMap(p.x,p.z));
    if (split) {
      if (showTeleports && split!=="gap") {
        const score=typeof speed==="number"?100:p.jump?.score??p.analysis?.score??100;
        // A small number of opacity bands keeps long paths batched.
        const level=score>=80?1:score>=60 ? .85 : score>=45 ? .70 : .56;
        const opacity=Math.round(level*(scale?255:136)*alpha);
        const color=jumpColors[split]+(opacity===255?"":opacity.toString(16).padStart(2,"0"));
        const run=jumps.get(color)??{flat:[],ends:[]};
        run.flat.push(...toMap(prev.x,prev.z),...toMap(p.x,p.z));
        run.ends.push(run.flat.length);
        jumps.set(color,run);
      }
      active = undefined;
      continue;
    }
    const [a,b] = scale ? scale.segment(prev,p) : [0,0];
    const steps = Math.max(smooth ? curveSteps : 1,Math.ceil(Math.abs(b-a)*32));
    const cutoff=Math.max(0,Math.min(1,(from-prev.endTime)/Math.max(1,p.timestamp-prev.endTime)));
    const origin=cutoff?pathPoint(rows,i-1,cutoff,speed,smooth):prev;
    let last = toMap(origin.x,origin.z);
    for (let k=Math.floor(steps*cutoff)+1;k<=steps;k++) {
      const color = scale ? scale.color(a+(b-a)*(k-.5)/steps) : future;
      let run = groups.get(color);
      if (!run) {
        run = {flat:[],ends:[]};
        groups.set(color,run);
      }
      if (run !== active) {
        if (run.flat.length) run.ends.push(run.flat.length);
        run.flat.push(...last);
        active = run;
      }
      const xy = k===steps ? p : pathPoint(rows,i-1,k/steps,speed,smooth);
      last = toMap(xy.x,xy.z);
      run.flat.push(...last);
    }
  }
  const features: Feature[] = [];
  for (const [color,run] of groups) {
    run.ends.push(run.flat.length);
    const f = new Feature(new MultiLineString(run.flat,"XY",run.ends));
    const ink=alpha===1 ? color : color.slice(0,7)+Math.max(1,Math.round(alpha*255)).toString(16).padStart(2,"0");
    f.setStyle(new Style({stroke:new Stroke({color:ink,width:(scale?3:1.6)*width})}));
    features.push(f);
  }
  for(const [color,run] of jumps){
    const jump = new Feature(new MultiLineString(run.flat,"XY",run.ends));
    jump.setStyle(new Style({stroke:new Stroke({color,width:2*width,lineDash:[7,6]})}));
    features.push(jump);
  }
  for (const [coords,color] of [[stops,scale?.tint??"#fabb66"],[starts,scale?.tint??"#4ed2ab"],[samples,scale?.tint??"#ffffff66"]] as const) {
    if (!coords.length) continue;
    const f = new Feature(new MultiPoint(coords,"XY"));
    f.setStyle(new Style({image:dot(color,(coords===samples?1.3:2.4)*width,true),zIndex:coords===samples?1:2}));
    features.push(f);
  }
  return features;
}

export function playbackLayers(track: Playback, world: string, interactive = true) {
  const { rows, speed, scale, name, smooth, showTeleports, trail,fade,width=1,opacity=1,labels=true } = track;
  const {tint}=scale;
  const seconds=Number(trail)||0;
  const index=!interactive || trail==="position"?null:routeIndex(rows,name,speed,smooth);
  const jumpHits=index && showTeleports && opacity>0?jumpIndex(rows,name,speed):null;
  const first=rows[0]?.timestamp??0;
  let windowStart=first, windowEnd=Infinity;
  const history = layer(), passed = layer(true), tail = layer(true), cursor = layer();
  for(const path of [history,passed,tail])path.setOpacity(opacity);
  const layers = [history, passed, tail, cursor];
  const features: Feature[] = [];
  if(trail==="all") for (let i = 0; i < rows.length; i += size) {
    features.push(...segments(rows, world, speed, tint??"", i, Math.min(i + size, rows.length),smooth,showTeleports,1,-Infinity,width));
  }
  history.getSource()!.addFeatures(features);
  const marker = new Feature(new Point([0, 0])), line = new Feature(new LineString([]));
  const style = (color: string) => new Style({
    image: dot(color, 6), text: labels ? new Text({text:name,offsetX:11,textAlign:"left",font:"bold 13px system-ui",
      fill:new Fill({color}),stroke:new Stroke({color:"#142434",width:3})}) : undefined
  });
  const active = style(tint??"#7ef4d4"), idle = style(tint??"#fabb66");
  const scoreText=new Text({offsetX:11,offsetY:16,textAlign:"left",font:"bold 13px system-ui",
    fill:new Fill({color:overlapColor(undefined)}),stroke:new Stroke({color:"#142434",width:3})});
  const scoreStyle=new Style({text:scoreText});
  const stroke = new Stroke({width:3*width});
  line.setStyle(new Style({stroke}));
  cursor.getSource()!.addFeatures([line, marker]);
  let last = -1, through = 0, tick = -1;
  function update(p: ReturnType<typeof frame>,time:number,rail?:Railway|null) {
    windowStart=seconds?time-seconds*1000:first;
    windowEnd=trail==="all"?Infinity:time;
    cursor.setVisible(!!p && !p.gap && p.world === world);
    const show=!!rows.length && time>=first;
    passed.setVisible(show); tail.setVisible(show);
    if(!show)return;
    const i=p?.i??seek(rows,time);
    if(seconds && (last!==i || Math.floor(time/250)!==tick)){
      tick=Math.floor(time/250);
      const features:Feature[]=[];
      const n=fade?12:1;
      let start=seek(rows,windowStart);
      if(rows[start].endTime<windowStart)start++;
      for(let j=1;j<=n && start<=i;j++){
        const end=Math.min(i+1,seek(rows,windowStart+j*seconds*1000/n)+1);
        if(end<=start || rows[start].timestamp>windowStart+j*seconds*1000/n)continue;
        features.push(...segments(rows,world,speed,scale,start,end,smooth,showTeleports,j/n,windowStart,width));
        start=end;
      }
      tail.getSource()!.clear(true);
      tail.getSource()!.addFeatures(features);
      last=i;
    }else if(!seconds && trail!=="position" && last!==i) {
      if (i < through) {
        passed.getSource()!.clear(true);
        through = 0;
      }
      while (through + size <= i + 1) {
        passed.getSource()!.addFeatures(segments(rows,world,speed,scale,through,through+size,smooth,showTeleports,1,-Infinity,width));
        through += size;
      }
      tail.getSource()!.clear(true);
      tail.getSource()!.addFeatures(segments(rows,world,speed,scale,through,i+1,smooth,showTeleports,1,-Infinity,width));
      last = i;
    }
    if (p && cursor.getVisible()) {
      const xy = toMap(p.x,p.z);
      marker.getGeometry()!.setCoordinates(xy);
      const label=p.idle?idle:active;
      const value=labels && rail?overlap(rail,rows,time,speed,smooth):undefined;
      if(labels && rail!==undefined){
        scoreText.setText("铁路匹配度 "+(value===undefined?"—":value+"%"));
        scoreText.getFill()!.setColor(overlapColor(value));
        marker.setStyle([label,scoreStyle]);
      }else marker.setStyle(label);
      const begin=p.fraction && seconds?Math.max(0,(windowStart-p.p.endTime)/(rows[p.i+1].timestamp-p.p.endTime)):0;
      const origin=begin?pathPoint(rows,p.i,begin,speed,smooth):p.p;
      const piece = [toMap(origin.x,origin.z)];
      if (trail!=="position" && p.fraction && rows[p.i+1]) {
        const [a,b] = scale.segment(p.p, rows[p.i+1]);
        const ink=asArray(scale.color(a+(b-a)*p.fraction)).slice();
        ink[3]=opacity;
        stroke.setColor(ink);
        if (smooth) for (let j=Math.floor(begin*curveSteps)+1;j<curveSteps*p.fraction;j++) {
          const pt = pathPoint(rows,p.i,j/curveSteps,speed,true);
          piece.push(toMap(pt.x,pt.z));
        }
        piece.push(xy);
      }
      line.getGeometry()!.setCoordinates(piece.length>1 ? piece : []);
    }
  }
  function hits(point:XY,radius:number) {
    return index?.(point,radius,windowStart,windowEnd)??[];
  }
  function jumps(point:XY,radius:number){
    return jumpHits?.(point,radius,windowStart,windowEnd)??[];
  }
  return { layers, update, hits, jumps };
}

export function groupLayers(tracks:Playback[],world:string,interactive=true){
  const paths=tracks.map(t=>playbackLayers(t,world,interactive));
  return {
    layers:[0,1,2,3].flatMap(i=>paths.map(p=>p.layers[i])),
    update(cursors:ReturnType<typeof frame>[],time:number,rail?:Railway|null){
      paths.forEach((p,i)=>p.update(cursors[i],time,rail));
    },
    jumps(point:XY,radius:number){
      return paths.flatMap(p=>p.jumps(point,radius)).sort((a,b)=>a.miss-b.miss || b.b.timestamp-a.b.timestamp);
    },
    hits(point:XY,radius:number){
      return paths.flatMap(p=>p.hits(point,radius)).sort((a,b)=>a.miss-b.miss);
    }
  };
}
