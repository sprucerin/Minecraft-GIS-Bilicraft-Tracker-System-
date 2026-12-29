import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {once} from "node:events";
import {join} from "node:path";
import {tmpdir} from "node:os";
import type Style from "ol/style/Style.js";
import {type Point,distance} from "../src/shared.ts";
import {jumpColors,type AnalysisRule,type TeleportZone,type ScoreDetail} from "../src/travel.ts";
import {scoreStream} from "../server/travelScore.ts";
import {metrics,gpx,frame} from "../src/utils/track.ts";
import {events,jumpIndex} from "../src/utils/replay.ts";
import {segments,playbackLayers} from "../src/map/playback.ts";
import {colorScale} from "../src/map/trackColors.ts";
import {statistics,trajectory} from "../server/queries.ts";
import {jumpEndpoints} from "../server/statistics.ts";
import {teleportStats} from "../server/travelStats.ts";
import {networkLayout} from "../src/utils/teleportGraph.ts";
import {playbackRules} from "../server/web/playback.ts";
import {Remote} from "../server/remote.ts";
import type {TrainingRun} from "../src/learning.ts";
import {endpointPositions} from "../src/utils/jumpEndpoints.ts";
import {personalActivity,serverActivity} from "../server/activity.ts";
import {createApp} from "../server/app.ts";
import {Store} from "../server/store.ts";
import {restore} from "../server/backup.ts";

const world="Paralon",start=Date.UTC(2026,1,1,23,59,58);
function p(i:number,x:number,y=64,z=-5):Point{
  const time=start+i*1000;
  return {x,y,z,world,timestamp:time,endTime:time,repeatCount:0,sessionStart:start};
}
const zone:TeleportZone={world,id:"z1",name:"车站",minX:100,maxX:110,minZ:-10,maxZ:-5};
const gates={id:"g",worlds:{Paralon:[{x:0,z:-5}]}};
const standard={threshold:60,speed:60};
function scored(rows:Point[],options:Partial<AnalysisRule>={}){
  const results:ScoreDetail[]=[];
  const stream=scoreStream({...standard,...options},(_,d)=>results.push(d));
  for(let i=1;i<rows.length;i++){
    const a=rows[i-1],b=rows[i];
    stream.add({a,b,time:b.timestamp,world:b.world,ms:b.timestamp-a.endTime,meters:distance(a,b)},
      !!b.isBreak || a.world!==b.world || a.sessionStart!==b.sessionStart);
  }
  stream.finish();
  return results;
}

test("identical timestamps do not turn tiny jitter into a jump or hide a huge displacement",()=>{
  const a=p(0,0);
  assert.equal(scored([a,p(0,1)])[0].score,0);
  assert.ok(scored([a,p(0,500)])[0].score>=80);
  const approach=[p(0,0),p(1,3),p(2,103),p(3,106)];
  const turn=[...approach.slice(0,3),p(3,100)];
  assert.equal(scored(approach)[1].turn,0);
  assert.ok(scored(turn)[1].turn>7);
  assert.ok(scored(turn)[1].score>scored(approach)[1].score);
});

test("soft evidence also detects a sub-reference jump, with capped correlated clues",()=>{
  const rows=[p(0,0),p(1,55),p(2,59)];
  const catalog={id:"two",worlds:{Paralon:[{x:0,z:-5},{x:55,z:-5}]}};
  const both=scored(rows,{radius:5,catalog})[0];
  const one=scored(rows,{radius:5,catalog:gates})[0];
  const same=scored(rows,{radius:100,catalog:gates})[0];
  assert.ok(both.score>=60 && both.speed<17 && both.gate>one.gate && one.gate>same.gate);
  assert.equal(both.kind,"gate");
  assert.equal(same.sameGate,true);
  assert.equal(scored(rows,{radius:5,catalog:{id:"x",worlds:{}}})[0].gateMissing,true);
  const target={...zone,minX:55,maxX:60};
  const all=scored(rows,{radius:5,catalog,zones:[target],displacement:55})[0];
  assert.equal(all.displacement,4);
  assert.equal(all.zoneTo,target.name);
  assert.equal(all.mechanism,Math.min(44,all.gate+.15*all.zone));
  assert.equal(scored(rows,{zones:[{...target,world:"HyperionVoid"}]})[0].zone,0);
  assert.equal(scored([p(0,0),p(1,200)],{zones:[zone]})[0].zone,0);
  assert.equal(scored([p(0,0),p(1,0,164)],{displacement:100})[0].displacement,4);
});

