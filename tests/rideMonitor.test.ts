import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Store} from "../server/store.ts";
import {RideMonitor} from "../server/rideMonitor.ts";
import {Poller} from "../server/poll.ts";
import {Remote} from "../server/remote.ts";
import {type Train,locateTrain,railGraph} from "../server/rideRoute.ts";
import {snapshot,restore} from "../server/backup.ts";
import {statistics,trajectory} from "../server/queries.ts";
import {jumpEndpoints} from "../server/statistics.ts";
import {railStats,teleportStats} from "../server/travelStats.ts";
import {rideLabel,rideReplay,sameRide} from "../src/utils/rideReplay.ts";
import {events,routeIndex} from "../src/utils/replay.ts";
import {frame,metrics,playbackAxis,speedAt} from "../src/utils/track.ts";
import {replayProfile} from "../src/utils/replayProfile.ts";
import {colorScale} from "../src/map/trackColors.ts";
import {segments} from "../src/map/playback.ts";
import {breakReason} from "../src/travel.ts";
import type {TrainingRun} from "../src/learning.ts";
import {settings} from "../server/validation.ts";
import {railSystems} from "../src/utils/railSystems.ts";

const world="Paralon",t=1700000000000;
const point=(name:string,dt:number,x:number,z=100)=>({name,world,x,y:64,z,timestamp:t+dt,endTime:t+dt});
const train=(x:number,z:number,names=["Alice","Bob"]):Train=>({
  world,head:{x,z},trainId:"private-train",speedKph:72,lineId:"red",
  passengers:names.map(name=>({name}))
});
const edge=(lineId:string,from:string,to:string,coordinates:number[][])=>({
  properties:{lineId,from,to,world},geometry:{type:"LineString",coordinates}
});
const rail={features:[
  {properties:{type:"station",id:"a",world,name:"东站"},geometry:{type:"Point",coordinates:[100,100]}},
  edge("red","a","b",[[100,100],[150,100],[150,150]]),
  edge("red","b","c",[[150,150],[200,150]]),
  edge("red","c","d",[[200,150],[200,200]]),
  edge("contact","b","s",[[150,150],[135,150],[135,170]]),
  edge("blue","e","s",[[100,180],[135,180],[135,170]]),
  edge("other","u","v",[[140,100],[140,200]])
]};
const read=(s:Store,name="Alice")=>rideReplay({name,...trajectory(s,name,{},1,"visitor")});

test("a brief same-station boarding stays raw but is omitted from replay and statistics; a full loop survives",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  monitor.network(rail,[{id:"red",name:"红线"}]);
  s.poll([point("Alice",0,100)]);
  monitor.observe([train(100,100)],t+1000);
  monitor.observe([train(104,100)],t+3000);
  monitor.observe([train(104,100,[])],t+4000);
  monitor.observe([train(100,100)],t+5000);
  monitor.observe([],t+6000);
  assert.equal(s.sql("SELECT count(*) n FROM rail_fixes").get()!.n,3);
  assert.equal(read(s).trips.length,0);
  assert.ok(!read(s).record.trajectory.some(p=>p.ride));
  assert.equal(railStats(s,t,t+6000).total.count,0);
  for(let i=0;i<=10;i++)monitor.observe([train(100+10*Math.min(i,10-i),100)],t+7000+i*6000);
  monitor.observe([],t+68000);
  const {trips}=read(s);
  assert.equal(trips.length,1);
  assert.equal(trips[0].last.station,trips[0].start.station);
  const stats=railStats(s,t,t+69000);
  assert.deepEqual(stats.total,{count:1,ms:60000,meters:100});
  assert.equal(stats.lines[0].lineId,"red");
  assert.equal(railStats(s,t+61000,t+68000).total.count,1);
  assert.equal(railStats(s,t+7000,t+13000).total.count,1);
});

test("rail system rollups include unused lines and never double-count ambiguous or cross-system services",()=>{
  const sample={count:1,meters:40,ms:3000};
  const values=[{...sample,label:"红线"},{...sample,label:"环线",lineId:"a"},
    {...sample,label:"环线"},{...sample,label:"X → Y",express:true}];
  const rows=railSystems(values,[
    {id:"r",name:"红线",systemId:"city"},{id:"a",name:"环线",systemId:"city"},
    {id:"b",name:"环线",systemId:"suburbs"},{id:"unused",name:"蓝线",systemId:"city"},
    {id:"contact",name:"联络线",systemId:"city"}
  ],[{id:"city",name:"市区线网"}],"meters");
  assert.equal(rows[0].label,"市区线网");
  assert.equal(rows[0].lines.length,3);
  assert.equal(rows[0].lines[2].count,0);
  assert.equal(rows[0].count,2);
  assert.equal(rows[0].meters,80);
  assert.equal(rows[0].ms,6000);
  assert.equal(rows.reduce((n,r)=>n+r.count,0),4);
  assert.equal(rows.find(r=>r.id==="other")?.count,1);
  assert.equal(rows.find(r=>r.id==="express")?.count,1);
});

