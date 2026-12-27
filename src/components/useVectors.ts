import {useEffect,useState} from "react";
import {usePageVisible} from "../usePageVisible";
import {cached,storeCache} from "../map/cache";
import type {Layers,Vectors} from "../map/vectors";
import {readVector} from "../utils/capture";
import type {ViewState} from "./common";

type Kind=keyof Vectors;
type Entry={tag:string; at:number; data:Vectors};
const memory=new Map<string,Entry>();
const ttl=300000;

function useFeed(app:ViewState,world:string,kind:Kind,active:boolean,visible:boolean) {
  const tag=app.status.mapId;
  const foreground=usePageVisible();
  const site=kind==="rail"?app.map.railway:app.map.markers;
  const key=world+"/"+kind;
  const [entry,show]=useState<Entry & {key:string}>();
  const [loading,pending]=useState(false);
  useEffect(()=>{
    pending(false);
    if(!active || !site || !foreground)return;
    const token=new AbortController(), {signal}=token;
    let timer:number;
    const name=kind==="rail"?"铁路":"地标";
    const savedKey=[world,kind];
    async function update(){
      let old=memory.get(key);
      if(!old)old=await cached<Entry>("vectors",savedKey).catch(()=>undefined);
      if(signal.aborted)return;
      if(old?.tag===tag && old.at && (kind!=="rail" || old.data.rail?.logos)) {
        memory.set(key,old);
        show({...old,key});
      } else old=undefined;
      if(!visible)return;
      const wait=(old?.at??0)+ttl-Date.now();
      if(wait>0){timer=window.setTimeout(update,wait);return;}
      if(!old)pending(true);
      let delay=60000;
      try {
        const data=await readVector(world,kind,signal);
        signal.throwIfAborted();
        const value={data,tag,at:Date.now()};
        delay=ttl;
        memory.set(key,value);
        show({...value,key});
        await storeCache("vectors",[[savedKey,value]]).catch(()=>{});
      }catch{
        if(!signal.aborted)app.notify(name+"未更新，稍后自动重试");
      }finally{
        if(!signal.aborted){
          pending(false);
          timer=window.setTimeout(update,delay);
        }
      }
    }
    void update();
    return ()=>{token.abort();clearTimeout(timer)};
  },[tag,world,kind,key,active,visible,site,foreground]);
  return {data:entry?.tag===tag && entry.key===key ? entry.data:undefined, loading};
}

export function useVectors(app:ViewState,world:string,active:boolean,layers:Layers) {
  const rail=useFeed(app,world,"rail",active,layers.rail);
  const markers=useFeed(app,world,"markers",active,layers.markers);
  return {data:{rail:rail.data?.rail,markers:markers.data?.markers},
    loading:rail.loading?"正在读取铁路…":markers.loading?"正在读取地标…":""};
}
