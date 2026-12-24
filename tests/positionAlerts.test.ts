import test from "node:test";
import assert from "node:assert/strict";
import {Store} from "../server/store.ts";
import {once} from "node:events";
import {mkdtempSync,existsSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createApp} from "../server/app.ts";
import {deleteAlert,positionAlerts} from "../server/positionAlerts.ts";
import {trajectory} from "../server/queries.ts";
import {validLimits} from "../src/positionAlerts.ts";

const limits={
  Paralon:{enabled:true,minX:-30,maxX:30,minZ:-10,maxZ:0},
  HyperionVoid:{enabled:true,minX:1,maxX:50,minZ:0,maxZ:100}
};
const point=(timestamp:number,x:number,z:number,world="Paralon")=>({
  name:"test",world,timestamp,endTime:timestamp,x,y:5,z
});

test("alert bounds include edges, isolate worlds, and do not alter any stored data",async t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.poll([point(1000,-30,-10)]);
  s.poll([point(2000,30,0)]);
  s.poll([point(3000,30,1)]);
  s.poll([point(4000,30,1,"HyperionVoid")]);
  s.poll([point(5000,-1,101,"HyperionVoid")]);
  s.poll([point(6000,-1,101,"HyperionVoid")]);
  s.poll([point(7000,-30.01,-1)]);
  s.poll([point(8000,-31,-1,"Other")]);
  const before=s.sql("SELECT total_changes() n").get();
  const result=await positionAlerts(s,{limits});
  assert.deepEqual(result.rows.map(p=>p.timestamp),[7000,5000,3000]);
  assert.equal(result.more,false);
  for(const p of result.rows){
    const q={timeRange:"custom",customStartTime:String(p.timestamp-500),customEndTime:String(p.timestamp+500)};
    const row=trajectory(s,p.name,q).trajectory[0];
    assert.equal(row.id,p.id);
    assert.equal(row.world,p.world);
  }
  const single={...limits,Paralon:{...limits.Paralon,enabled:false}};
  assert.deepEqual((await positionAlerts(s,{limits:single})).rows.map(p=>p.timestamp),[5000]);
  assert.deepEqual(s.sql("SELECT total_changes() n").get(),before);
});

test("position checks page by id and only check newer records on incremental reads",async t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(let i=1;i<=53;i++)s.poll([point(i*1000,100+i,1)]);
  const first=await positionAlerts(s,{limits});
  assert.equal(first.rows.length,50);
  assert.ok(first.more);
  s.poll([point(54000,201,1)]);
  const second=await positionAlerts(s,{limits,before:first.rows.at(-1)?.id});
  assert.deepEqual(second.rows.map(p=>p.timestamp),[3000,2000,1000]);
  const updated=await positionAlerts(s,{limits,after:first.through});
  assert.deepEqual(updated.rows.map(p=>p.timestamp),[54000]);
  assert.equal(validLimits({...limits,Paralon:{...limits.Paralon,maxZ:NaN}}),false);
  await assert.rejects(positionAlerts(s,{limits:{...limits,Paralon:{...limits.Paralon,minX:31}}}));
  await assert.rejects(positionAlerts(s,{limits,before:-1}));
  await assert.rejects(positionAlerts(s,{limits},AbortSignal.abort()));
});