test("one automatic server sampler runs without a browser, shares map metadata and discards late results after cancellation",async ctx=>{
  const s=new Store(":memory:"),remote=new Remote(),poller=new Poller(s,remote);
  ctx.after(()=>{poller.cancel();remote.close();s.db.close()});
  const urls:string[]=[];
  let release!:(r:Response)=>void;
  const held=new Promise<Response>(resolve=>{release=resolve});
  // Simulate a legacy deployment without the socket. Never dial the test domain.
  ctx.mock.method(globalThis,"WebSocket",function(){throw Error("unsupported")});
  ctx.mock.method(globalThis,"fetch",async (url:string)=>{
    urls.push(url);
    if(url.endsWith("/geojson"))return Response.json(rail);
    if(url.endsWith("/trains"))return held;
    return Response.json({players:[point("Alice",0,100)]});
  });
  s.configure({...s.cfg,autoTrack:true,targetUrl:"https://dyn.test/",railwayUrl:"https://rail.test/"});
  await poller.run();
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(urls.filter(u=>u.endsWith("/trains")).length,1);
  await poller.run();
  poller.rides.start();
  assert.equal(urls.filter(u=>u==="https://rail.test/api/v1/trains").length,1);
  assert.equal(urls.filter(u=>u.endsWith("/geojson")).length,1);
  assert.equal(urls.filter(u=>u.endsWith("/lines")).length,1);
  assert.equal(poller.lastPollStatus,"ok");
  poller.cancel();
  release(Response.json([train(104,100)]));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.sql("SELECT count(*) n FROM rail_fixes").get()!.n,0);
  assert.equal(poller.rides.status.at,0);
});

test("normal trains follow connected bends and intermediate stations, not a crossing track",()=>{
  const graph=railGraph(rail);
  const a=locateTrain(graph,train(101,102)).position;
  assert.equal(a.station,"东站");
  assert.deepEqual(a.point,[101,100]);
  const b=locateTrain(graph,train(201,195),a);
  assert.deepEqual(b.position.point,[200,195]);
  assert.deepEqual(b.via,[[150,100],[150,150],[200,150]]);
  const reverse=locateTrain(graph,train(104,101),b.position);
  assert.deepEqual(reverse.via,[[200,150],[150,150],[150,100]]);
  assert.equal(locateTrain(graph,train(500,500),a).position.snap,undefined);
});

test("express route uses an unnamed connector and a reversed final edge, then stops at the observed head",()=>{
  const graph=railGraph(rail);
  const express=(x:number,z:number)=>({...train(x,z),express:true,routeNodeIds:["a","b","s","e"],routeLineIds:["red","contact","blue"]});
  const a=locateTrain(graph,express(145,101)).position;
  const b=locateTrain(graph,express(119,181),a);
  assert.deepEqual(b.position.point,[119,180]);
  assert.deepEqual(b.via,[[150,100],[150,150],[135,150],[135,170],[135,180]]);
  assert.ok(!b.via?.some(([x,z])=>x===100&&z===180));
});

