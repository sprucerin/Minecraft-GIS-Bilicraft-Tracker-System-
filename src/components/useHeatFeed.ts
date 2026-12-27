import {useEffect,useRef,useState} from "react";
import {usePageVisible} from "../usePageVisible";
import type {ViewStatus} from "../visitor";
import type {FeedRequest,FeedResult,HeatPoints} from "../utils/heatTable";
import {hoverFor} from "../utils/frames";
import {timings} from "../utils/performance";

type Materialized={key:string;data:HeatPoints;at:number};
export function useHeatFeed(query:string,status:ViewStatus,enabled:boolean,serial:number){
  const {snapshotId,generation,heatRevision:revision}=status;
  const visible=usePageVisible();
  const key=JSON.stringify([snapshotId,query,serial]);
  const feed=useRef<Worker|null>(null);
  const [last,store]=useState<Materialized>();
  const [problem,fail]=useState<{key:string;error:string}>();
  useEffect(()=>{
    fail(undefined);
    store(undefined);
    return ()=>{feed.current?.terminate();feed.current=null};
  },[key]);

  useEffect(()=>{
    if(!visible || !enabled || !query)return;
    const init=()=>{
      const worker=feed.current??=new Worker(new URL("../utils/heatData.worker.ts",import.meta.url),{type:"module"});
      worker.onmessage=({data:r}:{data:FeedResult})=>{
        if(worker!==feed.current)return;
        if(r.error){fail({key,error:r.error});return}
        if(r.elapsed!=null){timings.heatQuery=r.elapsed;fail(undefined)}
        if(r.data){
          // Reuse the spatial index built off the main thread.
          hoverFor(r.data,r.data.buckets);
          store({key,data:r.data,at:r.at});
        }
      };
      worker.onerror=()=>{
        if(worker!==feed.current)return;
        worker.terminate();feed.current=null;
        fail({key,error:"热力数据工作线程发生错误"});
      };
      worker.postMessage({query,snapshotId,generation,revision} satisfies FeedRequest);
    };
    const timer=window.setTimeout(init,feed.current?0:160);
    // Expire old points even with collection paused. A matching revision is
    // handled entirely in the worker and does not issue another HTTP request.
    const rolling=!(query.includes("timeRange=all") || query.includes("timeRange=custom"));
    const tick=rolling?window.setInterval(init,5000):undefined;
    return ()=>{clearTimeout(timer);clearInterval(tick)};
  },[visible,enabled,key,query,snapshotId,generation,revision]);
  return {source:last?.key===key?last:undefined,error:problem?.key===key?problem.error:""};
}