test("overlapping zones yield to weaker star gates without changing scores, including cached visitor reads",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const catalog={id:"nearby",worlds:{Paralon:[{x:109,z:-5,name:"西门"},{x:891,z:-5,name:"东门"}]}};
  const zones=[zone,{...zone,id:"z2",name:"枢纽",minX:890,maxX:910}];
  const rule={...standard,radius:10,catalog,zones};
  const rows=[p(0,100),p(1,900),p(2,100)];
  for(const row of rows)s.poll([{...row,name:"One"}]);
  const summary=teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule);
  const admin=trajectory(s,"One",{},rule);
  const hit=admin.trajectory[1].analysis!;
  assert.ok(hit.gate>0 && hit.gate<hit.zone);
  assert.equal(hit.kind,"gate");
  assert.equal(hit.route,"西门 → 东门");
  assert.equal(admin.trajectory[2].analysis?.route,"东门 → 西门");
  assert.equal(scored(rows,{...rule,back:12})[1].kind,"gate");
  const shared=trajectory(s,"One",{},rule,"visitor");
  assert.deepEqual(shared.trajectory[1].jump,{kind:"gate",score:hit.score,route:hit.route});
  assert.deepEqual(events({...shared,name:"One"},rule).filter(e=>e.kind==="jump").map(e=>e.route),["西门 → 东门","东门 → 西门"]);
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule),summary);
  assert.deepEqual(summary.network.links,[{a:0,b:1,forward:1,reverse:1}]);
  assert.deepEqual(summary.recent.map(e=>[e.kind,e.origin,e.destination]),[["gate","东门","西门"],["gate","西门","东门"]]);
  const onlyZones={...rule,radius:0};
  const publicZone=trajectory(s,"One",{},onlyZones,"visitor").trajectory[1].jump!;
  assert.equal(publicZone.kind,"zone");
  assert.equal(publicZone.route,"车站 → 枢纽");
  const zoned=teleportStats(s,start+1000,start+1000,onlyZones);
  assert.equal(zoned.recent[0].origin,"车站");
  assert.equal(zoned.recent[0].destination,"枢纽");
  assert.deepEqual(zoned.network.links,[{a:0,b:1,forward:1,reverse:0}]);
  assert.ok(!JSON.stringify(zoned).includes("minX"));
  assert.ok(!JSON.stringify(zoned).includes("西门"));
  assert.equal(scored(rows,{...rule,radius:1000,catalog:{id:"same",worlds:{Paralon:[catalog.worlds.Paralon[0]]}}})[0].kind,"zone");
});

test("the network combines same-name gates and zones per world without counting a zone as a gate site",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const locations=[{x:0,z:-5,name:"西门"},{x:1000,z:-5,name:"港口"},{x:4000,z:-5,name:"西门"}];
  const rule={...standard,radius:5,catalog:{id:"twins",worlds:{Paralon:locations,HyperionVoid:locations}},
    zones:[{...zone,name:"西门",minX:4990,maxX:5010}]};
  for(const [i,x] of [0,1000,4000,0,1000,5000,0,1000].entries()){
    s.poll([{...p(i,x),name:"A",world:i<6?world:"HyperionVoid"}]);
  }
  const report=teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule);
  assert.equal(report.total.count,6);
  assert.equal(report.recent.length,6);
  assert.equal(report.network.places.length,4);
  const graph=networkLayout(report.network,world);
  assert.equal(graph.trips,5);
  assert.equal(graph.nodes.length,2);
  const gate=graph.nodes.find(n=>n.place.kind==="gate" && n.place.name==="西门")!;
  assert.equal(gate.place.gateCount,2);
  assert.equal(gate.place.x,2000);
  assert.equal(gate.arrivals,3);
  assert.equal(gate.departures,3);
  const pair=graph.links.find(e=>e.source===gate && e.target!==gate)!;
  assert.equal(pair.forward,2);
  assert.equal(pair.reverse,2);
  assert.equal(pair.meters,2000);
  assert.equal(graph.links.find(e=>e.source===gate && e.target===gate)?.forward,1);
  const other=networkLayout(report.network,"HyperionVoid");
  assert.equal(other.trips,1);
  assert.equal(other.nodes.length,2);
  assert.equal(other.links[0].meters,1000);
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule),report);
  assert.equal(locations[0].x,0);
});

