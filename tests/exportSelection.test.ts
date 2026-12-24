import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Store} from "../server/store.ts";
import {restore,snapshot} from "../server/backup.ts";
import {selection,candidates} from "../server/exportSelection.ts";
import {positionAlerts,setRules} from "../server/positionAlerts.ts";

const limits={
  Paralon:{enabled:true,minX:-30,maxX:30,minZ:-10,maxZ:0},
  HyperionVoid:{enabled:false,minX:1,maxX:50,minZ:0,maxZ:100}
};
const point=(name:string,timestamp:number,x:number,endTime=timestamp)=>({
  name,world:"Paralon",timestamp,endTime,x,y:5,z:-2
});
const filter={timeRange:"custom",customStartTime:"2000",customEndTime:"9000"};

test("filtered backup clips sessions and idle intervals, preserves settings and remaps alert IDs",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-export-"));
  const file=join(dir,"test.sqlite");
  const s=new Store(file),dest=new Store(":memory:");
  t.after(()=>{s.db.close();dest.db.close();rmSync(dir,{recursive:true,force:true})});
  s.configure({...s.cfg,targetUrl:"https://export.test/",railwayUrl:"https://rail.test/",
    autoTrack:true,blacklist:["Blocked"],mapBlocksPerPixel:8});
  setRules(s,limits);
  s.poll([point("Outside",1000,33),point("A",1000,5),point("B",1000,90,80000)]);
  s.poll([point("A",3000,40)]);
  s.poll([point("A",11000,55),point("Outside",11000,50)]);
  s.poll([]);
  assert.deepEqual(candidates(s.db,selection(filter)),["A","B"]);
  const filtered=selection({...filter,player:["B","Outside"],displayZone:"Asia/Shanghai"});
  let json="",csv="";
  for await (const chunk of snapshot(file,false,filtered))json+=chunk;
  for await (const chunk of snapshot(file,true,filtered))csv+=chunk;
  assert.ok(csv.includes('"B"') && !csv.includes("Outside") && !csv.includes('"A"'));
  const backup=JSON.parse(json);
  assert.deepEqual(Object.keys(backup.stats),["B"]);
  assert.deepEqual(Object.keys(backup.trajectories),["B"]);
  assert.equal(backup.sessions.length,1);
  assert.equal(backup.sessions[0].startTime,2000);
  assert.equal(backup.sessions[0].endTime,9000);
  assert.equal(backup.stats.B.onlineMs,7000);
  assert.equal(backup.stats.B.idleMs,7000);
  assert.equal(backup.trajectories.B[0].timestamp,2000);
  assert.equal(backup.trajectories.B[0].endTime,9000);
  assert.equal(backup.trajectories.B[0].positionAlert,true);
  assert.equal(backup.positionAlertCount,1);
  const result=restore(dest,backup);
  assert.equal(result.displayZone,"Asia/Shanghai");
  assert.deepEqual(dest.cfg,{...s.cfg,autoTrack:false});
  assert.equal(dest.pointCount,1);
  assert.equal(dest.get("alertThrough",0),dest.last("B")!.id);
  assert.equal((await positionAlerts(dest,{limits})).rows[0].id,dest.last("B")!.id);
  const before=dest.snapshotId;
  backup.trajectories.B[0].positionAlert=false;
  assert.throws(()=>restore(dest,backup),/告警范围/);
  assert.equal(dest.snapshotId,before);
  assert.equal(dest.pointCount,1);
  assert.equal((await positionAlerts(dest,{limits})).rows.length,1);
  let all="";
  for await(const chunk of snapshot(file,false,selection(filter)))all+=chunk;
  const combined=JSON.parse(all);
  assert.deepEqual(Object.keys(combined.stats),["A","B"]);
  assert.equal(combined.stats.A.totalDistanceTraveled,35);
  assert.equal(combined.stats.A.lastX,40);
  assert.equal(combined.positionAlertCount,2);
  assert.equal(restore(dest,combined).playersCount,2);
  // A legacy backup may contain trajectory points without recorded sessions.
  s.db.exec("DELETE FROM sessions WHERE playerName='A'");
  let unlinked="";
  for await(const chunk of snapshot(file,false,selection({...filter,player:"A"})))unlinked+=chunk;
  assert.equal(restore(dest,JSON.parse(unlinked)).totalPoints,1);
  assert.equal(dest.find("A")!.sessionCount,0);
  assert.throws(()=>selection({...filter,player:""}));
  assert.throws(()=>selection({...filter,customEndTime:"1"}));
});

test("saved position index survives restart, merges, new points, rule change and retention",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-index-"));
  const file=join(dir,"test.sqlite");
  let s=new Store(file);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  setRules(s,limits);
  s.poll([point("B",1000,40)]);
  assert.equal((await positionAlerts(s,{limits})).rows.length,1);
  s.db.close();
  s=new Store(file);
  const before=s.sql("SELECT total_changes() n").get();
  assert.equal((await positionAlerts(s,{limits})).rows.length,1);
  assert.deepEqual(s.sql("SELECT total_changes() n").get(),before);
  s.poll([point("B",2000,44)]);
  s.poll([point("B",3000,44)]);
  const rows=(await positionAlerts(s,{limits})).rows;
  assert.equal(rows.length,2);
  assert.equal(rows[0].endTime,3000);
  const next={...limits,Paralon:{...limits.Paralon,maxX:41}};
  setRules(s,next);
  assert.equal((await positionAlerts(s,{limits:next})).rows.length,1);
  s.remove("B","delete");
  assert.equal(s.sql("SELECT count(*) n FROM alert_points").get()!.n,0);
});
