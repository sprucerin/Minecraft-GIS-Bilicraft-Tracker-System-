import {parentPort,workerData} from "node:worker_threads";
import {DatabaseSync,type StatementSync} from "node:sqlite";
import type {StatisticsJob} from "./statisticsQueue.ts";
import {summary} from "./readViews.ts";
import {sessionsIn,type StatisticsReader} from "./statistics.ts";
import type {Player} from "./store.ts";

// Keep the bounded mileage cache across queries, never a transaction or
// prepared statement. Loading Store itself would run write-side startup.
class Reader implements StatisticsReader{
  db!:DatabaseSync;
  cfg!:StatisticsJob["cfg"];
  generation=0;
  sourceStale=false;
  statements=new Map<string,StatementSync>();
  sql(query:string){
    let statement=this.statements.get(query);
    if(!statement)this.statements.set(query,statement=this.db.prepare(query));
    return statement;
  }
  all(){
    return this.sql("SELECT json FROM players").all().map(row=>JSON.parse(String(row.json)) as Player);
  }
  find(name:string):Player|undefined{
    const row=this.sql("SELECT json FROM players WHERE name=?").get(name);
    if(row)return JSON.parse(String(row.json));
  }
}
const reader=new Reader();
function compute(job:StatisticsJob){
  const {kind,q,role,rule,changed,profile,revision}=job;
  if(kind!=="/api/statistics/replay")return summary(reader,kind,q,role,rule);
  const names=changed??reader.all().map(p=>p.name);
  const distances=names.map(name=>{
    const rows=rule===undefined?[]:sessionsIn(reader,name,0,Number.MAX_SAFE_INTEGER,{rule});
    return [name,rows.length?rows.reduce((sum,r)=>sum+r.distance,0):reader.find(name)!.totalDistanceTraveled];
  });
  return {distances,partial:!!changed,cursor:profile,revision};
}
parentPort!.on("message",(job:StatisticsJob)=>{
  try{
    reader.db=new DatabaseSync(workerData,{readOnly:true});
    let body:Uint8Array;
    try{
      reader.db.exec("PRAGMA busy_timeout=5000; BEGIN");
      const id=reader.sql("SELECT value FROM metadata WHERE key='snapshotId'").get()?.value;
      if(id!==JSON.stringify(job.snapshotId))throw Error("历史记录已更改，请刷新统计");
      reader.cfg=job.cfg;
      reader.sourceStale=job.sourceStale;
      reader.generation=job.generation;
      body=new TextEncoder().encode(JSON.stringify(compute(job)));
    }finally{
      reader.statements.clear();
      reader.db.close();
    }
    parentPort!.postMessage({body},[body.buffer as ArrayBuffer]);
  }catch(e){
    parentPort!.postMessage({error:e instanceof Error?e.message:"统计失败"});
  }
});