test("zone-only hits inherit gate names and colours without altering evidence, scores or unrelated zones",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const catalog={id:"aliases",worlds:{Paralon:[{x:0,z:-5,name:"西门"},{x:1200,z:-5,name:"码头"}],
    HyperionVoid:[{x:1800,z:-5,name:"东门"}]}};
  const zones=[{...zone,name:"西门"},{...zone,id:"b",name:"码头",minX:1000,maxX:1010},
    {...zone,id:"c",name:"东门",minX:1800,maxX:1810}];
  const rule={...standard,zones,radius:5,catalog};
  const rows=[100,1000,100,1800,2600].map((x,i)=>p(i,x));
  for(const row of rows)s.poll([{...row,name:"One"}]);
  const raw=scored(rows,{...rule,catalog:undefined});
  const scores=scored(rows,rule);
  assert.deepEqual(scores.map(d=>d.score),raw.map(d=>d.score));
  assert.deepEqual(scores.map(d=>d.gate),[0,0,0,0]);
  assert.deepEqual(scores.map(d=>d.kind),["gate","gate","gate","zone"]);
  const report=teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule);
  assert.deepEqual(report.groups.map(g=>[g.kind,g.count]),[["gate",3],["zone",1]]);
  assert.deepEqual(report.network.places.map(v=>[v.name,v.kind,v.x]),[["西门","gate",0],["码头","gate",1200],["东门","zone",1805]]);
  assert.deepEqual(report.network.links,[{a:0,b:1,forward:1,reverse:1},{a:0,b:2,forward:1,reverse:0}]);
  assert.deepEqual(report.recent.map(e=>e.origin+" → "+e.destination),["东门 → X 2600 · Z -5","西门 → 东门","码头 → 西门","西门 → 码头"]);
  for(const audience of ["visitor","admin"] as const){
    const points=trajectory(s,"One",{},rule,audience).trajectory;
    const first=points[1].jump??points[1].analysis;
    assert.equal(first?.kind,"gate");
    assert.equal(first?.route,"西门 → 码头");
    const colors=segments(points,world,rule,"",0,points.length,false,true)
      .map(f=>(f.getStyle() as Style).getStroke()!.getColor());
    assert.ok(colors.some(c=>String(c).startsWith(jumpColors.gate)));
    assert.equal(jumpIndex(points,"One",rule)({x:550,z:-5},2,0,start+1000)[0].kind,"gate");
  }
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule),report);
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,{...rule,radius:0}),report);
  const renamed=zones.map(z=>({...z,name:"新"+z.name}));
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,{...rule,zones:renamed}).groups.map(g=>g.kind),["zone"]);
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,{...rule,catalog:undefined}).groups.map(g=>g.kind),["zone"]);
});

test("visitor models resolve gate aliases from the shared catalogue even with a zero radius",async t=>{
  const s=new Store(":memory:"),remote=new Remote();
  t.after(()=>{s.db.close();remote.close()});
  const requests=t.mock.method(remote,"json",async (url:string)=>({sets:{stargates:{markers:
    url.includes("Paralon")?{a:{label:"车站",x:42,z:-5}}:{}}}}));
  s.configure({...s.cfg,targetUrl:"http://localhost/",teleportZones:[zone]});
  for(const row of [p(0,100),p(1,900)])s.poll([{...row,name:"One"}]);
  const report={count:0,tp:0,tn:0,fp:0,fn:0,accuracy:0,precision:0,recall:0,f1:0,ap:null,distanceError:0,objective:0,errors:[]};
  const result={threshold:60,validation:report,test:report};
  const run:TrainingRun={id:"zone-profile",date:start,count:0,train:0,groups:0,missing:0,winner:"tree",
    profile:{speed:60,threshold:60,radius:0,zones:true,back:0,displacement:null},
    results:{tree:result,tuned:result,manual:result},importance:[],trees:[8],
    tuning:{speed:1,displacement:1,spike:1,turn:1,gate:1,zone:1,back:1,continuous:1,
      velocity:60,distance:null,radius:0,halfLife:1800}};
  for(const mode of ["tree","tuned"] as const){
    const active={mode,run};
    const reader=playbackRules(s,()=>active,remote);
    const rule=await reader.read();
    assert.equal(rule.radius,0);
    const score=trajectory(s,"One",{},{...rule,catalog:undefined}).trajectory[1].analysis!.score;
    const record=trajectory(s,"One",{},rule,"visitor").trajectory[1];
    assert.deepEqual(record.jump,{score,kind:"gate",route:"车站 → X 900 · Z -5"});
    assert.equal(teleportStats(s,0,Number.MAX_SAFE_INTEGER,await reader.read()).groups[0].kind,"gate");
  }
  assert.equal(requests.mock.callCount(),4);
});

