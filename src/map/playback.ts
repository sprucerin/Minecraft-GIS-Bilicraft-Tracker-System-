import {jumpColors,breakReason,type TravelRule} from "../travel.ts";
import {asArray} from "ol/color.js";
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
import { pathPoint, seek, speedAt, type frame } from "../utils/track.ts";
import type { ColorScale } from "./trackColors.ts";
import { jumpIndex,routeIndex,type Trail } from "../utils/replay.ts";
import { toMap, type XY } from "./coordinates.ts";
import { rideLabel, sameRide } from "../utils/rideReplay.ts";

type Playback = {
  width?:number; opacity?:number; labels?:boolean;
  rows: Sample[]; name: string; scale: ColorScale; speed:TravelRule;
  smooth: boolean; showTeleports: boolean; trail:Trail; fade:boolean;
};
const size = 512;
const curveSteps = 8;

// Draw in screen pixels so chevrons stay legible at every map and export zoom.
// One batched geometry per block, independent of speed/height colour changes.
function arrows(width:number,opacity:number) {
  return new Style({zIndex:3,renderer:(pixels,state)=>{
    const ctx=state.context,r=state.pixelRatio,spacing=30*r;
    const paths=state.geometry.getType()==="MultiLineString"?pixels as number[][][]:[pixels as number[][]];
    ctx.save();
    ctx.globalAlpha*=opacity;
    ctx.lineJoin="round";ctx.lineCap="round";
    ctx.beginPath();
    const size=r*Math.max(2.4,Math.min(5,3.4*width));
    for(const path of paths){
      let offset=spacing*.4;
      for(let i=1;i<path.length;i++){
        const [x,z]=path[i-1],dx=path[i][0]-x,dz=path[i][1]-z;
        const length=Math.hypot(dx,dz);
        if(!length)continue;
        const u=dx/length,v=dz/length;
        for(;offset<length;offset+=spacing){
          const cx=x+u*offset,cy=z+v*offset;
          if(cx< -12*r || cy< -12*r || cx>ctx.canvas.width+12*r || cy>ctx.canvas.height+12*r)continue;
          for(const d of [0,1.55]){
            const a=cx-d*u*size,b=cy-d*v*size;
            ctx.moveTo(a-(u+v)*size,b+(u-v)*size);
            ctx.lineTo(a,b);ctx.lineTo(a-(u-v)*size,b-(v+u)*size);
          }
        }
        offset-=length;
      }
    }
    ctx.strokeStyle="#102131";ctx.lineWidth=3.6*r;ctx.stroke();
    ctx.strokeStyle="#e1faff";ctx.lineWidth=1.65*r;ctx.stroke();
    ctx.restore();
  }});
}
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
  const rides:number[][][]=[];
  let riding=-1;
  let active: Run | undefined;
  for (let i=begin;i<end;i++) {
    const p = rows[i], prev = rows[i-1];
    if (p.world !== world) { active=undefined; continue; }
    const split = prev?breakReason(prev,p,distance(prev,p),speed):"gap";
    if (scale && (!p.ride || p.ride.end || p.ride.run===p.timestamp)) (isIdle(p) ? stops : split ? starts : samples).push(...toMap(p.x,p.z));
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
    const train=sameRide(prev,p);
    const steps = Math.max(smooth && !train ? curveSteps : 1,Math.ceil(Math.abs(b-a)*32));
    const cutoff=Math.max(0,Math.min(1,(from-prev.endTime)/Math.max(1,p.timestamp-prev.endTime)));
    const origin=cutoff?pathPoint(rows,i-1,cutoff,speed,smooth):prev;
    let last = toMap(origin.x,origin.z);
    if(train && cutoff<1){
      if(riding!==i-1 || !rides.length)rides.push([last]);
      rides.at(-1)!.push(toMap(p.x,p.z));
      riding=i;
    }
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
  if(rides.length){
    const directions=new Feature(new MultiLineString(rides));
    directions.setStyle(arrows(width,alpha*(scale?1:.5)));
    features.push(directions);
  }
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
  const rideText=new Text({offsetX:11,offsetY:16,textAlign:"left",font:"bold 13px system-ui",
    fill:new Fill({color:"#80d8ff"}),stroke:new Stroke({color:"#142434",width:3})});
  const rideStyle=new Style({text:rideText});
  const stroke = new Stroke({width:3*width});
  const plain=new Style({stroke}),trainLine=[plain,arrows(width,opacity)];
  line.setStyle(plain);
  cursor.getSource()!.addFeatures([line, marker]);
  let last = -1, through = 0, tick = -1;
  function update(p: ReturnType<typeof frame>,time:number) {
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
      if(labels && p.ride){
        rideText.setText(rideLabel(p.ride)+" · "+Math.round(speedAt(rows,p,speed)*3.6)+" km/h");
        marker.setStyle([label,rideStyle]);
      }else marker.setStyle(label);
      const begin=p.fraction && seconds?Math.max(0,(windowStart-p.p.endTime)/(rows[p.i+1].timestamp-p.p.endTime)):0;
      const origin=begin?pathPoint(rows,p.i,begin,speed,smooth):p.p;
      const piece = [toMap(origin.x,origin.z)];
      if (trail!=="position" && p.fraction && rows[p.i+1]) {
        line.setStyle(sameRide(p.p,rows[p.i+1])?trainLine:plain);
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
    update(cursors:ReturnType<typeof frame>[],time:number){
      paths.forEach((p,i)=>p.update(cursors[i],time));
    },
    jumps(point:XY,radius:number){
      return paths.flatMap(p=>p.jumps(point,radius)).sort((a,b)=>a.miss-b.miss || b.b.timestamp-a.b.timestamp);
    },
    hits(point:XY,radius:number){
      return paths.flatMap(p=>p.hits(point,radius)).sort((a,b)=>a.miss-b.miss);
    }
  };
}
