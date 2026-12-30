import {useEffect,useRef,useState} from "react";
import type {ViewState} from "./common";
import {api,errorText,query,type Range} from "../utils/api";
import {timeWindow} from "../shared";
import type {RecordSet} from "../utils/replay";
import {mergeReplay,type ReplayData,type ReplayUpdate} from "../utils/replaySync";
import {maintainReplays,savedReplay} from "../utils/replayCache";
import {usePageVisible} from "../usePageVisible";

const empty:RecordSet[]=[];
type Memo={data:ReplayData;stamp:string;saved:number;from:number;to:number};

// A single query window for the entire group. Reading both worlds avoids
// manufacturing offline intervals at dimension boundaries.
export function useReplay(app:ViewState, active:boolean, names:string[], range:Range){
  const visible=usePageVisible();
  const cache=useRef(new Map<string,Memo>());
  const [records,set]=useState<RecordSet[]>([]);
  const [shown,showPeriod]=useState<{from:number;to:number}>();
  const [loading,busy]=useState(false),[error,fail]=useState("");
  const [minute,tick]=useState(0);
  const filter=query(range,"all");
  const rolling=range.kind!=="custom" && range.kind!=="all";
  const historic=range.kind==="custom" && Number(new URLSearchParams(filter).get("customEndTime"))<Date.now();
  const stamps=names.map(n=>{
    // Keep an already closed interval stable while new live samples arrive.
    // A changed scope, explicit refresh or reopening still revalidates it.
    if(historic)return "history:"+app.manual;
    const p=app.players.find(p=>p.name===n);
    const railRefresh=app.status.feed?.state==="lost" || app.status.feed?.state==="delayed";
    return JSON.stringify([p?.lastSeen,p?.isOnline,p?.pointsCount,p?.sessionCount,app.manual,railRefresh?app.status.revision:0]);
  });
  const revision=JSON.stringify(stamps);
  const snapshot=app.status.snapshotId;
  const identity=JSON.stringify([names,filter,snapshot,app.status.generation]);
  const {replayQuery,rule}=app.travel;
  const scope=JSON.stringify([snapshot,app.status.generation,filter,replayQuery,
    "viewRevision" in app?app.viewRevision:app.status.settingsRevision]);
  const key=JSON.stringify([identity,scope]);
  const last=useRef("");
  const [reset,loaded]=useState("");
  const valid=!!filter && names.length>0;
  useEffect(()=>{
    if(!active || !visible || !rolling)return;
    const id=setInterval(()=>tick(v=>v+1),30000);
    return ()=>clearInterval(id);
  },[active,visible,rolling]);
  // A new scope cancels the group. Live revisions within that scope only
  // replace the queued refresh, so a slow first response can still finish.
  const wake=useRef<((state:{stamps:string[];players:ViewState["players"];historic:boolean})=>void) | undefined>(undefined);
  useEffect(()=>{
    if(!active || !visible)return;
    const fresh=last.current!==key;
    if(fresh){busy(valid);fail("")}
    if(!valid){cache.current.clear();return}
    const ctrl=new AbortController();
    let latest={stamps,players:app.players,historic};
    let running=false,queued=false;
    let id:ReturnType<typeof setTimeout>;
    const schedule=()=>{
      if(running){queued=true;return}
      clearTimeout(id);
      id=setTimeout(read,100);
    };
    async function read(){
      running=true;
      const {stamps,players,historic}=latest;
      try{
        const q=new URLSearchParams(filter+"&"+replayQuery);
        q.set("sync","1");
        if (!__VISITOR__) q.set("threshold",String(rule.threshold));
        const bounds=rolling?timeWindow(range.kind):undefined;
        if(bounds){
          const [a,b]=bounds;
          q.set("timeRange","custom");q.set("customStartTime",String(a));q.set("customEndTime",String(b));
        }
        const next=new Map<string,Memo>();
        const data=await Promise.all(names.map(async (name,i)=>{
          const id=JSON.stringify([scope,name]);
          const memo=cache.current.get(id);
          const stamp=stamps[i];
          // Keep the entire group on one window. Unchanged players need no
          // request until that window actually clips a session or a point.
          const lastSeen=players.find(p=>p.name===name)?.lastSeen??0;
          if(!historic && memo?.stamp===stamp && (!bounds || (memo.from<=bounds[0] && lastSeen<=memo.to &&
              lastSeen<=bounds[1] && bounds[0]<=Math.min(memo.data.sessions.at(-1)?.startTime??Infinity,
              memo.data.trajectory[0]?.timestamp??Infinity)))){
            next.set(id,memo);
            return memo.data;
          }
          const old=memo?.data??(__VISITOR__?await savedReplay(id):undefined);
          ctrl.signal.throwIfAborted();
          const params=new URLSearchParams(q);
          if(old)params.set("cursor",old.cursor);
          const update=await api<ReplayUpdate>("players/"+encodeURIComponent(name)+"?"+params,{signal:ctrl.signal});
          ctrl.signal.throwIfAborted();
          const data=mergeReplay(name,update,old);
          let saved=memo?.saved??0;
          if(__VISITOR__ && data!==old && Date.now()-saved>=60000){
            saved=Date.now();
            void maintainReplays(snapshot,id,data);
          }
          next.set(id,{data,stamp,saved,from:update.from,to:update.to});
          return data;
        }));
        if(ctrl.signal.aborted)return;
        cache.current=next;
        if(bounds)showPeriod({from:bounds[0],to:bounds[1]});
        set(old=>old.length===data.length && old.every((record,i)=>record===data[i])?old:data);
        last.current=key;loaded(identity);fail("");
      }catch(e){if(!ctrl.signal.aborted)fail(errorText(e))}
      finally{
        running=false;
        if(!ctrl.signal.aborted){
          busy(false);
          if(queued){queued=false;schedule()}
        }
      }
    }
    wake.current=state=>{latest=state;schedule()};
    schedule();
    return ()=>{wake.current=undefined;clearTimeout(id);ctrl.abort()};
  },[active,visible,key]);
  useEffect(()=>{
    wake.current?.({stamps,players:app.players,historic});
  },[revision,minute]);
  // Keep the current group during a timed run or encode. A different roster,
  // time window or database must never inherit the previous group's lanes.
  const ready=reset===identity && (!active || last.current===key);
  return {records:ready?records:empty,shown:ready && rolling?shown:undefined,ready,loading,error:!filter?"请确认起止时间":error,reset};
}