test("/back compares multiple candidates with recency, 3D distance and independent history",()=>{
  const rows=[p(0,10),p(1,500),p(2,1000),p(3,10,67,-1)];
  const ret=scored(rows,{back:10})[2];
  assert.equal(ret.match?.rank,2);
  assert.equal(ret.match?.meters,5);
  assert.equal(ret.kind,"back");
  assert.equal(scored(rows,{back:5})[2].back,0);
  assert.equal(scored(rows.slice(2),{back:10})[0].back,0);
  for(const z of [{...rows[2],isBreak:true},{...rows[2],sessionStart:0},{...rows[2],world:"HyperionVoid"}]){
    const end={...rows[3],world:z.world,sessionStart:z.sessionStart};
    assert.equal(scored([...rows.slice(0,2),z,end],{back:10})[2].back,0);
  }
  const quick=scored([p(0,0),p(1,100),p(2,0)],{back:5});
  const slow=scored([p(0,0),{...p(1,100),endTime:start+1801000},p(1802,0)],{back:5});
  assert.ok(quick[0].score<60 && quick[1].back>0);
  assert.ok(Math.abs(slow[1].back*2-quick[1].back)<.001);
  assert.equal(scored(rows,{back:10,threshold:80})[2].score,ret.score);
});

test("same score for replay, sessions, daily totals and clipped queries across midnight",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(const row of [p(0,10),p(1,410),p(2,500),p(3,10)])s.poll([{...row,name:"One"}]);
  const filter={timeRange:"custom",customStartTime:String(start+2000),customEndTime:String(start+3000)};
  const rule={...standard,back:10};
  const clip=trajectory(s,"One",filter,rule),full=trajectory(s,"One",{},rule);
  assert.equal(clip.trajectory[1].analysis?.match?.rank,2);
  assert.deepEqual(clip.trajectory[1].analysis,full.trajectory[3].analysis);
  assert.equal(metrics(clip.trajectory,rule).dist,0);
  assert.equal(statistics(s,filter,rule).players[0].totalDistanceTraveled,90);
  assert.equal(personalActivity(s,"One",start+2000,start+3000,"UTC",rule).sessions[0].distance,90);
  assert.equal(serverActivity(s,start+2000,start+3000,"UTC",rule).days[0].distance,90);
  assert.equal(metrics(full.trajectory,rule).dist,90);
  assert.equal(statistics(s,{},rule).players[0].totalDistanceTraveled,90);
  assert.deepEqual(serverActivity(s,start,start+3000,"UTC",rule).days.map(d=>d.distance),[0,90]);
  assert.equal(frame(full.trajectory,start+2500,rule)?.teleport,true);
  assert.equal(events({...full,name:"One"},rule).filter(e=>e.kind==="jump").length,2);
  assert.equal(gpx([{name:"One",rows:full.trajectory}],rule).match(/<trkseg>/g)?.length,3);
  assert.equal(s.find("One")!.totalDistanceTraveled,0);
  assert.ok(trajectory(s,"One",{}).trajectory.every(p=>!p.analysis));
});