test("one rider jumps, another continues; confirmed turns drive the cursor, hit testing, timeline, arrows and JSON restore",async ctx=>{
  const dir=mkdtempSync(join(tmpdir(),"mgis-riders-"));
  const file=join(dir,"tracker.sqlite"),s=new Store(file),monitor=new RideMonitor(s);
  ctx.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  monitor.network(rail,[{id:"red",name:"红线"}]);
  s.poll([point("Alice",0,100),point("Bob",0,100)]);
  monitor.observe([train(104,101)],t+1000);
  monitor.observe([train(149,140)],t+3000);
  monitor.observe([train(185,150,["Bob"])],t+5000);
  monitor.observe([train(200,190,["Bob"])],t+7000);
  monitor.observe([],t+9000);
  s.poll([point("Alice",10000,160,132),point("Bob",10000,200,200)]);
  assert.equal(s.pointCount,4);
  const {record,trips}=read(s);
  assert.equal(trips.length,1);
  assert.equal(trips[0].last.time,t+3000);
  assert.equal(trips[0].last.lineName,"红线");
  assert.equal(trips[0].last.end,"left");
  assert.deepEqual([trips[0].last.x,trips[0].last.z],[150,140]);
  assert.equal(read(s,"Bob").trips[0].last.end,"gone");
  assert.equal(read(s,"Bob").trips[0].last.time,t+7000);
  const report=railStats(s,0,Number.MAX_SAFE_INTEGER);
  assert.deepEqual(report.recent.map(e=>e.player),["Bob","Alice"]);
  assert.equal(report.total.count,2);
  assert.equal(report.total.ms,8000);
  assert.equal(report.groups[0].label,"红线");
  assert.equal(report.groups[0].count,2);
  assert.equal(report.recent[1].meters,metrics(record.trajectory,50).railDistance);
  assert.equal(report.recent[1].end,t+3000);
  assert.equal(railStats(s,t+2000,t+3500).total.meters,0);
  assert.equal(railStats(s,t+1000,t+3000).total.ms,4000);
  s.cfg.blacklist=["bOB"];
  assert.equal(railStats(s,t,t+10000).total.count,1);
  s.cfg.blacklist=[];
  assert.doesNotMatch(JSON.stringify(report),/private-train|passengers|uuid|railFixes/);
  const rows=record.trajectory;
  assert.ok(rows.some(p=>p.x===150 && p.z===100 && p.ride));
  assert.equal(rows.at(-1)!.x,160);
  const f=frame(rows,t+2000,1,true)!;
  assert.equal(f.z,100);
  assert.equal(speedAt(rows,f,1),20);
  assert.equal(frame(rows,t+4500,1,true)?.ride,undefined);
  assert.ok(events(record,1).some(e=>e.kind==="ride" && e.end===t+3000));
  const hits=routeIndex(rows,"Alice",1,true)({x:125,z:100},1,t,t+10000);
  assert.ok(hits.some(h=>h.ride));
  assert.ok(segments(rows,world,1,"#ffaa00",0,rows.length).length>0);
  const visitor=JSON.stringify(trajectory(s,"Alice",{},1,"visitor"));
  assert.doesNotMatch(visitor,/private-train|Bob|passengers|uuid/);
  const clipped=trajectory(s,"Alice",{sync:"1",timeRange:"custom",customStartTime:String(t+1000),customEndTime:String(t+3000)},1,"visitor");
  assert.ok(clipped.trajectory[0].railOnly);
  assert.equal(rideReplay({name:"Alice",...clipped}).trips[0].last.time,t+3000);
  assert.ok(!JSON.stringify(clipped.trajectory).includes("private-train"));
  let text="";
  for await(const part of snapshot(file,false))text+=part;
  const backup=JSON.parse(text);
  restore(s,backup);
  assert.deepEqual(read(s).trips,trips);
  const bad=structuredClone(backup);
  bad.trajectories.Alice[0].railFixes[0].via=[[Infinity,0]];
  assert.throws(()=>restore(s,bad));
  assert.deepEqual(read(s).trips,trips);
  s.tx(()=>s.sql("DELETE FROM players WHERE name=?").run("Alice"));
  assert.equal(s.sql("SELECT count(*) n FROM rail_fixes").get()!.n,4);
});

test("passenger identity, route breaks and data loss never turn proximity into a ride",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([{...point("Alice",0,100),uuid:"a".repeat(32)},point("OnFoot",0,104)]);
  monitor.network(rail);
  monitor.observe([{...train(101,100),passengers:[{name:"Alice",uuid:"b".repeat(32)}]}],t+1000);
  assert.equal(monitor.status.riders,0);
  monitor.observe([{...train(105,100),passengers:[{name:"Alias",uuid:"a".repeat(32)}]}],t+2000);
  assert.equal(monitor.status.riders,1);
  monitor.interrupt();
  monitor.observe([train(110,100,["alice"])],t+4000);
  monitor.observe([train(140,100,["Alice"])],t+6000);
  monitor.observe([{...train(142,100),world:"HyperionVoid"}],t+8000);
  s.poll([point("Alice",10000,140),point("OnFoot",10000,140)]);
  const {trips,record}=read(s);
  assert.equal(trips.length,2);
  assert.equal(trips[0].last.end,"lost");
  assert.equal(read(s,"OnFoot").trips.length,0);
  const fixes=record.trajectory.filter(p=>p.ride);
  assert.equal(sameRide(fixes[0],fixes[1]),false);
  assert.equal(sameRide(fixes[1],fixes[2]),true);
  assert.equal(breakReason(fixes[1],fixes[2],30,1),undefined);
  assert.throws(()=>monitor.observe([{...train(145,100),passengers:null}],t+11000));
});

