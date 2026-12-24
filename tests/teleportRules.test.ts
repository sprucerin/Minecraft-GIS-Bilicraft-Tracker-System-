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

test("public replay preserves categories and colours across cache hits, with independent viewer cutoffs",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const rule={...standard,threshold:45,radius:1,catalog:gates,displacement:300,zones:[{...zone,minX:700,maxX:710}],back:1};
  for(const row of [p(0,0),p(1,100),p(2,700),p(3,800),p(4,700)])s.poll([{...row,name:"One"}]);
  const fresh=trajectory(s,"One",{},rule,"visitor");
  const rows=fresh.trajectory;
  assert.deepEqual(rows.slice(1).map(p=>p.jump?.kind),["gate","zone","zone","back"]);
  assert.deepEqual(trajectory(s,"One",{},rule,"visitor"),fresh);
  const admin=trajectory(s,"One",{},rule);
  assert.deepEqual(rows.map(p=>p.jump),admin.trajectory.map(({analysis:d})=>d && {kind:d.kind,score:d.score}));
  assert.ok(rows.every(p=>!p.analysis));
  const colors=(points:Point[])=>segments(points,world,rule,"",0,points.length,false,true)
    .map(f=>(f.getStyle() as Style).getStroke()!.getColor());
  assert.deepEqual(colors(rows),colors(admin.trajectory));
  const conservative={...rule,threshold:80},sensitive={...rule,threshold:30};
  const positions={x:50,z:-5};
  assert.equal(jumpIndex(rows,"One",conservative)(positions,1,0,Infinity).length,0);
  assert.equal(jumpIndex(rows,"One",sensitive)(positions,1,0,Infinity)[0].kind,"gate");
  assert.ok(metrics(rows,conservative).dist>metrics(rows,sensitive).dist);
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
  const zones=app.store.cfg.teleportZones;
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
