import {statSync} from "node:fs";
import type {Store} from "./store.ts";
import type {Poller} from "./poll.ts";
import {traffic,responseCache} from "./traffic.ts";
import type {Response} from "express";

export function monitor(store:Store,poller:Poller,file:string){
  const http=traffic(),cache=responseCache();
  function cachedJSON(res:Response,key:string,name:string,compute:()=>unknown){
    const {body,hit}=cache(key,()=>read(name,compute));
    http.cache(res,hit);
    res.type("application/json").send(body);
  }
  let last:{name:string;ms:number}|undefined;
  const recent:number[]=[];
  let cached:{at:number;generation:number;added:number}|undefined;
  function record(name:string,start:number) {
    const ms=performance.now()-start;
    last={name,ms};
    recent.push(ms);
    if(recent.length>100)recent.shift();
  }
  function read<T>(name:string,run:()=>T) {
    const start=performance.now();
    const result=run();
    record(name,start);
    return result;
  }
  async function readAsync<T>(name:string,run:()=>Promise<T>) {
    const start=performance.now();
    const result=await run();
    record(name,start);
    return result;
  }
  function report(){
    const now=Date.now();
    // The existing player_time index answers range counts without loading points.
    if(!cached || now-cached.at>=60000 || store.generation!==cached.generation){
      const query=store.sql("SELECT count(*) n FROM points WHERE name=? AND timestamp BETWEEN ? AND ?");
      let added=0;
      for(const player of store.all()) if(player.lastSeen>=now-86400000)
        added+=Number(query.get(player.name,now-86400000,now)!.n);
      cached={generation:store.generation,at:now,added};
    }
    const size=(suffix:string)=>statSync(file+suffix,{throwIfNoEntry:false})?.size??0;
    const disk=size("")+size("-wal")+size("-shm");
    const current=Number(store.sql("PRAGMA page_count").get()!.page_count)*Number(store.sql("PRAGMA page_size").get()!.page_size);
    const polls=poller.outcomes;
    const samples=[...recent].sort((a,b)=>a-b);
    return {traffic:http.report(),disk,current,points:store.pointCount,added:cached.added,attempts:polls.length,ok:polls.filter(Boolean).length,
      last,p95:samples[Math.ceil(samples.length*.95)-1],queries:samples.length};
  }
  return {read,readAsync,report,cachedJSON,http};
}
