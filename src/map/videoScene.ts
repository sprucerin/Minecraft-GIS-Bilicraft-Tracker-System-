import Map from "ol/Map.js";
import View from "ol/View.js";
import {unByKey} from "ol/Observable.js";
import type BaseLayer from "ol/layer/Base.js";
import {fromExtent,minecraft,toMap,type Bounds} from "./coordinates";
import {liveBasemap} from "./live";
import {surface} from "./raster";
import {groupLayers} from "./playback";
import {followCamera,sceneTracks,type ReplayJob} from "./replayScene";
import {setTracks,paintTracks,setStations} from "./railLayers";
import {gridFeatures,markerFeatures,radarFeatures,replace,vectorLayers,visibility} from "./vectors";
import {readSources,readVector} from "../utils/capture";
import {atTime} from "../utils/replay";
import {videoPanel} from "./videoPanel";
import {panelWidth} from "../utils/videoPlan";
import {videoExtent} from "../utils/videoPlan";
import {heatFrames,type HeatJob} from "./heatVideo";

export type VideoJob = (ReplayJob & {full?:Bounds}) | HeatJob;
type Ctx = CanvasRenderingContext2D;

function stage(width:number,height:number,layers:BaseLayer[],ratio=1) {
  const target=surface(width,height).canvas;
  const view=new View({projection:minecraft,enableRotation:false,minResolution:.0001,maxResolution:1e6});
  const map=new Map({target,view,layers,controls:[],interactions:[],pixelRatio:ratio,maxTilesLoading:8});
  // Match OpenLayers' pixel transform exactly. Dividing by ratio instead
  // of multiplying by its reciprocal can leave a subpixel translation.
  // That selects a second compositing pass in CSS pixels on a physical
  // canvas, scaling all vectors a second time for certain frame sizes.
  const cssPerPixel=1/ratio;
  map.setSize([width*cssPerPixel,height*cssPerPixel]);
  return {map,view,target,dispose(){
    map.getLayers().clear();
    map.dispose();
    target.width=target.height=1;
  }};
}

// rendercomplete is also emitted after a failed tile. Reject on tileloaderror
// so a blank or a previous view never makes it into the encoded stream.
async function waitForBase(map:Map,base:ReturnType<typeof liveBasemap>,signal:AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve,reject)=>{
    const stop=()=>finish(signal.reason);
    const ready=map.once("rendercomplete",()=>finish());
    const failed=base.source.once("tileloaderror",()=>finish(Error("当前画面的底图未能完整加载，请检查地图来源后重试")));
    function finish(error?:unknown){
      unByKey([ready,failed]);
      signal.removeEventListener("abort",stop);
      if(error)reject(error);else resolve();
    }
    signal.addEventListener("abort",stop,{once:true});
    try {map.renderSync()} catch(e){finish(e)}
  });
}