test("boarding drops just the last player fix before the train head, including a 1.154 m offset in 10 ms",()=>{
  const run=Date.parse("2026-12-30T16:30:24+01:00");
  const walk=(dt:number,x:number)=>({...point("sprucerin",run-t+dt,x),sessionStart:run-3000,repeatCount:0});
  const fixes=[0,1000,2000].map(dt=>({x:101.154+dt/50,z:100,kph:72,time:run+dt,run,matched:true}));
  const input={name:"sprucerin",sessions:[],trajectory:[walk(-3000,90),walk(-2000,94),
    {...walk(-10,100),railFixes:fixes},walk(3000,143)]};
  const copy=structuredClone(input);
  const {record,trips}=rideReplay(input);
  const rows=record.trajectory,rule={speed:60,threshold:30};
  const stats=metrics(rows,rule);
  assert.equal(stats.fastest,20);
  assert.deepEqual(rows.map(p=>p.timestamp-run),[-3000,-2000,0,1000,2000,3000]);
  assert.deepEqual(rows.filter(p=>p.ride).map(p=>p.ride),fixes);
  assert.equal(trips.length,1);
  assert.equal(speedAt(rows,frame(rows,run-5,rule),rule).toFixed(3),"3.577");
  assert.equal(speedAt(rows,frame(rows,run,rule),rule),20);
  const axis=playbackAxis(run-3000,run+3000,[],false);
  assert.equal(replayProfile(rows,rule,axis,0,axis.length).peak,20);
  const scale=colorScale(rows,"speed",stats);
  assert.deepEqual(scale.segment(rows[2],rows[3]),[1,1]);
  assert.deepEqual(input,copy);
});

test("boarding during a merged stay does not turn a 10.21 m head offset into a 10212 m/s trip",()=>{
  const stay={...point("Alice",0,19425,-10244),sessionStart:t,endTime:t+5792,repeatCount:1,
    railFixes:[578,2800,5033].map(dt=>({x:19425.5,z:-10254.2,kph:0,time:t+dt,run:t+578,matched:false}))};
  const input={trajectory:[stay],name:"Alice",sessions:[]};
  const {record}=rideReplay(input);
  const rule={speed:60,threshold:30};
  const rows=record.trajectory,stats=metrics(rows,rule);
  assert.equal(stats.fastest,0);
  assert.equal(stats.dist,0);
  assert.equal(stats.railShare,null);
  assert.equal(speedAt(rows,frame(rows,t+578,rule),rule),0);
  assert.ok(!events(record,rule).some(s=>s.kind==="jump"));
  assert.equal(stay.endTime,t+5792);
});

test("reject implausible telemetry and recover within one run; allow exactly 400 m/s",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  assert.ok(!("recordRides" in settings({...s.cfg,recordRides:false})));
  s.poll([point("Alice",0,100)]);
  monitor.observe([train(100,100)],t+1000);
  monitor.observe([{...train(120,100),speedKph:1441}],t+2000);
  monitor.observe([train(50100,100)],t+3000);
  monitor.observe([{...train(1300,100),speedKph:1440}],t+4000);
  const {record,trips}=read(s);
  assert.equal(trips.length,1);
  assert.equal(record.trajectory.filter(p=>p.ride).length,2);
  const stats=metrics(record.trajectory,1);
  assert.equal(stats.railDistance,1200);
  assert.equal(stats.railShare,100);
  assert.equal(stats.fastest,400);
  assert.equal(s.sql("SELECT count(*) n FROM rail_fixes").get()!.n,2);
});

test("express endpoints ignore switches and remain the planned pair after a mid-route exit",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  monitor.network({features:[...rail.features,
    {properties:{type:"station",id:"e",world,name:"西站"},geometry:{type:"Point",coordinates:[100,180]}}]});
  s.poll([point("Alice",0,100)]);
  const express={...train(145,100),express:true,routeNodeIds:["switch","a","b","s","e","switch2"],routeLineIds:["","red","contact","blue",""]};
  monitor.observe([express],t+1000);
  monitor.observe([{...express,head:{x:135,z:165}}],t+3000);
  monitor.observe([{...express,passengers:[]}],t+5000);
  const {last}=read(s).trips[0];
  assert.equal(rideLabel(last),"东站 → 西站");
  const report=railStats(s,t,t+5000);
  assert.equal(report.groups[0].label,"快速车 · 东站 → 西站");
  assert.equal(report.recent[0].destination,"X 135 · Z 165");
  assert.equal(last.end,"left");
  assert.equal(last.z,165);
  assert.equal(last.station,undefined);
  assert.equal(rideLabel({...last,express:undefined,origin:undefined,destination:undefined}),"乘车");
});

