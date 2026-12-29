import test from "node:test";
import assert from "node:assert/strict";
import MultiLineString from "ol/geom/MultiLineString.js";
import Style from "ol/style/Style.js";
import { frame, metrics, playbackAxis, teleport, pathPoint, gpx } from "../src/utils/track.ts";
import { colorScale } from "../src/map/trackColors.ts";
import { playbackLayers, segments } from "../src/map/playback.ts";
import type { Point } from "../src/shared.ts";
import {replayProfile} from "../src/utils/replayProfile.ts";

const session = (a:number,b:number) => ({startTime:a,endTime:b,id:String(a),durationSeconds:(b-a)/1000,playerName:"test",world:"A",distance:0});
const point = (t:number,x:number,z:number,y=0):Point => ({timestamp:t,endTime:t,x,y,z,world:"A",sessionStart:0,repeatCount:0});

test("slider and animation remove only offline time, retaining short gaps within sessions", ()=>{
  const sessions = [{...session(98000,106000),endTime:null},session(1000,97000)];
  const all=playbackAxis(4000,102000,sessions,false);
  const online=playbackAxis(4000,102000,sessions,true);
  assert.equal(all.length,98000);
  assert.equal(all.online(97500),false);
  assert.equal(all.time(93500),97500);
  assert.equal(online.length,97000);
  assert.equal(online.time(93000),98000);
  assert.equal(online.offset(99000),94000);
  assert.equal(online.snap(97500),98000);
  assert.equal(online.time(online.length),102000);
  for(const t of [4000,67000,96500,98000,99121,102000]) assert.equal(online.time(online.offset(t)),t);
  const isolated=playbackAxis(0,400,[session(0,0),session(200,200),session(400,400)],true);
  assert.equal(isolated.time(1),200);
  assert.equal(isolated.time(2),400);
});

test("offline and idle skips are independent, with the same clock for seeking, playback and export",()=>{
  const sessions=[session(0,100000),session(140000,180000)];
  const trajectory=[point(0,0,0),{...point(10000,1,1),endTime:80000},point(100000,2,2),point(140000,3,3),point(180000,4,4)];
  const record={name:"test",trajectory,sessions};
  for(const offline of [false,true])for(const idle of [false,true]){
    const axis=playbackAxis(0,180000,sessions,offline,idle?[record]:undefined);
    assert.equal(axis.length,180000-(offline?40000:0)-(idle?70000:0));
    assert.equal(axis.time(15000),idle?85000:15000);
    assert.equal(axis.snap(30000),idle?80000:30000);
    assert.equal(axis.snap(120000),offline?140000:120000);
    assert.equal(axis.time(axis.offset(120000)),offline?140000:120000);
    assert.equal(axis.online(30000),true);
    assert.equal(axis.online(120000),false);
    for(const t of [0,9500,80000,88000,140000,160000,180000])assert.equal(axis.time(axis.offset(t)),t);
  }
  const onlyIdle=playbackAxis(20000,60000,sessions,true,[record]);
  assert.ok(onlyIdle.empty);
  assert.equal(onlyIdle.time(0),onlyIdle.time(onlyIdle.length));
  assert.equal(playbackAxis(10000,180000,sessions,true,[record]).time(0),80000);
  assert.equal(playbackAxis(0,80000,sessions,true,[record]).length,10000);
});

test("shared playback retains another player's activity and time without a position",()=>{
  const a={name:"a",sessions:[session(0,120000)],trajectory:[{...point(0,0,0),endTime:120000}]};
  const b={name:"b",sessions:[session(20000,110000)],trajectory:[point(25000,2,2),{...point(40000,5,5),endTime:100000}]};
  const axis=playbackAxis(0,120000,[...a.sessions,...b.sessions],false,[a,b]);
  assert.equal(axis.length,30000);
  assert.equal(axis.time(0),20000);
  assert.equal(axis.time(20000),100000);
  assert.equal(axis.time(axis.length),110000);
});

test("speed and altitude share the zoomed axis, preserve train speeds and break at jumps and missing fixes",()=>{
  const rows=[point(0,0,0,-10),point(10000,30,0,30),point(20000,9000,0,10),
    {...point(30000,9030,0,10),isBreak:true},point(40000,9040,0,10)];
  const axis=playbackAxis(0,40000,[],false);
  const graph=replayProfile(rows,50,axis,0,40000);
  assert.equal(graph.peak,5);
  assert.deepEqual(graph.segments.map(s=>[s.x0,s.x1,s.join]),[[0,.25,false],[.75,1,false]]);
  const zoom=replayProfile(rows,50,axis,2500,5000);
  assert.deepEqual([zoom.low,zoom.high],[0,20]);
  const train=[0,5000].map((time,i)=>({...point(time,i*50,0,40),
    ride:{time,x:i*50,z:0,kph:i?36:72,run:1,matched:true}}));
  assert.equal(replayProfile(train,50,axis,0,5000).peak,20);
  const sessions=[session(0,90000)];
  const trajectory=[point(0,0,0),{...point(10000,2,2),endTime:80000},point(90000,7,7)];
  const skipped=playbackAxis(0,90000,sessions,true,[{name:"test",trajectory,sessions}]);
  assert.deepEqual(replayProfile(trajectory,50,skipped,0,skipped.length).segments.map(s=>[s.x0,s.x1]),[[0,.5],[.5,1]]);
});

