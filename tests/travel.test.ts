import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createServer} from "node:http";
import type Style from "ol/style/Style.js";
import {createApp} from "../server/app.ts";
import {Store} from "../server/store.ts";
import {statistics,trajectory} from "../server/queries.ts";
import {personalActivity,serverActivity} from "../server/activity.ts";
import {disconnected,type Point} from "../src/shared.ts";
import {defaultAnalysisSpeed,type TravelRule} from "../src/travel.ts";
import {events} from "../src/utils/replay.ts";
import {teleport,frame,metrics,gpx} from "../src/utils/track.ts";
import {segments} from "../src/map/playback.ts";

const world="Paralon";
const start=Date.UTC(2026,1,1,23,59,58);
function point(i:number):Point{
  const time=start+i*1000;
  return {x:10+i*100,y:64,z:-15,world,timestamp:time,endTime:time,repeatCount:0,sessionStart:start};
}
const rows=[point(0),point(1),point(2)];
const gate={x:7,z:-19};
const rule={speed:60,threshold:35,radius:10,catalog:{id:"test",worlds:{Paralon:[gate],HyperionVoid:[]}}};

test("gate evidence is horizontal, graded, world-specific and never overrides a gap",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(const p of rows)s.poll([{...p,name:"One"}]);
  const [a,b,c]=trajectory(s,"One",{},rule).trajectory;
  assert.equal(defaultAnalysisSpeed,60);
  assert.equal(b.analysis?.gateFrom,5);
  assert.equal(teleport(a,b,rule),true);
  assert.equal(teleport(a,b,{...rule,threshold:60}),false);
  assert.equal(teleport(b,c,rule),false);
  for(const other of [{...b,isBreak:true},{...b,world:"HyperionVoid"},{...b,sessionStart:b.timestamp}]){
    assert.equal(disconnected(a,other,rule),true);
    assert.equal(teleport(a,other,rule),false);
  }
  for(const opt of [{...rule,radius:5},{...rule,catalog:{id:"missing",worlds:{}}},
    {...rule,catalog:{id:"other",worlds:{HyperionVoid:[gate]}}}]){
    assert.equal(statistics(s,{},opt).players[0].totalDistanceTraveled,200);
  }
});

test("video and replay geometry, timeline, GPX, speed and mileage agree on restored lines",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(const p of [point(0),point(1),point(2)])s.poll([{...p,name:"One"}]);
  const rows=trajectory(s,"One",{},rule).trajectory;
  assert.equal(metrics(rows,rule).dist,100);
  assert.equal(metrics(rows,rule).fastest,100);
  assert.equal(frame(rows,start+500,rule)?.teleport,true);
  assert.equal(frame(rows,start+1500,rule)?.x,160);
  const record={name:"A",trajectory:rows,sessions:[]};
  assert.equal(events(record,rule).filter(e=>e.kind==="jump").length,1);
  assert.equal(gpx([{name:"A",rows}],rule).match(/<trkseg>/g)?.length,2);
  const lines=(r:TravelRule)=>segments(rows,world,r,"",0,3,false,true).map(f=>(f.getStyle() as Style).getStroke()!);
  assert.equal(lines(rule).filter(s=>!s.getLineDash()).length,1);
  assert.equal(lines(rule).find(s=>s.getLineDash())?.getColor(),"#c47aff4c");
  assert.equal(lines(60).find(s=>s.getLineDash())?.getColor(),"#ff525288");
});

test("analysis recomputes lifetime, interval, session and daily mileage without changing collection",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(const row of rows)s.poll([{...row,name:"A"}]);
  const raw=()=>JSON.stringify([s.cfg,s.all(),s.sql("SELECT * FROM points").all(),s.sql("SELECT * FROM sessions").all()]);
  const before=raw();
  for(const [filter,want] of [[60,0],[rule,100],[101,200]] as const){
    const player=statistics(s,{},filter).players[0];
    assert.equal(player.totalDistanceTraveled,want);
    assert.equal(player.totalOnlineSeconds,2);
    assert.equal(player.sessionCount,1);
    const personal=personalActivity(s,"A",0,Number.MAX_SAFE_INTEGER,"UTC",filter);
    assert.equal(personal.sessions[0].distance,want);
    const daily=serverActivity(s,0,Number.MAX_SAFE_INTEGER,"UTC",filter);
    assert.deepEqual(daily.days.map(d=>d.distance),[Math.max(0,want-100),Math.min(want,100)]);
  }
  assert.equal(statistics(s,{timeRange:"custom",customStartTime:String(start+1500),customEndTime:String(start+2000)},rule).players[0].totalDistanceTraveled,100);
  assert.equal(raw(),before);
  s.poll([{...point(3),name:"A"}]);
  assert.equal(statistics(s,{},rule).players[0].totalDistanceTraveled,200);
  assert.equal(s.find("A")!.totalDistanceTraveled,0);
});

