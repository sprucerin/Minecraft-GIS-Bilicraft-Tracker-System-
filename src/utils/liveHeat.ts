import {worldBounds,type Bounds,type Camera} from "../map/coordinates.ts";
import {renderPacked,type HeatStyle} from "./renderHeat.ts";
import {timings} from "./performance.ts";

export type Raster={picture:ImageBitmap|null;bounds:Bounds;preview:boolean;count:number;histogram:Uint32Array};

export function heatPlan(c:Camera,style:HeatStyle,preview:boolean,pixelRatio=1){
  const r=c.resolution,b=c.bounds;
  const radius=Math.max(style.radius,Math.sqrt(style.radius)*r);
  // Limit both the number of preview pixels and the kernel footprint. A
  // fixed half-size preview is still expensive near dense, medium zooms.
  const scale=preview?Math.min(.65,5*r/radius):
    Math.min(pixelRatio,2,4096/Math.max(c.width,c.height),Math.sqrt(9e6/(c.width*c.height)));
  const pad=preview?96*r:0;
  const bounds=pad?{minX:b.minX-pad,minZ:b.minZ-pad,maxX:b.maxX+pad,maxZ:b.maxZ+pad}:b;
  return {bounds,options:{...style,radius,blocksPerPixel:r/scale,maxDimension:preview?2048:4096}};
}

export function sameCamera(a:Camera,b:Camera){
  return a.world===b.world && a.width===b.width && a.height===b.height &&
    a.resolution===b.resolution && a.view.x===b.view.x && a.view.z===b.view.z;
}

// Keep one in-flight job and only the most recent camera. Cancelling a large
// final pass terminates its worker. Previews never serialize a PNG.
export function liveRenderer(xy:Float32Array,style:HeatStyle,
  publish:(frame:Raster,camera:Camera)=>void,failed:(error:unknown)=>void){
  let target:Camera|undefined,job:{controller:AbortController;preview:boolean}|undefined;
  let next=0,settle=0,last=-Infinity,final=false,stopped=false;

  function queue(){
    if(job || next || stopped || !target)return;
    const wait=final?0:Math.max(0,last+120-performance.now());
    next=window.setTimeout(()=>{next=0;void draw()},wait);
  }
  async function draw(){
    if(!target || stopped)return;
    const c=target,preview=!final;
    target=undefined;
    last=performance.now();
    const token=new AbortController();
    job={controller:token,preview};
    try{
      const {bounds,options}=heatPlan(c,style,preview,window.devicePixelRatio || 1);
      const v=c.bounds,w=worldBounds(c.world);
      const histogramBounds={minX:Math.max(v.minX,w.minX),minZ:Math.max(v.minZ,w.minZ),
        maxX:Math.min(v.maxX,w.maxX),maxZ:Math.min(v.maxZ,w.maxZ)};
      const baked=await renderPacked(xy.slice(),bounds,{...options,histogramBounds},token.signal);
      let picture:ImageBitmap|null=null;
      if(baked){
        picture=baked.canvas instanceof ImageBitmap?baked.canvas:await createImageBitmap(baked.canvas);
      }
      if(token.signal.aborted){picture?.close();return}
      if(!preview)timings.heatRender=baked?.densityMs??0;
      publish({bounds,picture,preview,count:baked?.pointCount??0,histogram:baked?.histogram??new Uint32Array(256)},c);
    }catch(error){
      if(!token.signal.aborted && !preview)failed(error);
    }finally{
      if(job?.controller===token){job=undefined;queue()}
    }
  }
  let previous:Camera|undefined;
  function move(c:Camera){
    if(stopped || previous && sameCamera(previous,c))return;
    if(final){
      // On a slow device the settle timer can fire while a preview is still
      // drawing. Only cancel a running full-resolution pass. Repeatedly
      // cancelling the preview here can starve the map throughout a drag.
      if(job && !job.preview){job.controller.abort();job=undefined}
      clearTimeout(next);next=0;
    }
    previous=target=c;
    final=false;
    queue();
    clearTimeout(settle);
    settle=window.setTimeout(()=>finish(c),180);
  }
  function finish(c:Camera){
    if(stopped)return;
    clearTimeout(settle);
    clearTimeout(next);next=0;
    final=true;target=c;queue();
  }
  function stop(){
    stopped=true;
    clearTimeout(next);
    clearTimeout(settle);
    job?.controller.abort();
  }
  return {move,finish,stop};
}