test("dashes have evidence colours and opacity bands, hit-testing respects trail and sensitivity",()=>{
  const rows=[p(0,0),p(1,100),p(2,700),p(3,800),p(4,700)];
  const rule={...standard,threshold:45,radius:1,catalog:gates,displacement:300,zones:[{...zone,minX:700,maxX:710}],back:1};
  scored(rows,rule).forEach((d,i)=>rows[i+1].analysis=d);
  const styles=segments(rows,world,rule,"",0,rows.length,false,true).map(f=>(f.getStyle() as Style).getStroke()!);
  assert.deepEqual(styles.map(s=>s.getColor()),[jumpColors.gate+"5f",jumpColors.zone+"88",jumpColors.zone+"5f",jumpColors.back+"74"]);
  assert.ok(styles.every(s=>s.getLineDash()));
  const hit=jumpIndex(rows,"A",rule);
  assert.equal(hit({x:50,z:-4},2,0,Infinity)[0].kind,"gate");
  assert.equal(hit({x:50,z:-4},2,0,start+500).length,0);
  assert.equal(jumpIndex(rows,"A",{...rule,threshold:80})({x:50,z:-4},2,0,Infinity).length,0);
  const scale=colorScale(rows,"time",metrics(rows,rule));
  for(const showTeleports of [true,false]){
    const path=playbackLayers({rows,name:"A",speed:rule,scale,smooth:false,showTeleports,trail:"past",fade:false},world);
    path.update(frame(rows,start+1000,rule),start+1000);
    assert.equal(path.jumps({x:50,z:-5},2).length,Number(showTeleports));
    assert.equal(path.jumps({x:300,z:-5},2).length,0);
    path.layers.forEach(l=>{l.getSource()!.dispose();l.dispose()});
  }
});

test("public replay preserves categories and colours across cache hits, with only accepted public events",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const rule={...standard,threshold:45,radius:1,catalog:gates,displacement:300,zones:[{...zone,minX:700,maxX:710}],back:1};
  for(const row of [p(0,0),p(1,100),p(2,700),p(3,800),p(4,700)])s.poll([{...row,name:"One"}]);
  const fresh=trajectory(s,"One",{},rule,"visitor");
  const rows=fresh.trajectory;
  assert.deepEqual(rows.slice(1).map(p=>p.jump?.kind),["gate","zone","zone","back"]);
  assert.deepEqual(trajectory(s,"One",{},rule,"visitor"),fresh);
  const admin=trajectory(s,"One",{},rule);
  assert.deepEqual(rows.map(p=>p.jump),admin.trajectory.map(({analysis:d})=>d && {kind:d.kind,score:d.score,...(d.route?{route:d.route}:{})}));
  assert.equal(rows[2].jump?.route,"X 100 · Z -5 → 车站");
  assert.equal(rows[3].jump?.route,"车站 → X 800 · Z -5");
  assert.ok(rows.every(p=>!p.analysis));
  const colors=(points:Point[])=>segments(points,world,rule,"",0,points.length,false,true)
    .map(f=>(f.getStyle() as Style).getStroke()!.getColor());
  assert.deepEqual(colors(rows),colors(admin.trajectory));
  const conservative={...rule,threshold:80},sensitive={...rule,threshold:30};
  const positions={x:50,z:-5};
  assert.equal(jumpIndex(rows,"One",conservative)(positions,1,0,Infinity).length,1);
  assert.equal(jumpIndex(rows,"One",sensitive)(positions,1,0,Infinity)[0].kind,"gate");
  assert.equal(metrics(rows,conservative).dist,metrics(rows,sensitive).dist);
  const strict=trajectory(s,"One",{},conservative,"visitor").trajectory;
  assert.equal(strict[1].jump,undefined);
  assert.equal(jumpIndex(strict,"One",sensitive)(positions,1,0,Infinity).length,0);
  assert.ok(metrics(admin.trajectory,conservative).dist>metrics(admin.trajectory,sensitive).dist);
  const report=teleportStats(s,0,Number.MAX_SAFE_INTEGER,rule);
  assert.equal(report.total.count,4);
  assert.equal(report.total.meters,900);
  assert.deepEqual(report.groups.map(g=>[g.kind,g.count]),[["gate",1],["zone",2],["back",1]]);
  assert.ok(teleportStats(s,0,Number.MAX_SAFE_INTEGER,conservative).total.count<4);
  assert.deepEqual(trajectory(s,"One",{},rule,"visitor"),fresh);
  assert.deepEqual(trajectory(s,"One",{timeRange:"custom",customStartTime:String(start+1000),
    customEndTime:String(start+3000)},rule,"visitor").trajectory.map(p=>p.jump),[undefined,rows[2].jump,rows[3].jump]);
});