test("confirmed rides bypass even a certain tree prediction in replay, cached mileage and teleport heat",async ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  const run={id:"test",importance:[],trees:[50],tuning:{}} as unknown as TrainingRun;
  const rule={speed:30,threshold:30,model:{mode:"tree" as const,run}};
  s.poll([point("Alice",0,100)]);
  monitor.observe([{...train(200,100),speedKph:720}],t+500);
  monitor.observe([{...train(800,100),speedKph:720}],t+3500);
  s.poll([point("Alice",4000,900)]);
  assert.equal(s.find("Alice")?.totalDistanceTraveled,800);
  monitor.observe([train(920,100)],t+4300);
  monitor.observe([],t+4400);
  s.poll([point("Alice",9000,9000)]);
  for(const audience of ["visitor","admin","visitor"] as const){
    const data=trajectory(s,"Alice",{},rule,audience);
    assert.equal(data.sessions[0].distance,800);
    assert.equal(data.trajectory[1].jump,undefined);
    assert.equal(data.trajectory[1].analysis,undefined);
    assert.equal(data.trajectory[2].analysis?.score??data.trajectory[2].jump?.score,100);
    assert.equal(statistics(s,{},rule).players[0].totalDistanceTraveled,800);
    assert.equal(metrics(data.trajectory,rule).dist,800);
  }
  const jumps=await jumpEndpoints(s,rule,new AbortController().signal);
  assert.deepEqual(jumps[0].points,[900,100,9000,100]);
  const report=teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule);
  assert.equal(report.total.count,1);
  assert.equal(report.recent[0].meters,8100);
});

test("a faster player poll between two passenger samples uses the same run, even on a cached session",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  const rule={speed:20,threshold:30};
  s.poll([point("Alice",0,100)]);
  monitor.observe([{...train(200,100),speedKph:720}],t+500);
  s.poll([point("Alice",1000,300)]);
  s.poll([point("Alice",2000,500)]);
  const distance=()=>trajectory(s,"Alice",{},rule,"visitor").sessions[0].distance;
  assert.equal(distance(),200);
  monitor.observe([{...train(600,100),speedKph:720}],t+2500);
  assert.equal(distance(),400);
  assert.equal(distance(),400);
});

test("rail summaries match the clipped 3D replay across anchors, walking and separate runs",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  for(let i=0;i<18;i++){
    s.poll([{...point("Alice",i*5000,100+i*50),y:60+i*6}]);
    if(i>2 && i<12){monitor.observe([],t+i*5000+1000);continue}
    for(const dt of [500,2500,4000])
      monitor.observe([train(100+i*50+dt/100,100)],t+i*5000+dt);
  }
  const writes=s.db.prepare("SELECT total_changes() n").get()!.n;
  for(const [a,b] of [[0,90000],[1000,13500],[3500,73000],[26000,48000],[62000,67400],[85000,90000]]){
    const from=t+a,to=t+b;
    const raw=trajectory(s,"Alice",{sync:"1",timeRange:"custom",customStartTime:String(from),customEndTime:String(to)},1,"visitor");
    const {record,trips}=rideReplay({name:"Alice",...raw});
    const report=railStats(s,from,to);
    assert.equal(report.total.count,trips.length);
    assert.ok(Math.abs(report.total.meters-metrics(record.trajectory,50).railDistance)<.00001);
    assert.equal(report.total.ms,trips.reduce((n,r)=>n+r.last.time-r.start.time,0));
  }
  assert.equal(s.db.prepare("SELECT total_changes() n").get()!.n,writes);
});

test("a modest teleport after leaving a stationary train is not evidence of riding",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([point("Alice",0,100)]);
  for(const dt of [500,2500])monitor.observe([{...train(100,100),speedKph:0}],t+dt);
  monitor.observe([],t+3500);
  s.poll([point("Alice",5000,1000)]);
  const result=trajectory(s,"Alice",{},{speed:60,threshold:30},"visitor");
  assert.equal(result.trajectory[1].isTeleport,true);
  assert.equal(result.sessions[0].distance,0);
});
