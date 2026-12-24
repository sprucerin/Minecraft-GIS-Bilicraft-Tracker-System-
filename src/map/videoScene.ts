import Map from "ol/Map.js";
import View from "ol/View.js";
import {unByKey} from "ol/Observable.js";
import type BaseLayer from "ol/layer/Base.js";
import {fromExtent,minecraft,toMap} from "./coordinates";
import {liveBasemap} from "./live";
import {surface} from "./raster";
import {groupLayers} from "./playback";
import {followCamera,sceneTracks,type ReplayJob} from "./replayScene";
import {setTracks,paintTracks,setStations} from "./railLayers";
import {gridFeatures,markerFeatures,replace,vectorLayers,visibility} from "./vectors";
import {readSources,readVector} from "../utils/capture";
import {atTime} from "../utils/replay";
import {speedAt} from "../utils/track";
import {instant} from "../utils/timeZone";

type Ctx = CanvasRenderingContext2D;
type Cursors = ReturnType<typeof atTime>[];

function stage(width:number,height:number,layers:BaseLayer[],ratio=1) {
  const target=surface(width,height).canvas;
  const view=new View({projection:minecraft,enableRotation:false,minResolution:.0001,maxResolution:1e6});
  const map=new Map({target,view,layers,controls:[],interactions:[],pixelRatio:ratio,maxTilesLoading:8});
  map.setSize([width/ratio,height/ratio]);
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

async function prepareWorld(job:ReplayJob,world:string,width:number,height:number,signal:AbortSignal) {
  const {layers,style,records,camera}=job;
  const same=world===camera.world;
  const saved=same?job.vectors:{};
  const focus=same?job.focus:undefined, system=same?job.system:"";
  const [sources,rail,markers]=await Promise.all([
    job.base?readSources(world,signal,false):[],
    layers.rail && job.railway ? saved.rail ?? readVector(world,"rail",signal).then(v=>v.rail) : undefined,
    layers.markers && job.markers ? saved.markers ?? readVector(world,"markers",signal).then(v=>v.markers) : undefined
  ]);
  signal.throwIfAborted();
  const tracks=sceneTracks(records,world,style);
  const paths=groupLayers(tracks,world,false);
  const vectors=vectorLayers();
  visibility(vectors,layers);
  if(rail){setTracks(vectors,rail);paintTracks(vectors,rail,focus,system,layers.railWidth/100)}
  if(markers)replace(vectors.markers,markerFeatures(markers,layers));
  const overlays=[...Object.values(vectors),...paths.layers];
  // Fetch tiles at output pixel resolution. Keep labels and routes readable
  // at all output sizes by rendering vectors in logical pixels.
  const ratio=height/900;
  const overlay=stage(width,height,overlays,ratio);
  const base=sources.length?liveBasemap(sources,()=>{},true):undefined;
  const background=base?stage(width,height,[base.layer]):undefined;
  const fit=Math.max(camera.width/width,camera.height/height);
  let center=toMap(camera.view.x,camera.view.z), zoom=camera.resolution;
  let previous=0;
  return {world,async draw(ctx:Ctx,time:number){
    const cursors=tracks.map(t=>atTime(t.rows,time,style.speed,style.smooth));
    const follow=followCamera(cursors,job.follow,[camera.width,camera.height],zoom);
    const moved=!previous || (follow && (follow.resolution!==zoom ||
      follow.center[0]!==center[0] || follow.center[1]!==center[1]));
    if(moved){
      if(follow){center=follow.center;zoom=follow.resolution}
      const resolution=zoom*fit;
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
      ctx.drawImage(background.target,0,0);
      ctx.restore();
    }
    paths.update(cursors,time,layers.rail && layers.overlap ? rail??null : undefined);
    overlay.map.renderSync();
    ctx.drawImage(overlay.target,0,0);
  },dispose(){
    background?.dispose();
    base?.dispose();
    overlay.dispose();
    for(const layer of overlays){layer.getSource()?.dispose();layer.dispose()}
  }};
}

function captions(ctx:Ctx,job:ReplayJob,world:string,time:number,cursors:Cursors,progress:number){
  ctx.save();
  const unit=ctx.canvas.height/900;
  ctx.scale(unit,unit);
  const width=ctx.canvas.width/unit;
  function panel(x:number,y:number,w:number,h:number){
    ctx.fillStyle="rgba(9,18,30,.89)";
    ctx.strokeStyle="#52657d";
    ctx.lineWidth=1;
    ctx.beginPath();
    ctx.roundRect(x,y,w,h,11);
    ctx.fill();ctx.stroke();
  }
  ctx.textBaseline="middle";
  const font=' "Segoe UI","Microsoft YaHei UI",sans-serif';
  ctx.font="600 20px"+font;
  const clock=instant(time);
  const speed=Number(job.rate.toPrecision(6))+"×";
  const timeWidth=ctx.measureText(clock).width;
  panel(28,28,Math.ceil(timeWidth+ctx.measureText(speed).width+67),52);
  ctx.fillStyle="#f1f6fc";
  ctx.fillText(clock,46,54);
  ctx.fillStyle="#ffba5c";
  ctx.fillText(speed,73+timeWidth,54);
  const label="Minecraft GIS   /   "+world;
  const w=Math.ceil(ctx.measureText(label).width+36);
  panel(width-w-28,28,w,52);
  ctx.fillStyle="#e5edf6";
  ctx.fillText(label,width-w-10,54);
  const y=858-34*cursors.length;
  panel(28,y-12,650,34*cursors.length+18);
  cursors.forEach((f,i)=>{
    const p=job.style.roster[i], row=y+15+34*i;
    ctx.fillStyle=cursors.length>1?p.tint:job.style.mode==="solid"?job.style.solid:f?.idle?"#fabb66":"#7ef4d4";
    ctx.font="600 20px"+font;
    ctx.fillText(p.name,46,row,195);
    ctx.fillStyle="#e5edf6";
    ctx.font="19px"+font;
    if(!f || f.gap){
      ctx.fillText(f?.teleport?"传送中":!f || !job.axis.online(time)?"离线":"无定位",260,row);
      return;
    }
    ctx.fillText(f.idle?"挂机":f.world,260,row,136);
    const speed=speedAt(job.records[i].trajectory,f,job.style.speed);
    ctx.fillText(speed.toFixed(1)+" 米/秒",414,row,117);
    ctx.fillText("海拔 "+Math.round(f.y)+" 米",546,row,117);
  });
  ctx.fillStyle="#314056";
  ctx.fillRect(0,894,width,6);
  ctx.fillStyle="#ffba5c";
  ctx.fillRect(0,894,width*progress,6);
  ctx.restore();
}

export function videoScene(ctx:Ctx,job:ReplayJob,signal:AbortSignal) {
  let scene:Awaited<ReturnType<typeof prepareWorld>> | undefined;
  const {records,axis,style,follow}=job;
  return {async draw(progress:number){
    const time=axis.time(progress*axis.length);
    const cursors=records.map(r=>atTime(r.trajectory,time,style.speed,style.smooth));
    const target=typeof follow==="number"?cursors[follow]:null;
    const world=target && !target.gap ? target.world : scene?.world ?? job.camera.world;
    if(scene?.world!==world){
      scene?.dispose();
      scene=undefined;
      scene=await prepareWorld(job,world,ctx.canvas.width,ctx.canvas.height,signal);
    }
    await scene.draw(ctx,time);
    captions(ctx,job,world,time,cursors,progress);
  },dispose(){scene?.dispose()}};
}