test("zone heat shows only accepted endpoints across both worlds, including repeated destinations and cached scores",async t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const signal=new AbortController().signal;
  const read=(rule:AnalysisRule=standard)=>jumpEndpoints(s,rule,signal);
  assert.deepEqual(await read(),[]);
  const voidWorld="HyperionVoid";
  for(const row of [p(0,100),p(1,105),p(2,5100),{...p(3,1800),isBreak:true},p(4,5100),
    {...p(5,3000,64,200),world:voidWorld},{...p(6,5000,64,400),world:voidWorld}]){
    s.poll([{name:"One",...row}]);
  }
  s.poll([]);
  s.poll([{name:"One",...p(7,9500)}]);
  for(const row of [p(8,100),p(9,3400)])s.poll([{name:"Blocked",...row}]);
  s.cfg.blacklist=["blocked"];
  const before=s.db.prepare("SELECT total_changes() n").get()!.n;
  const summary=teleportStats(s,0,Number.MAX_SAFE_INTEGER,standard);
  assert.equal(summary.total.count,3);
  assert.deepEqual(summary.network,{places:[],links:[]});
  assert.deepEqual(summary.players.map(p=>p.label),["One"]);
  assert.deepEqual(summary.recent.map(p=>p.world),[voidWorld,world,world]);
  assert.equal(teleportStats(s,start+2000,start+2000,standard).total.meters,4995);
  assert.deepEqual(teleportStats(s,0,Number.MAX_SAFE_INTEGER,standard),summary);
  const groups=await read();
  assert.deepEqual(await read(),groups);
  const local=groups.filter(g=>g.world===world);
  assert.deepEqual(local,[{name:"One",world,points:[105,-5,5100,-5,1800,-5,5100,-5]}]);
  assert.deepEqual(groups.filter(g=>g.world===voidWorld),[{name:"One",world:voidWorld,points:[3000,200,5000,400]}]);
  assert.deepEqual(Array.from(endpointPositions(local,"both")),local[0].points);
  assert.deepEqual(Array.from(endpointPositions(local,"from")),[105,-5,1800,-5]);
  assert.deepEqual(Array.from(endpointPositions(local,"to")),[5100,-5,5100,-5]);
  assert.deepEqual(await read({...standard,speed:30000}),[]);
  assert.equal(s.db.prepare("SELECT total_changes() n").get()!.n,before);
  await assert.rejects(jumpEndpoints(s,standard,AbortSignal.abort()),{name:"AbortError"});
});

test("recent teleports are bounded and sorted by arrival while totals include the entire interval",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  for(let i=0;i<41;i++)s.poll(["One","Two"].map(name=>({...p(i,100+8000*(i%2)),name})));
  const report=teleportStats(s,0,Number.MAX_SAFE_INTEGER,{...standard,threshold:30,
    zones:[zone],radius:5,catalog:{id:"east",worlds:{Paralon:[{x:8100,z:-5,name:"东门"}]}}});
  assert.ok(report.total.count>30);
  assert.equal(report.recent.length,30);
  assert.deepEqual(report.network.places.map(p=>p.kind),["zone","gate"]);
  assert.deepEqual(report.network.links,[{a:0,b:1,forward:40,reverse:40}]);
  assert.ok(report.recent.every((e,i)=>!i || report.recent[i-1].end>=e.end));
  assert.equal(report.players.reduce((n,p)=>n+p.count,0),report.total.count);
});