async function prepareWorld(job:VideoJob,world:string,width:number,height:number,signal:AbortSignal) {
  const {layers,camera,full}=job;
  const replay="axis" in job?job:undefined;
  const extent=full && videoExtent(full,width,height);
  const same=world===camera.world;
  const saved=same?job.vectors:{};
  const focus=same?job.focus:undefined, system=same?job.system:"";
  const [sources,rail,markers]=await Promise.all([
    job.base?readSources(world,signal,false):[],
    layers.rail && job.railway ? saved.rail ?? readVector(world,"rail",signal).then(v=>v.rail) : undefined,
    layers.markers && job.markers ? saved.markers ?? readVector(world,"markers",signal).then(v=>v.markers) : undefined
  ]);
  signal.throwIfAborted();
  const tracks=replay?sceneTracks(replay.records,world,replay.style):[];
  const paths=groupLayers(tracks.map(t=>({...t,labels:false})),world,false);
  const vectors=vectorLayers();
  visibility(vectors,layers);
  if(rail){setTracks(vectors,rail);paintTracks(vectors,rail,focus,system,layers.railWidth/100)}
  if(markers)replace(vectors.markers,markerFeatures(markers,layers));
  if("heat" in job && layers.radar){
    const dots=radarFeatures(job.players,world);
    for(const f of dots)f.unset("label");
    replace(vectors.radar,dots);
  }
  const overlays=[...Object.values(vectors),...paths.layers];
  // Fetch tiles at output pixel resolution. Keep labels and routes readable
  // at all output sizes by rendering vectors in logical pixels.
  const ratio=Math.min(height/900,width/900);
  const overlay=stage(width,height,overlays,ratio);
  const base=sources.length?liveBasemap(sources,()=>{},true,full):undefined;
  const background=base?stage(width,height,[base.layer]):undefined;
  const fit=Math.max(camera.width/width,camera.height/height);
  let center=extent?.center ?? toMap(camera.view.x,camera.view.z), zoom=camera.resolution;
  function paint(ctx:Ctx,image:HTMLCanvasElement){
    if(extent)ctx.drawImage(image,extent.x,extent.y,extent.w,extent.h,0,0,width,height);
    else ctx.drawImage(image,0,0);
  }
  let previous=0;
  return {world,async draw(ctx:Ctx,time:number,heat?:CanvasImageSource){
    const cursors=replay?tracks.map(t=>atTime(t.rows,time,replay.style.speed,replay.style.smooth)):[];
    const follow=!full && replay && followCamera(cursors,replay.follow,[camera.width,camera.height],zoom);
    const moved=!previous || (follow && (follow.resolution!==zoom ||
      follow.center[0]!==center[0] || follow.center[1]!==center[1]));
    if(moved){
      if(follow){center=follow.center;zoom=follow.resolution}
      const resolution=extent?.resolution ?? zoom*fit;
      if(background && base){
        background.view.setCenter(center);
        background.view.setResolution(resolution);
        await waitForBase(background.map,base,signal);
      }
      signal.throwIfAborted();
      overlay.view.setCenter(center);
      overlay.view.setResolution(resolution*ratio);
      if(layers.grid)replace(vectors.grid,gridFeatures(fromExtent(overlay.view.calculateExtent(overlay.map.getSize())),resolution*ratio));
      if(rail && previous!==resolution)setStations(vectors,rail,resolution*ratio,focus,system,layers.railWidth/100);
      previous=resolution;
    }
    ctx.fillStyle="#101b28";
    ctx.fillRect(0,0,width,height);
    if(background){
      ctx.save();
      ctx.filter="brightness("+layers.light+"%)";
      paint(ctx,background.target);
      ctx.restore();
    }
    if(heat){
      ctx.globalAlpha=layers.heatAlpha/100;
      ctx.drawImage(heat,0,0,width,height);
      ctx.globalAlpha=1;
    }
    if(replay || moved){
      paths.update(cursors,time);
      overlay.map.renderSync();
    }
    paint(ctx,overlay.target);
  },dispose(){
    background?.dispose();
    base?.dispose();
    overlay.dispose();
    for(const layer of overlays){layer.getSource()?.dispose();layer.dispose()}
  }};
}

export function videoScene(ctx:Ctx,job:VideoJob,signal:AbortSignal) {
  const {width,height}=ctx.canvas;
  const mapWidth=width-panelWidth(height);
  const panel=videoPanel(ctx,mapWidth,job);
  let scene:Awaited<ReturnType<typeof prepareWorld>> | undefined;
  if("heat" in job){
    const frames=heatFrames(ctx,mapWidth,job,signal,async(target,image)=>{
      scene??=await prepareWorld(job,job.camera.world,mapWidth,height,signal);
      await scene.draw(target,0,image);
    });
    return {async draw(_progress:number,i:number,total:number){
        const frame=await frames.drawFrame(i,total);
        panel.heat(job,frame,i/(total-1));
      },
      dispose(){frames.dispose();scene?.dispose()}};
  }
  const {records,axis,style}=job;
  const follow=job.full?undefined:job.follow;
  return {async draw(progress:number){
    const time=axis.time(progress*axis.length);
    const cursors=records.map(r=>atTime(r.trajectory,time,style.speed,style.smooth));
    const target=typeof follow==="number"?cursors[follow]:null;
    const world=target && !target.gap ? target.world : scene?.world ?? job.camera.world;
    if(scene?.world!==world){
      scene?.dispose();
      scene=undefined;
      scene=await prepareWorld(job,world,mapWidth,height,signal);
    }
    await scene.draw(ctx,time);
    panel.replay(job,world,time,cursors,progress);
  },dispose(){scene?.dispose()}};
}
