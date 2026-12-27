import type {PlayerStats} from "../types";
import type {SceneView} from "./replayScene";
import type {Layers} from "./vectors";
import type {Bounds} from "./coordinates";
import {surface} from "./raster";
import {decodeFeed} from "../heatFeed";
import {heatBlend,heatWindows,heatTime,type HeatProgram} from "../utils/videoPlan";
import {dispose,renderPacked,type HeatStyle} from "../utils/renderHeat";
import {heatPlan} from "../utils/liveHeat";
import {rasterStream} from "../utils/rasterStream";

export type HeatView = SceneView & {
  layers:Layers; heat:HeatStyle; players:PlayerStats[]; snapshotId:string;
  from:number; to:number;
};
export type HeatJob = HeatView & HeatProgram & {full?:Bounds};
export type HeatFrame = {time:number; from:number; to:number; points:number; slice?:number};

type Ctx=CanvasRenderingContext2D;

async function readRows(job:HeatJob,signal:AbortSignal){
  const query=new URLSearchParams({world:job.camera.world,timeRange:"custom",timestamps:"1",
    customStartTime:String(job.start),customEndTime:String(job.end-1)});
  const res=await fetch("/api/heatmap/live?"+query,{signal});
  if(!res.ok)throw Error("无法读取热力图数据，请缩短范围或稍后重试");
  const {header,rows}=decodeFeed(await res.arrayBuffer());
  signal.throwIfAborted();
  if(header.snapshotId!==job.snapshotId || !header.timed || header.delta || header.rolling)
    throw Error("数据版本已变更，请刷新后重新导出");
  if(!rows.length)throw Error("这个世界在所选时段内没有有效热力点");
  return rows;
}

export function heatFrames(ctx:Ctx,width:number,job:HeatJob,signal:AbortSignal,
  draw:(target:Ctx, image?:CanvasImageSource)=>Promise<void>){
  const {height}=ctx.canvas;
  const {camera,full}=job;
  const resolution=camera.resolution*Math.max(camera.width/width,camera.height/height);
  const {x,z}=camera.view;
  const bounds=full ?? {minX:x-width*resolution/2,maxX:x+width*resolution/2,
    minZ:z-height*resolution/2,maxZ:z+height*resolution/2};
  const r=Math.max((bounds.maxX-bounds.minX)/width,(bounds.maxZ-bounds.minZ)/height);
  const {options}=heatPlan({...camera,width,height,resolution:r,bounds},job.heat,false);
  if(job.mode!=="blend"){
    // Downsample very broad kernels before stamping, just like live density.
    const radius=Math.min(1024,Math.max(1,Math.round(options.radius/r)));
    const scale=Math.max(1,Math.floor(radius/12));
    let stream:ReturnType<typeof rasterStream>|undefined;
    return {async drawFrame(index:number,frames:number):Promise<HeatFrame>{
      if(!stream){
        const rows=await readRows(job,signal);
        stream=rasterStream({rows,palette:job.heat.colorPalette,options:{
          bounds,width:Math.max(1,Math.round(width/scale)),height:Math.max(1,Math.round(height/scale)),
          radius:radius/scale,intensity:job.heat.intensity,curve:job.heat.curve,gain:job.gain,halfLifeMs:job.halfLifeMs
        }},signal);
      }
      const time=heatTime(job,index/(frames-1));
      const {image,count}=await stream.next(time);
      try{
        signal.throwIfAborted();
        await draw(ctx,image);
      }finally{if("close" in image)image.close()}
      return {time,from:job.start,to:job.mode==="trail"?job.end:time,points:count};
    },dispose(){stream?.dispose()}};
  }

  // Cross-fade just two adjacent opaque pictures. Shared pixels retain
  // constant opacity even when the underlying heat layer is translucent.
  const counts=new Uint32Array(job.count);
  const pair=[surface(width,height),surface(width,height)];
  let windows:ReturnType<typeof heatWindows>|undefined, baked=-1;
  return {async drawFrame(index:number,frames:number):Promise<HeatFrame>{
    windows??=heatWindows(await readRows(job,signal),job);
    const {left,alpha}=heatBlend(index,frames,job.count);
    while(baked<left+1){
      signal.throwIfAborted();
      const slice=windows.next();
      if(slice.done)throw Error("热力图时间段不完整");
      counts[baked+1]=slice.value.length/2;
      const heat=await renderPacked(slice.value,bounds,options,signal);
      try{
        signal.throwIfAborted();
        await draw(pair[++baked%2],heat?.canvas);
      }finally{dispose(heat)}
    }
    ctx.drawImage(pair[left%2].canvas,0,0);
    ctx.globalAlpha=alpha;
    ctx.drawImage(pair[(left+1)%2].canvas,0,0);
    ctx.globalAlpha=1;
    // The clock traverses the actual recording interval at constant speed.
    // The smoothstep weight is only for mixing pixels, never for telling time.
    const time=Math.min(job.end-1,job.start+Math.floor(index/(frames-1)*(job.end-job.start)));
    const slice=Math.floor((time-job.start)/job.step);
    const from=job.start+slice*job.step;
    return {time,from,to:from+job.step,slice:slice+1,points:counts[slice]};
  },dispose(){
    windows=undefined;
    for(const frame of pair)frame.canvas.width=frame.canvas.height=1;
  }};
}
