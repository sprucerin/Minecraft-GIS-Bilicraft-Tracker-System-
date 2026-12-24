import {useEffect,useRef,useState} from "react";
import type {ViewState} from "./common";
import {api,errorText,query,type Range} from "../utils/api";
import {timeWindow} from "../shared";
import type {RecordSet} from "../utils/replay";

const empty:RecordSet[]=[];

// A single query window for the entire group. Reading both worlds avoids
// manufacturing offline intervals at dimension boundaries.
export function useReplay(app:ViewState, active:boolean, names:string[], range:Range){
  const [records,set]=useState<RecordSet[]>([]);
  const [loading,busy]=useState(false),[error,fail]=useState("");
  const [minute,tick]=useState(0);
  const filter=query(range,"all");
  const rolling=range.kind!=="custom" && range.kind!=="all";
  const historic=range.kind==="custom" && Number(new URLSearchParams(filter).get("customEndTime"))<Date.now();
  const revision=historic?"":names.map(n=>app.players.find(p=>p.name===n)?.lastSeen).join("/");
  const identity=JSON.stringify([names,filter,app.status.generation]);
  const {replayQuery,rule,loading:waiting}=app.travel;
  const key=JSON.stringify([identity,replayQuery,"viewRevision" in app ? app.viewRevision : rule.zones]);
  const last=useRef("");
  const [reset,loaded]=useState("");
  const valid=!!filter && names.length>0;
  useEffect(()=>{
    if(!active || !rolling)return;
    const id=setInterval(()=>tick(v=>v+1),30000);
    return ()=>clearInterval(id);
  },[active,rolling]);
  useEffect(()=>{
    if(!active || waiting)return;
    const fresh=last.current!==key;
    if(fresh){busy(valid);fail("")}
    if(!valid)return;
    const ctrl=new AbortController();
    const id=setTimeout(async()=>{
      try{
        const q=new URLSearchParams(filter);
        if (!__VISITOR__) q.set("threshold",String(rule.threshold));
        if(rolling){
          const [a,b]=timeWindow(range.kind);
          q.set("timeRange","custom");q.set("customStartTime",String(a));q.set("customEndTime",String(b));
        }
        const data=await Promise.all(names.map(async name=>{
          const {trajectory,sessions}=await api<RecordSet>("players/"+encodeURIComponent(name)+"?"+q+"&"+replayQuery,{signal:ctrl.signal});
          return {name,trajectory,sessions};
        }));
        if(ctrl.signal.aborted)return;
        set(data);last.current=key;loaded(identity);fail("");
      }catch(e){if(!ctrl.signal.aborted)fail(errorText(e))}
      finally{if(!ctrl.signal.aborted)busy(false)}
    },100);
    return ()=>{clearTimeout(id);ctrl.abort()};
  },[active,key,revision,app.manual,minute,waiting]);
  // Never label the previous group's lanes with a newly selected roster.
  const ready=reset===identity && last.current===key && !waiting;
  return {records:ready?records:empty,ready,loading:waiting || loading,error:!filter?"请确认起止时间":error,reset};
}