test("filtered mileage keeps trimmed history and invalidates when retention evicts a point",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.cfg.maxHistoryPointsPerPlayer=3;
  for(let i=0;i<3;i++)s.poll([{...point(i),x:10+i*20,name:"A"}]);
  assert.equal(statistics(s,{},10).players[0].totalDistanceTraveled,0);
  s.poll([{...point(3),x:70,name:"A"}]);
  assert.equal(statistics(s,{},10).players[0].totalDistanceTraveled,20);
  assert.equal(statistics(s,{},60).players[0].totalDistanceTraveled,60);
  const audited=personalActivity(s,"A",0,Number.MAX_SAFE_INTEGER,"UTC",rule);
  assert.equal(audited.totals?.archived,20);
  assert.equal(audited.totals?.retained,40);
  assert.equal(s.pointCount,3);
  assert.equal(s.find("A")!.totalDistanceTraveled,60);
});

test("session cache retains the incoming move at block boundaries",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.tx(()=>{
    for(let i=0;i<=4100;i++)s.observe({...point(i),x:10+i,name:"A"},s.cfg);
  });
  assert.equal(statistics(s,{},60).players[0].totalDistanceTraveled,4100);
  assert.equal(statistics(s,{},0.5).players[0].totalDistanceTraveled,0);
  const partial={timeRange:"custom",customStartTime:String(start+4096000),customEndTime:String(start+4097000)};
  assert.equal(statistics(s,partial,60).players[0].totalDistanceTraveled,2);
});

test("both stats endpoints and CSV use one server gate snapshot, never the settings endpoint",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-travel-"));
  const app=createApp(dir);
  const dyn=createServer((req,res)=>{
    const markers=req.url?.includes("Paralon")?{a:{...gate,label:"<b>青港星门</b>"}}:{};
    res.end(JSON.stringify({sets:{stargates:{markers},places:{markers:{b:{x:110,z:-15}}}}}));
  }).listen(0,"127.0.0.1");
  const server=app.app.listen(0,"127.0.0.1");
  t.after(()=>{server.close();dyn.close();app.close();rmSync(dir,{recursive:true,force:true})});
  await Promise.all([once(server,"listening"),once(dyn,"listening")]);
  const url=(s:typeof server)=>{
    const info=s.address();
    if(!info || typeof info==="string")throw Error();
    return "http://127.0.0.1:"+info.port+"/";
  };
  const api=url(server)+"api/";
  const legacy=app.store.cfg.teleportSpeedThreshold;
  const settings=await fetch(api+"settings",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({targetUrl:url(dyn),teleportSpeedThreshold:300,gateRadius:5})});
  assert.equal(settings.ok,true);
  assert.equal(app.store.cfg.teleportSpeedThreshold,legacy);
  assert.ok(!("gateRadius" in app.store.cfg));
  for(const row of rows)app.store.poll([{...row,name:"A"}]);
  const catalog=await (await fetch(api+"analysis/gates")).json();
  assert.deepEqual(catalog.worlds,{Paralon:[{...gate,name:"青港星门"}],HyperionVoid:[]});
  const q="?teleportSpeed=60&threshold=35&gateRadius=10&gateId="+catalog.id;
  assert.equal((await (await fetch(api+"statistics"+q)).json()).players[0].totalDistanceTraveled,100);
  assert.equal((await (await fetch(api+"statistics/activity"+q+"&player=A")).json()).sessions[0].distance,100);
  assert.equal((await (await fetch(api+"export/leaderboards/csv"+q)).text()).split("\r\n")[1].split(",")[6],"100");
  const replay=await (await fetch(api+"players/A"+q)).json();
  assert.equal(replay.trajectory[1].analysis.kind,"gate");
  assert.equal(replay.trajectory[1].analysis.route,"青港星门 → X 110 · Z -15");
  const report=await (await fetch(api+"statistics/teleports"+q)).json();
  assert.equal(report.recent[0].origin,"青港星门");
  assert.deepEqual(report.network,{places:[],links:[]});
  assert.equal(replay.sessions[0].distance,100);
  assert.equal((await fetch(api+"statistics"+q+"invalid")).status,400);
  assert.equal((await fetch(api+"statistics?teleportSpeed=60&threshold=29")).status,400);
  assert.equal((await fetch(api+"players/A?teleportSpeed=60&threshold=81")).status,400);
  assert.equal((await (await fetch(api+"database/export"+q)).json()).stats.A.totalDistanceTraveled,0);
});
