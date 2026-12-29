import type {Request} from "express";
import {DatabaseSync} from "node:sqlite";
import {setImmediate} from "node:timers/promises";
import type {FeedHeader} from "../src/heatFeed.ts";
import {AFK_MS,timeWindow} from "../src/shared.ts";
import type {Store} from "./store.ts";
import {label} from "./validation.ts";

// Use a separate, consistent WAL snapshot. Collection and other requests
// continue between batches, even during a cold load of the entire world.
export async function heatFeed(file:string,s:Store,q:Request["query"],signal:AbortSignal){
  const world=label(q.world),period=String(q.timeRange??"all"),at=Date.now();
  const [from,to]=timeWindow(period,Number(q.customStartTime),Number(q.customEndTime),at);
  const rolling=period!=="all" && period!=="custom";
  // A video needs both ends of a stay, but only within this fixed WAL snapshot.
  const timed=period==="custom" && q.timestamps==="1";
  const {snapshotId,generation,heatRevision:revision}=s;
  const since=Number(q.since);
  const delta=!timed && Number(q.generation)===generation && q.snapshotId===snapshotId &&
    Number.isSafeInteger(since) && since>=Math.max(0,revision-120) && since<=revision;
  const names=new Map<string,number>(),stride=rolling||timed?6:4;
  const chunks:Buffer[]=[];
  let block=new Float64Array(8192*stride),used=0;
  function flush(){
    if(!used)return;
    chunks.push(Buffer.from(block.buffer,0,used*8));
    block=new Float64Array(block.length);
    used=0;
  }
  function remove(id:number){
    if(used===block.length)flush();
    block[used]=id;
    block[used+3]=-1;
    used+=stride;
  }
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    signal.throwIfAborted();
    db.exec("BEGIN");
    // All-history reads favour sequential I/O. Sliding windows use map_time.
    // Include future observations for rolling windows, but only display them
    // when server time catches up. No rescan is needed when the clock advances.
    const plan=delta?"INDEXED BY changed":period==="all"?"NOT INDEXED":"INDEXED BY map_time";
    const where=delta?"ver>?":"endTime>=? AND timestamp<=? AND endTime-timestamp<?";
    const stmt=db.prepare("SELECT id,x,z,name,timestamp,endTime FROM points "+plan+" WHERE world=? AND id NOT IN (SELECT pointId FROM clipped_idle) AND "+where);
    stmt.setReturnArrays(true);
    const args=delta?[since]:[from,rolling?Number.MAX_SAFE_INTEGER:to,AFK_MS];
    let count=0;
    for(const row of stmt.iterate(world,...args)){
      if(++count%4096===0){
        await setImmediate();
        signal.throwIfAborted();
      }
      const [id,x,z,name,start,end]=row as unknown as [number,number,number,string,number,number];
      if(delta && (end-start>=AFK_MS || end<from || (!rolling && start>to))){remove(id);continue}
      let index=names.get(name);
      if(index===undefined){index=names.size;names.set(name,index)}
      if(used===block.length)flush();
      block[used++]=id;block[used++]=x;block[used++]=z;block[used++]=index;
      if(rolling || timed){block[used++]=start;block[used++]=end}
    }
    if(delta)for(const row of db.prepare("SELECT id FROM removed WHERE ver>?").iterate(since))remove(Number(row.id));
    if(generation!==s.generation)throw Error("历史记录已更改，请重新载入热力图");
    flush();
  }finally{db.close()}
  const header:FeedHeader={snapshotId,generation,revision,delta,names:[...names.keys()],at,from,to,rolling,timed};
  const json=Buffer.from(JSON.stringify(header));
  const lead=Buffer.alloc(8+Math.ceil(json.length/8)*8);
  lead.writeUInt32LE(json.length);
  json.copy(lead,8);
  return Buffer.concat([lead,...chunks]);
}