test("only speed breaks have a red dashed connector, including at a batch boundary", ()=>{
  const a=point(0,10,10), b=point(1000,100,10);
  assert.equal(teleport(a,b,50),true);
  assert.equal(teleport(a,b,100),false);
  for(const change of [{sessionStart:1000},{world:"B"},{isBreak:true}]) {
    const next={...b,...change};
    assert.equal(teleport(a,next,50),false);
    assert.deepEqual(segments([a,next],"A",50,"",1,2,true,true),[]);
  }
  assert.deepEqual(segments([a,b],"A",50,"",1,2,true,false),[]);
  const [jump] = segments([a,b],"A",50,"",1,2,true,true);
  assert.deepEqual((jump.getGeometry() as MultiLineString).getCoordinates(),[[[10,-10],[100,-10]]]);
  const style = jump.getStyle() as Style;
  assert.deepEqual(style.getStroke()?.getLineDash(),[7,6]);
  assert.match(String(style.getStroke()?.getColor()),/^#ff5252/);
  assert.equal(frame([a,b],500,50,true)?.teleport,true);
  assert.equal(metrics([a,b],50).dist,0);
  assert.equal(gpx([{rows:[a,b],name:"test"}],50).match(/<trkseg>/g)?.length,2);
});

test("history, teleport segments, trails and the cursor redraw during both zoom and drag",()=>{
  const rows=[point(0,10,10),point(1000,100,10)];
  const scale=colorScale(rows,"speed",metrics(rows,50));
  const path=playbackLayers({rows,name:"test",scale,speed:50,smooth:true,showTeleports:true,trail:"all",fade:true},"A");
  path.update(frame(rows,1000,50,true),1000);
  for(const layer of path.layers){
    assert.ok(layer.getUpdateWhileInteracting() && layer.getUpdateWhileAnimating());
    layer.getSource()?.dispose();
    layer.dispose();
  }
});

test("smooth preview and playback pass through observations without bending across a break", ()=>{
  const rows=[point(0,1,1),point(1000,4,5),point(2000,11,6),point(3000,12,3)];
  const linear=frame(rows,1500,50)!;
  const smooth=frame(rows,1500,50,true)!;
  assert.notEqual(smooth.x,linear.x);
  const [f]=segments(rows,"A",50,"",1,rows.length,true);
  const [coords]=(f.getGeometry() as MultiLineString).getCoordinates();
  assert.ok(coords.some(([x,y])=>Math.abs(x-smooth.x)<.01 && Math.abs(y+smooth.z)<.01));
  for(let i=0;i<rows.length-1;i++){
    const a=rows[i],b=rows[i+1];
    for(let n=0;n<=20;n++){
      const p=pathPoint(rows,i,n/20,50,true);
      assert.ok(p.x>=a.x-1e-8 && p.x<=b.x+1e-8);
      assert.ok(p.z>=Math.min(a.z,b.z)-1e-8 && p.z<=Math.max(a.z,b.z)+1e-8);
    }
  }
  rows[2].isBreak=true;
  assert.deepEqual(pathPoint(rows,0,.5,50,true),{x:2.5,z:3});
  assert.equal(frame(rows,1500,50,true)?.gap,true);
});

test("time, speed and altitude use the legend stops and exclude teleport speed", ()=>{
  const rows=[point(0,0,10,0),point(2000,6,10,8),point(3000,1000,10,4)];
  rows[0].endTime=1000;
  const stats=metrics(rows,50);
  assert.equal(stats.fastest,10);
  const speed=colorScale(rows,"speed",stats);
  assert.deepEqual(speed.segment(rows[0],rows[1]),[1,1]);
  const height=colorScale(rows,"height",stats);
  assert.deepEqual(height.segment(rows[1],rows[2]),[1,.5]);
  for(const scale of [speed,height]) assert.deepEqual([0,.5,1].map(scale.color),["#ff4848","#ffe059","#89ddff"]);
  const time=colorScale(rows,"time",stats);
  assert.equal(time.color(0),"#58268d");
  assert.equal(time.color(1),"#fff76b");
  assert.equal(new Set(Array.from({length:97},(_,i)=>time.color(i/96))).size,97);
});

import {events,routeIndex,inWorld,atTime,togglePlayer,playerColors} from "../src/utils/replay.ts";
import {groupLayers} from "../src/map/playback.ts";
import {weekly,personalSteps} from "../src/utils/weekly.ts";

test("route hits separate repeated crossings and interpolate distance and altitude without joining teleports",()=>{
  const points=[point(0,-10,0),point(1000,10,0,10),point(2000,0,-10),point(3000,0,10),point(4000,100,10)];
  const hits=routeIndex(points,"a",50,false);
  const visits=hits({x:0,z:0},1,0,4000);
  assert.deepEqual(visits.map(v=>v.time),[500,2500]);
  assert.equal(visits[0].y,5);
  assert.equal(visits[0].distance,Math.hypot(10,5));
  assert.equal(hits({x:50,z:10},1,0,4000).length,0);
  assert.equal(hits({x:0,z:0},1,1000,3000).length,1);
});
test("multiplayer cursors hide outside recorded times, distinguish worlds and use one wall clock",()=>{
  const rows=[point(500,1,1),point(1500,2,2),{...point(2000,1,2),world:"B"},point(2200,3,3),point(2400,500,500)];
  const rec={trajectory:rows,name:"test",sessions:[session(0,2500)]};
  assert.deepEqual(events(rec,50).filter(e=>e.kind==="world"||e.kind==="jump").map(e=>e.kind),["world","world","jump"]);
  const a=inWorld(rows,"A");
  assert.ok(a[2].isBreak);
  assert.equal(atTime(a,100,50,false),null);
  assert.equal(atTime(a,2500,50,false),null);
  assert.equal(atTime(a,2000,50,false)?.gap,true);
  const opts={name:"one",rows:a,speed:50,scale:colorScale(a,"speed",metrics(a,50)),smooth:false,showTeleports:false,fade:true};
  const group=groupLayers([{...opts,trail:"30"},{...opts,name:"two",trail:"position"}],"A");
  group.update([atTime(a,1000,50,false),null],1000);
  assert.equal(group.layers.at(-1)?.getVisible(),false);
  assert.equal(group.layers.at(-2)?.getVisible(),true);
  assert.equal(group.hits({x:1,z:1},.1).length,1);
  group.update([null,null],40000);
  assert.equal(group.hits({x:1,z:1},.1).length,0);
  assert.equal(group.layers[4].getSource()!.getFeatures().length,0);
  group.layers.forEach(l=>{l.getSource()!.dispose();l.dispose()});
});
test("weekly averages weight partial hours, folds and skipped hours in viewer time",()=>{
  const saved=process.env.TZ;
  try {
    process.env.TZ="Europe/Berlin";
    const a=Date.parse("2026-10-25T00:00Z");
    const cells=weekly([[a,2],[a+3600000,4]],a,a+7200000);
    assert.equal(cells[6*24+2],3);
    const b=Date.parse("2026-03-29T00:00Z");
    assert.equal(weekly([[b,1]],b,b+7200000)[6*24+2],null);
    const steps=personalSteps([session(b,b+900000),session(b+300000,b+600000)]);
    assert.equal(weekly(steps,b,b+1800000)[6*24+1],.5);
  } finally { if(saved===undefined)delete process.env.TZ;else process.env.TZ=saved }
});

test("players have equal roles and keep distinct colours as the selection changes",()=>{
  const roster=["a","b","c","d","e"].reduce(togglePlayer,[] as ReturnType<typeof togglePlayer>);
  assert.deepEqual(roster.map(p=>p.tint),playerColors);
  assert.equal(togglePlayer(roster,"f"),roster);
  const remaining=togglePlayer(roster,"a");
  assert.deepEqual(remaining,roster.slice(1));
  assert.equal(togglePlayer(remaining,"f").at(-1)?.tint,roster[0].tint);
  assert.deepEqual(togglePlayer(togglePlayer([],"a"),"a"),[]);
});

test("player colours override every gradient on played and future legs, and GPX keeps separate tracks",()=>{
  const rows=[point(1000,1,1),point(2000,3,7,5),point(3000,6,9,10)];
  const stats=metrics(rows,50);
  for(const mode of ["speed","time","height"] as const){
    const tint=playerColors[1];
    const scale=colorScale(rows,mode,stats,tint);
    assert.equal(scale.color(0),tint);
    assert.equal(scale.color(1),tint);
    const path=playbackLayers({rows,scale,name:"b",speed:50,trail:"all",fade:true,smooth:true,showTeleports:false},"A");
    path.update(atTime(rows,2000,50,true),2000);
    for(const i of [0,2]){
      const feature=path.layers[i].getSource()!.getFeatures().find(f=>f.getGeometry() instanceof MultiLineString)!;
      assert.equal((feature.getStyle() as Style).getStroke()?.getColor(),i===0?tint+"66":tint);
    }
    path.layers.forEach(l=>{l.getSource()!.dispose();l.dispose()});
  }
  const xml=gpx([{name:"a",rows},{name:"b&c",rows:rows.slice(1)},{name:"empty",rows:[]}],50);
  assert.equal(xml.match(/<trk>/g)?.length,2);
  assert.match(xml,/<name>a<\/name>.*<\/trk><trk><name>b&amp;c<\/name>/);
  assert.equal(xml.match(/<trkpt /g)?.length,5);
});
