import {Worker} from "node:worker_threads";
import {join,resolve} from "node:path";
import type {Request} from "express";
import type {TravelRule} from "../src/travel.ts";
import type {MonitorSettings} from "../src/types.ts";

export type StatisticsJob={
  kind:string; q:Request["query"]; role:"visitor"|"admin"; rule?:TravelRule;
  snapshotId:string; cfg:MonitorSettings; generation:number; settingsRevision:number; sourceStale:boolean;
  profile:string; revision:number; changed?:string[];
};
type Task={job:StatisticsJob; clients:number; result:Promise<Buffer>; resolve:(data:Buffer)=>void; reject:(err:Error)=>void};
const unavailable=(message:string)=>Object.assign(Error(message),{status:503});

// One WAL reader per service. Identical requests share work. Bound both the
// backlog and lifetime of a read transaction, including during shutdown.
export function statisticsQueue(file:string){
  const pending=new Map<string,Task>();
  let worker:Worker|undefined,closed=false,running=false,timer:NodeJS.Timeout|undefined;
  function reset(error:Error){
    clearTimeout(timer);
    const old=worker;
    worker=undefined;
    void old?.terminate();
    for(const task of pending.values())task.reject(error);
    pending.clear();
    running=false;
  }
  function dispatch(){
    if(running || !pending.size)return;
    const [key,task]=pending.entries().next().value!;
    running=true;
    try{
      if(!worker){
        const path=typeof __filename==="string" && __filename.endsWith(".cjs")
          ?join(__dirname,"statistics-worker.cjs"):resolve("server/statisticsWorker.ts");
        const thread=new Worker(path,{workerData:file});
        worker=thread;
        const fail=()=>{
          if(worker===thread)reset(unavailable("统计线程意外退出，请重试"));
        };
        thread.once("exit",fail);
        thread.once("error",fail);
        thread.on("message",({body,error}:{body?:Uint8Array;error?:string})=>{
          if(worker!==thread)return;
          clearTimeout(timer);
          const [current,active]=pending.entries().next().value!;
          pending.delete(current);
          running=false;
          if(body)active.resolve(Buffer.from(body.buffer,body.byteOffset,body.byteLength));
          else active.reject(Error(error??"统计失败"));
          if(pending.size)dispatch();
          else thread.unref();
        });
      }
      worker.ref();
      timer=setTimeout(()=>reset(unavailable("统计超时，请缩短查询时段")),90_000);
      worker.postMessage(task.job);
    }catch{
      pending.delete(key);
      const error=unavailable("无法启动统计任务");
      task.reject(error);
      reset(error);
    }
  }
  function subscribe(key:string,task:Task,signal?:AbortSignal){
    task.clients++;
    function cancel(){
      if(--task.clients || pending.get(key)!==task)return;
      // Let the single active reader finish for cache reuse. Drop orphaned
      // queued reads before they can open a snapshot or delay live clients.
      if(running && pending.keys().next().value===key)return;
      pending.delete(key);
      task.reject(Error("统计请求已取消"));
    }
    signal?.addEventListener("abort",cancel,{once:true});
    return task.result.finally(()=>signal?.removeEventListener("abort",cancel));
  }
  function run(key:string,job:StatisticsJob,signal?:AbortSignal){
    if(signal?.aborted)return Promise.reject(signal.reason);
    if(closed)return Promise.reject(unavailable("服务正在关闭"));
    const existing=pending.get(key);
    if(existing)return subscribe(key,existing,signal);
    if(pending.size>=8)return Promise.reject(Object.assign(Error("统计请求过多，请稍后重试"),{status:429}));
    let resolve!:(data:Buffer)=>void,reject!:(err:Error)=>void;
    const result=new Promise<Buffer>((ok,fail)=>{resolve=ok;reject=fail});
    const task={job,result,resolve,reject,clients:0};
    pending.set(key,task);
    const response=subscribe(key,task,signal);
    dispatch();
    return response;
  }
  return {run,close(){closed=true;reset(unavailable("服务正在关闭"))}};
}
