import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from "react";
import {encode,errorText,query,type Range} from "../utils/api";
import {savedFrame,saveFrame,keepView,type HeatCapture} from "../utils/frames";
import type {Camera} from "../map/coordinates";
import type {HeatStyle} from "../utils/renderHeat";
import {liveRenderer} from "../utils/liveHeat";
import type {ViewStatus} from "../visitor";
import {useHeatFeed} from "./useHeatFeed";

type Ready={data:HeatCapture;picture:ImageBitmap|null;preview:boolean;camera?:Camera};
type Inputs={
  world:string;status:ViewStatus;active:boolean;range:Range;style:HeatStyle;
  readCamera:RefObject<(()=>Camera)|null>;notify:(msg:string)=>void;
};

// The live layer uses an ImageBitmap directly. Encode only a settled image
// for recovery, after the user has stopped navigating.
async function archive(frame:Ready){
  const image=frame.picture;
  if(!image)return null;
  if(typeof OffscreenCanvas!=="undefined"){
    const surface=new OffscreenCanvas(image.width,image.height);
    surface.getContext("2d")!.drawImage(image,0,0);
    return surface.convertToBlob();
  }
  const canvas=document.createElement("canvas");
  canvas.width=image.width;canvas.height=image.height;
  canvas.getContext("2d")!.drawImage(image,0,0);
  return encode(canvas);
}

export function useFrame({world,status,active,notify,readCamera,range,style}:Inputs){
  const tag=status.snapshotId,key="heat:"+world,filter=query(range,world);
  const [current,show]=useState<Ready>();
  const [frozen,freeze]=useState(false);
  const [once,request]=useState<Camera>();
  const [serial,refresh]=useState(0);
  const [failure,fail]=useState("");
  const [settledStyle,setStyle]=useState(style);
  useEffect(()=>{
    if(settledStyle===style)return;
    const timer=window.setTimeout(()=>setStyle(style),120);
    return ()=>clearTimeout(timer);
  },[settledStyle,style]);
  const paintStyle=once?style:settledStyle;
  const previousCurve=useRef(paintStyle.curve);
  const enabled=active && !!filter && (!frozen || !!once);
  const {source,error}=useHeatFeed(filter,status,enabled,serial);
  const renderer=useRef<ReturnType<typeof liveRenderer>|undefined>(undefined);
  const incoming=useRef<Ready|undefined>(undefined);
  const revision=useRef(0);

  function publish(frame?:Ready){
    revision.current++;
    incoming.current?.picture?.close();
    incoming.current=frame;
    show(frame);
  }
  useLayoutEffect(()=>{if(incoming.current===current)incoming.current=undefined},[current]);
  useEffect(()=>()=>current?.picture?.close(),[current]);
  useEffect(()=>()=>incoming.current?.picture?.close(),[]);

  useLayoutEffect(()=>{
    publish();freeze(false);request(undefined);fail("");
    const id=revision.current;
    let live=true;
    void savedFrame(key,tag).then(async data=>{
      if(!live || id!==revision.current || data?.world!==world || data.kind!=="heat")return;
      const picture=data.picture?await createImageBitmap(data.picture):null;
      if(!live || id!==revision.current){picture?.close();return}
      publish({data,picture,preview:false});
    }).catch(()=>{if(live)notify("无法恢复热力快照，将重新加载")});
    return ()=>{live=false};
  },[key,tag,world,notify]);

  useEffect(()=>{
    if(!current?.camera || current.preview || current.data.world!==world)return;
    const frame=current;
    let stale=false;
    const timer=window.setTimeout(async()=>{
      try{
        const picture=await archive(frame);
        if(stale)return;
        keepView(tag,frame.camera!);
        await saveFrame(key,tag,{...frame.data,picture});
      }catch{if(!stale)notify("无法持久保存热力快照，当前画面仍可用")}
    },450);
    return ()=>{stale=true;clearTimeout(timer)};
  },[current,world,key,tag,notify]);

  useLayoutEffect(()=>{
    if(!enabled || !source)return;
    const curveChanged=previousCurve.current!==paintStyle.curve;
    previousCurve.current=paintStyle.curve;
    const {points,names,xy}=source.data;
    const engine=renderer.current=liveRenderer(xy,paintStyle,(image,camera)=>{
      const {picture,bounds,preview,count,histogram}=image;
      publish({picture,camera,preview,data:{world,bounds,range,style:paintStyle,points,names,count,histogram,
        kind:"heat",at:source.at,picture:null}});
      fail("");
      if(!preview && once)request(undefined);
    },e=>{
      fail(errorText(e));
      request(undefined);
    });
    const c=once??readCamera.current?.();
    if(c?.world===world){
      // Recolor the settled grid directly. A lower-resolution preview would
      // briefly change the histogram underneath the point being edited.
      if(once || curveChanged)engine.finish(c);
      else engine.move(c);
    }
    return ()=>{engine.stop();renderer.current=undefined};
  },[source,enabled,once,paintStyle,range,world,readCamera]);

  useEffect(()=>{if(error && once)request(undefined)},[error,once]);
  useEffect(()=>{if(!active)request(undefined)},[active]);
  const data=current?.data;
  const pending=!!data && (query(data.range,world)!==filter || JSON.stringify(data.style)!==JSON.stringify(style));
  const move=(c:Camera)=>{if(!frozen)renderer.current?.move(c)};
  function run(){
    const c=readCamera.current?.();
    if(!active || !filter || c?.world!==world)return;
    fail("");
    if(frozen)request(c);
    refresh(i=>i+1);
  }
  const issue=error||failure;
  const control={
    run,frozen,pending,disabled:!active || !filter,
    toggle:()=>{freeze(v=>!v);request(undefined)},
    motion:move,settle:()=>{const c=readCamera.current?.();if(c)move(c)},
    data,preview:current?.preview,busy:enabled && !issue && (!source || !!once),
    error:issue
  };
  return {current,control,move};
}
