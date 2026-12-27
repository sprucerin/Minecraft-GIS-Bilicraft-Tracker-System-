import test from "node:test";
import assert from "node:assert/strict";
import {Store} from "../server/store.ts";
import {replayPacket} from "../server/readViews.ts";
import {trajectory} from "../server/queries.ts";
import {mergeReplay,type ReplayData,type ReplayUpdate} from "../src/utils/replaySync.ts";

const sample=(sec:number,x:number,name="River",world="Paralon")=>({
  name,world,x,z:70.25,y:67,timestamp:1000*sec,endTime:1000*sec
});
const rule={speed:60,threshold:60,back:100};
const wire=(value:unknown)=>JSON.parse(JSON.stringify(value));

for(const role of ["visitor","admin"] as const)test(role+" replay patches match fresh queries across stays, window edges, jumps and new sessions",t=>{
  const db=new Store(":memory:");
  t.after(()=>db.db.close());
  let cached:ReplayData|undefined;
  function refresh(start:number,end:number){
    const q={timeRange:"custom",customStartTime:String(start),customEndTime:String(end),world:"all"};
    const packet:ReplayUpdate=wire(replayPacket(db,"River",{...q,sync:"1",cursor:cached?.cursor},rule,role));
    const full=trajectory(db,"River",q,rule,role);
    cached=mergeReplay("River",packet,cached);
    assert.deepEqual(cached.trajectory,wire(full.trajectory));
    assert.deepEqual(cached.sessions,wire(full.sessions));
    if(role==="visitor")assert.doesNotMatch(JSON.stringify(packet),/analysis|stats|threshold/);
    return packet;
  }
  for(const [i,x] of [2,3,4,4,4,4,7,10,17000,17005,17010].entries())db.poll([sample(i+1,x)]);
  refresh(0,11000);
  assert.ok(refresh(0,11000).unchanged);
  db.poll([sample(12,17015)]);
  const patch=refresh(4200,12000);
  assert.ok(patch.patchFrom);
  assert.ok(patch.trajectory.length<cached!.trajectory.length);
  for(let i=13;i<=21;i++){
    db.poll([sample(i,17015)]);
    refresh(4500,1000*i);
  }
  db.poll([]);
  refresh(6200,22000);
  for(let i=23;i<=48;i++){
    db.poll([sample(i,i===36?22000:i*5,"River",i>=30 && i<35?"HyperionVoid":"Paralon")]);
    refresh((i-20)*1000,i*1000);
  }
  assert.equal(refresh(1000,19000).patchFrom,undefined);
  refresh(1800,27500);
  const old=cached!.cursor;
  for(const cursor of ["oops","[]",JSON.stringify(["invalid",1,2,3,4])]){
    const result=wire(replayPacket(db,"River",{sync:"1",cursor},rule,role));
    assert.equal(result.patchFrom,undefined);
    assert.ok(result.trajectory.length>10);
  }
  assert.equal(wire(replayPacket(db,"River",{sync:"1",cursor:old},{...rule,threshold:70},role)).patchFrom,undefined);
  db.cfg.maxHistoryPointsPerPlayer=10;
  db.poll([sample(49,120)]);
  assert.equal(refresh(2000,49000).patchFrom,undefined);
  db.remove("River","delete");
  db.poll([sample(50,13)]);
  assert.equal(refresh(2000,50000).patchFrom,undefined);
  assert.equal(cached!.trajectory.length,1);
});

test("only committed changes advance incremental data, including an offline-only poll",t=>{
  const db=new Store(":memory:");
  t.after(()=>db.db.close());
  const {generation,playersRevision,heatRevision,eventsRevision,settingsRevision}=db;
  db.poll([]);
  assert.deepEqual([...db.changedPlayers(playersRevision,generation)!],[]);
  assert.equal(db.heatRevision,heatRevision);
  assert.equal(db.eventsRevision,eventsRevision);
  assert.throws(()=>db.tx(()=>{
    db.log("player_online","reverted");
    db.observe(sample(1,10),db.cfg);
    throw Error("rollback");
  }),/rollback/);
  assert.equal(db.playersRevision,playersRevision);
  assert.equal(db.eventsRevision,eventsRevision);
  assert.deepEqual(db.counts(),{online:0,total:0});
  db.poll([sample(1,5),sample(1,105,"Sky")]);
  db.poll([sample(2,15)]);
  const now=db.playersRevision,heat=db.heatRevision;
  db.poll([]);
  assert.deepEqual([...db.changedPlayers(now,generation)!],["River"]);
  assert.equal(db.heatRevision,heat);
  assert.equal(db.settingsRevision,settingsRevision);
  assert.deepEqual(db.counts(),{online:0,total:2});
  for(let i=3;i<125;i++)db.poll([sample(i,12)]);
  assert.equal(db.changedPlayers(now,generation),undefined);
  const recent=db.playersRevision;
  db.remove("Sky","delete");
  assert.equal(db.changedPlayers(recent,generation),undefined);
});