test("single point deletion verifies snapshot, range and merged samples, then resumes from the previous point",async t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.poll([point(1000,1,-1)]);
  s.poll([point(2000,31,-1)]);
  const old=(await positionAlerts(s,{limits})).rows[0];
  s.poll([point(32000,31,-1)]);
  s.poll([point(62000,31,-1)]);
  const snapshotId=s.snapshotId;
  assert.throws(()=>deleteAlert(s,{point:old,limits,snapshotId}));
  const row=(await positionAlerts(s,{limits})).rows[0];
  const req={limits,point:row,snapshotId};
  assert.throws(()=>deleteAlert(s,{...req,snapshotId:"expired"}));
  assert.throws(()=>deleteAlert(s,{...req,limits:{...limits,Paralon:{...limits.Paralon,maxX:31}}}));
  assert.throws(()=>deleteAlert(s,{...req,point:{...row,x:80}}));
  assert.equal(s.pointCount,2);
  assert.equal(s.find("test")!.totalAfkSeconds,60);
  deleteAlert(s,req);
  assert.notEqual(s.snapshotId,snapshotId);
  assert.equal(s.find("test")!.isAfk,false);
  assert.equal(s.find("test")!.totalAfkSeconds,0);
  assert.equal(s.find("test")!.totalOnlineSeconds,61);
  assert.equal(s.find("test")!.unlocated,false);
  assert.equal(s.find("test")!.lastX,1);
  s.poll([point(63000,4,-1)]);
  assert.equal(s.last("test")?.isBreak,false);
  assert.equal(s.find("test")!.totalDistanceTraveled,3);
  assert.throws(()=>deleteAlert(s,req));
});

test("HTTP deletion rejoins the retained legs, recalculates both totals and skips backup",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-single-point-"));
  const app=createApp(dir);
  const srv=app.app.listen(0,"127.0.0.1");
  t.after(()=>{srv.close();srv.closeAllConnections();app.close();rmSync(dir,{recursive:true,force:true})});
  await once(srv,"listening");
  const addr=srv.address();
  assert.ok(addr && typeof addr==="object");
  const s=app.store;
  for(const [time,x] of [[1000,2],[2000,4],[3000,32],[4000,5],[5000,10]])s.poll([point(time,x,-3)]);
  const row=(await positionAlerts(s,{limits})).rows[0];
  const url="http://127.0.0.1:"+addr.port+"/api/position-alerts/"+row.id;
  const body=JSON.stringify({limits,point:row,snapshotId:s.snapshotId});
  const remove=()=>fetch(url,{method:"DELETE",headers:{"Content-Type":"application/json"},body});
  const mismatched=await fetch(url+"0",{method:"DELETE",headers:{"Content-Type":"application/json"},body});
  assert.equal(mismatched.status,400);
  assert.equal(s.pointCount,5);
  const response=await remove();
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{deleted:row.id});
  assert.equal(existsSync(join(dir,"backups")),false);
  const data=trajectory(s,"test",{});
  assert.equal(s.pointCount,4);
  assert.deepEqual(data.trajectory.map(p=>p.x),[2,4,5,10]);
  assert.equal(data.trajectory[2].isBreak,false);
  assert.equal(data.sessions[0].distance,8);
  assert.equal(data.stats!.totalDistanceTraveled,8);
  assert.equal(data.stats!.pointsCount,4);
  assert.equal(data.stats!.totalOnlineSeconds,4);
  assert.equal((await remove()).status,409);
});

test("deleting an outlier reconnects normal positions without bridging real gaps",async t=>{
  for(const kind of ["teleport outlier","wrong world","offline","hidden","dimension","speed"]){
    const s=new Store(":memory:");
    t.after(()=>s.db.close());
    s.poll([point(1000,1,-1)]);
    s.poll([point(2000,5000,-1,kind==="wrong world"?"HyperionVoid":"Paralon")]);
    if(kind==="offline")s.poll([]);
    if(kind==="hidden")s.poll([{...point(2500,1,-1),hidden:true}]);
    s.poll([point(3000,kind==="speed"?205:5,-1,kind==="dimension"?"HyperionVoid":"Paralon")]);
    const row=(await positionAlerts(s,{limits})).rows.find(p=>p.timestamp===2000);
    deleteAlert(s,{point:row,limits,snapshotId:s.snapshotId});
    const result=trajectory(s,"test",{});
    const joined=kind==="teleport outlier" || kind==="wrong world";
    assert.equal(result.trajectory.length,2);
    assert.equal(result.trajectory[1].isBreak,!joined && kind!=="speed",kind);
    assert.equal(result.stats!.totalDistanceTraveled,joined?4:0,kind);
    assert.equal(result.sessions.reduce((sum,r)=>sum+r.distance,0),joined?4:0,kind);
  }
});