test("zones persist in every JSON scope, survive reload and older files, and affect only analysis",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-zones-"));
  const app=createApp(dir);
  const copy=new Store(":memory:");
  const server=app.app.listen(0,"127.0.0.1");
  t.after(()=>{server.close();app.close();copy.db.close();rmSync(dir,{recursive:true,force:true})});
  await once(server,"listening");
  const info=server.address();
  if(!info || typeof info==="string")throw Error();
  const api="http://127.0.0.1:"+info.port+"/api/";
  const post=(path:string,data:unknown)=>fetch(api+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  for(const row of [p(0,0),p(1,100),p(2,200),p(3,400)])app.store.poll([{...row,name:"A"}]);
  for(const w of ["Paralon","HyperionVoid"]){
    assert.ok((await post("teleport-zones",{action:"add",zone:{...zone,world:w}})).ok);
  }
  const before=app.store.cfg.teleportZones;
  const rename={action:"rename",id:before[0].id,previousName:before[0].name,name:"  西站  "};
  const report=async()=>await (await fetch(api+"statistics/teleports?teleportSpeed=60&threshold=36&zones=1")).json();
  assert.ok((await report()).recent.some((e:{destination:string})=>e.destination==="车站"));
  const version=app.store.settingsRevision;
  for(const change of [{name:"  "},{name:"A\nB"},{id:"absent"},{previousName:"已修改"}]){
    assert.equal((await post("teleport-zones",{...rename,...change})).status,400);
  }
  assert.equal(app.store.settingsRevision,version);
  assert.ok((await post("teleport-zones",{...rename,minX:1,world:"HyperionVoid"})).ok);
  const zones=app.store.cfg.teleportZones;
  assert.deepEqual(zones,[{...before[0],name:"西站"},before[1]]);
  assert.equal(app.store.settingsRevision,version+1);
  assert.ok((await report()).recent.some((e:{destination:string})=>e.destination==="西站"));
  assert.equal((await post("teleport-zones",rename)).status,400);
  assert.equal(zones.length,2);
  assert.equal((await post("teleport-zones",{action:"add",zone:{...zone,maxX:99}})).status,400);
  const stats=async (q:string)=>(await (await fetch(api+"statistics?teleportSpeed=60&threshold=36&"+q)).json()).players[0];
  assert.equal((await stats("zones=1")).totalDistanceTraveled,100);
  const heat=async (threshold:number)=>(await (await fetch(api+"heatmap/teleports?teleportSpeed=60&zones=1&threshold="+threshold)).json());
  assert.equal((await fetch(api+"heatmap/teleports")).status,400);
  assert.deepEqual((await heat(36))[0].points,[0,-5,100,-5,200,-5,400,-5]);
  assert.deepEqual(await heat(80),[]);
  assert.equal((await stats("displacement=100")).totalDistanceTraveled,200);
  assert.equal((await stats("zones=1&displacement=100")).totalDistanceTraveled,0);
  assert.equal((await stats("back=5")).totalDistanceTraveled,200);
  assert.equal((await fetch(api+"statistics?teleportSpeed=60&back=-1")).status,400);
  assert.ok((await post("settings",{teleportZones:[]})).ok);
  assert.deepEqual(app.store.cfg.teleportZones,zones);
  for(const reason of ["manual","auto"] as const){
    const file=await app.backups.save(reason);
    const data=JSON.parse(readFileSync(join(dir,"backups",reason==="auto"?"auto":"",file),"utf8"));
    assert.deepEqual(data.settings.teleportZones,zones);
  }
  const filtered=await (await fetch(api+"export/json?player=A&timeRange=custom&customStartTime="+start+"&customEndTime="+(start+1000))).json();
  assert.deepEqual(filtered.settings.teleportZones,zones);
  restore(copy,filtered);
  assert.deepEqual(copy.cfg.teleportZones,zones);
  filtered.settings.teleportZones=[zones[0],zones[0]];
  assert.throws(()=>restore(copy,filtered),/传送区/);
  assert.deepEqual(copy.cfg.teleportZones,zones);
  delete filtered.settings.teleportZones;
  restore(copy,filtered);
  assert.deepEqual(copy.cfg.teleportZones,zones);
  assert.ok((await post("teleport-zones",{action:"remove",id:zones[0].id})).ok);
  assert.deepEqual(app.store.cfg.teleportZones,[zones[1]]);
  assert.equal((await stats("zones=1")).totalDistanceTraveled,200);
  assert.deepEqual((await heat(36))[0].points,[200,-5,400,-5]);
  assert.equal(app.store.pointCount,4);
  assert.equal(app.store.find("A")!.totalDistanceTraveled,0);
});
