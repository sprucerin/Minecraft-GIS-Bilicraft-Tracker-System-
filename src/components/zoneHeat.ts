import {useEffect,useMemo,useState} from "react";
import type {JumpEndpoints} from "../travel";
import type {Bounds,Camera} from "../map/coordinates";
import {api,errorText} from "../utils/api";
import {renderPacked} from "../utils/renderHeat";
import {endpointPositions,type EndpointMode} from "../utils/jumpEndpoints";
import type {PageProps} from "./common";

type Result={key:string;request:number;groups:JumpEndpoints[]};
type HeatImage={positions:Float32Array;picture:ImageBitmap;bounds:Bounds};

// The source array stays local. Only a disposable copy goes to the heat worker.
// Keep the previous georeferenced image visible while the camera is moving.
function useEndpointImage(camera:Camera|undefined,positions:Float32Array|undefined,notify:PageProps["app"]["notify"]){
  const [image,show]=useState<HeatImage>();
  useEffect(()=>{
    if(!camera || !positions?.length){show(undefined);return}
    const {resolution,bounds}=camera;
    const controller=new AbortController();
    const {signal}=controller;
    // Overscan for short pans. Keep isolated endpoints visible in the overview
    // and narrow the spread as the user zooms in to draw a precise rectangle.
    const extra=resolution*96;
    const area={minX:bounds.minX-extra,maxX:bounds.maxX+extra,minZ:bounds.minZ-extra,maxZ:bounds.maxZ+extra};
    async function render(xy:Float32Array){
      const baked=await renderPacked(xy.slice(),area,{
        colorPalette:"thermal",radius:Math.max(3,12*resolution),intensity:70,
        blocksPerPixel:resolution,maxDimension:3072
      },signal);
      if(!baked)return;
      const picture=baked.canvas instanceof ImageBitmap?baked.canvas:await createImageBitmap(baked.canvas);
      if(signal.aborted)picture.close();
      else show({positions:xy,picture,bounds:area});
    }
    void render(positions).catch(e=>{if(!signal.aborted)notify(errorText(e))});
    return ()=>controller.abort();
  },[camera,positions,notify]);
  useEffect(()=>()=>image?.picture.close(),[image]);
  return camera && image?.positions===positions?image:undefined;
}

export function useZoneHeat({app,active}:PageProps,world:string){
  const [enabled,toggle]=useState(true);
  const [mode,chooseMode]=useState<EndpointMode>("both");
  const [player,choosePlayer]=useState("");
  const [camera,moved]=useState<Camera>();
  const [request,reload]=useState(0);
  const [result,receive]=useState<Result>();
  const [error,fail]=useState("");
  const {travel,status,settings}=app;
  // Polling replaces settings objects, so compare values. A normal collection
  // tick must never start another all-history analysis.
  const key=JSON.stringify([status.snapshotId,travel.query,settings.blacklist,travel.rule.zones]);
  const data=result?.key===key?result:undefined;
  const ready=data?.request===request;
  const visible=enabled && active;
  useEffect(()=>{
    fail("");
    if(!visible || travel.loading || ready)return;
    const controller=new AbortController();
    const {signal}=controller;
    api<JumpEndpoints[]>("heatmap/teleports?"+travel.query,{signal}).then(groups=>{
      if(!signal.aborted)receive({key,request,groups});
    }).catch(e=>{if(!signal.aborted)fail(errorText(e))});
    return ()=>controller.abort();
  },[visible,travel.loading,travel.query,key,request,ready]);
  const groups=useMemo(()=>data?.groups.filter(g=>g.world===world)
    .sort((a,b)=>b.points.length-a.points.length || a.name.localeCompare(b.name))??[],[data,world]);
  const selected=groups.find(g=>g.name===player);
  const count=selected?selected.points.length/4:groups.reduce((n,g)=>n+g.points.length/4,0);
  const positions=useMemo(()=>visible && count?endpointPositions(selected?[selected]:groups,mode):undefined,
    [visible,selected,groups,mode,count]);
  const image=useEndpointImage(camera?.world===world?camera:undefined,positions,app.notify);
  return {enabled,toggle,mode,chooseMode,player:selected?.name??"",choosePlayer,groups,count,image,moved,
    busy:travel.loading || (!ready && !error),error,refresh:()=>reload(n=>n+1)};
}
