import {useEffect,useMemo,useRef,useState} from "react";
import {usePageVisible} from "../usePageVisible";
import {api} from "../utils/api";
import type {ViewState} from "./common";

type Ranking={scope:string;cursor:string;revision:number;distances:Map<string,number>};
type Update={cursor:string;revision:number;partial:boolean;distances:[string,number][]};

export function useReplayRanking(app:ViewState,active:boolean){
  const visible=usePageVisible();
  const {query,loading}=app.travel;
  const scope=JSON.stringify([app.status.generation,app.status.snapshotId,query,
    "viewRevision" in app?app.viewRevision:app.status.settingsRevision]);
  const [ranking,set]=useState<Ranking>();
  const saved=useRef<Ranking|undefined>(undefined);
  const latest=useRef(app.status.playersRevision);
  useEffect(()=>{latest.current=app.status.playersRevision},[app.status.playersRevision]);
  useEffect(()=>{
    if(!active || !visible || loading)return;
    const controller=new AbortController(),{signal}=controller;
    let previous=saved.current?.scope===scope?saved.current:undefined;
    let first=true;
    let timer:number;
    async function read(){
      try{
        if(!first && previous && previous.revision===latest.current)return;
        const params=new URLSearchParams(query);
        if(previous){
          params.set("cursor",previous.cursor);
          params.set("since",String(previous.revision));
        }
        const {distances,revision,partial,cursor}=await api<Update>("statistics/replay?"+params,{signal});
        if(signal.aborted)return;
        const next=new Map(partial?previous?.distances:undefined);
        for(const [name,distance] of distances)next.set(name,distance);
        first=false;
        saved.current=previous={scope,revision,cursor,distances:next};
        set(previous);
      }catch{ /* Keep the last good distances. Live roster is always available. */ }
      finally{if(!signal.aborted)timer=window.setTimeout(read,30000)}
    }
    timer=window.setTimeout(read,150);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[active,visible,loading,scope,query,app.manual]);
  return useMemo(()=>ranking?.scope===scope?app.players.map(p=>({
    ...p,totalDistanceTraveled:ranking.distances.get(p.name)??p.totalDistanceTraveled
  })):app.players,[ranking,scope,app.players]);
}
