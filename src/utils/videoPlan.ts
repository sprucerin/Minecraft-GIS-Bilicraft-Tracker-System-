import type {Bounds} from "../map/coordinates.ts";
import {replayTiming,videoClock,type TimingInput} from "./replayTiming.ts";

export const heatModes = {
  blend:"分段渐变", accumulate:"持续累积", trail:"余辉拖尾"
} as const;
export type HeatMode = keyof typeof heatModes;

type HeatTime = {start:number;end:number;seconds:number;rate:number};
export type ContinuousHeat = HeatTime & {
  mode:"accumulate"|"trail"; initialMs:number; halfLifeMs:number; gain:number;
};
export type HeatProgram = (HeatSequence & {mode:"blend"}) | ContinuousHeat;

export function continuousHeat(mode:ContinuousHeat["mode"],start:number,end:number,timing:TimingInput,
  initialMinutes:number,halfLifeSeconds:number,gain:number):ContinuousHeat{
  if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start)
    throw Error("请选择有效的起止时间，结束时间应晚于开始时间");
  const initialMs=mode==="accumulate"?Math.round(initialMinutes*60000):0;
  if(!Number.isSafeInteger(initialMs) || initialMs<0 || initialMs>=end-start)
    throw Error("首帧预先累积的时间应小于整个时段");
  const halfLifeMs=mode==="trail"?Math.round(halfLifeSeconds*1000):Infinity;
  if(mode==="trail" && (!Number.isSafeInteger(halfLifeMs) || halfLifeMs<=0))
    throw Error("请输入大于零的半衰期");
  if(!(gain>0 && gain<=100))throw Error("单点增益范围为大于 0 至 100 倍");
  const result=replayTiming(end-start-initialMs,timing);
  if(!result)throw Error("请填写有效的视频时长或倍速");
  return {mode,start,end,initialMs,halfLifeMs,gain,...result};
}

export function heatTime({start,end,initialMs}:ContinuousHeat,progress:number){
  return Math.min(end-1,start+initialMs+Math.floor((end-start-initialMs)*progress));
}

export type HeatSequence = {
  start:number; step:number; count:number; end:number; seconds:number; rate:number;
};

export function heatSequence(start:number, minutes:number, count:number, timing:TimingInput, fps:number):HeatSequence {
  const step=Math.round(minutes*60000), end=start+step*count;
  if(!Number.isFinite(start) || start<0)throw Error("请选择有效的首张开始时间");
  if(!Number.isInteger(count) || count<2 || count>10000)throw Error("请输入 2 至 10000 之间的整数张数");
  if(!(step>0) || !Number.isSafeInteger(end) || end>253402214400000)throw Error("请检查每张覆盖的时间和结束日期");
  const result=replayTiming(step*count,timing);
  if(!result)throw Error("请填写有效的视频时长或倍速");
  if(videoClock(result.seconds,fps).frames<2*count-1)
    throw Error("每两张图之间至少需要一帧渐变，请延长视频、提高帧率或减少张数");
  return {start,step,count,end,...result};
}

// Only retain indices of overlapping stays. A record exactly at a cut belongs
// to the next interval. A stay spanning the cut contributes once on each side.
export function* heatWindows(rows:Float64Array, {start,step,count}:HeatSequence){
  const first=new Int32Array(count).fill(-1);
  const next=new Int32Array(rows.length/6);
  for(let i=0;i<rows.length;i+=6){
    const bucket=Math.max(0,Math.floor((rows[i+4]-start)/step));
    if(bucket>=count || rows[i+5]<start)continue;
    next[i/6]=first[bucket];
    first[bucket]=i;
  }
  const active:number[]=[];
  for(let n=0;n<count;n++){
    for(let i=first[n];i!==-1;i=next[i/6])active.push(i);
    const xy=new Float32Array(active.length*2);
    const cut=start+(n+1)*step;
    let k=0,keep=0;
    for(const i of active){
      xy[k++]=rows[i+1];
      xy[k++]=rows[i+2];
      if(rows[i+5]>=cut)active[keep++]=i;
    }
    active.length=keep;
    yield xy;
  }
}

// Spread transitions across whole frame intervals so that every original
// heatmap (including the first and last) appears unblended at least once.
export function heatBlend(index:number, frames:number, count:number){
  const at=(n:number)=>Math.round(n*(frames-1)/(count-1));
  let left=Math.min(count-2,Math.floor(index*(count-1)/(frames-1)));
  if(left<count-2 && index>=at(left+1))left++;
  const a=at(left), b=at(left+1);
  const t=(index-a)/(b-a);
  return {left,alpha:t*t*(3-2*t)};
}

const even=(n:number)=>Math.max(2,2*Math.round(n/2));
export const panelWidth=(height:number)=>even(height*250/900);

export function videoSize(preset:number, bounds?:Bounds){
  const width=preset*16/9;
  if(!bounds)return {width,height:preset};
  const dx=bounds.maxX-bounds.minX, dz=bounds.maxZ-bounds.minZ;
  if(!(dx>0 && dz>0 && Number.isFinite(dx+dz)))throw Error("地图边界无效");
  // The chosen resolution includes the side panel. Fit both within the
  // encoder's pixel budget while retaining the world's aspect on the left.
  const scale=Math.min(preset/dz,width/(dx+dz*250/900));
  const height=even(dz*scale);
  return {width:Math.min(width,even(dx*scale)+panelWidth(height)),height};
}

export function videoExtent(bounds:Bounds,width:number,height:number){
  const dx=bounds.maxX-bounds.minX, dz=bounds.maxZ-bounds.minZ;
  const resolution=Math.max(dx/width,dz/height);
  const w=dx/resolution,h=dz/resolution;
  return {resolution,x:(width-w)/2,y:(height-h)/2,w,h,
    center:[bounds.minX+dx/2,-(bounds.minZ+dz/2)]};
}
