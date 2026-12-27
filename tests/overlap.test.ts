import test from "node:test";
import assert from "node:assert/strict";
import type Style from "ol/style/Style.js";
import type Circle from "ol/style/Circle.js";
import {overlap,overlapColor} from "../src/map/overlap.ts";
import {readRailway} from "../src/map/railway.ts";
import {paintTracks,railLayers,setStations,setTracks} from "../src/map/railLayers.ts";
import {sceneTracks,type ReplayStyle} from "../src/map/replayScene.ts";
import {playbackLayers} from "../src/map/playback.ts";
import {frame} from "../src/utils/track.ts";

const world="Paralon";
const rail=readRailway([
  {properties:{world,lineId:"track"},geometry:{type:"LineString",coordinates:[[-30,-20],[100,-20]]}},
  {properties:{world,type:"station",name:"A",lineIds:["track"]},geometry:{type:"Point",coordinates:[-10,-20]}},
  {properties:{world:"HyperionVoid",lineId:"elsewhere"},geometry:{type:"LineString",coordinates:[[-30,-14],[100,-14]]}}
],world);
const p=(time:number,z:number,isBreak=false)=>({timestamp:time,endTime:time,world,x:-10,y:100,z,sessionStart:0,repeatCount:0,isBreak});

test("horizontal nearest segment, recent history and discontinuities",()=>{
  assert.equal(overlap(rail,[p(0,-20)],0,50,false),100);
  assert.equal(overlap(rail,[p(0,-14)],0,50,false),50);
  assert.equal(overlap(rail,[p(0,-8)],0,50,false),0);
  // Both samples are perpendicular, including the first point on the rail.
  assert.equal(overlap(rail,[p(0,-20),p(1000,-8)],1000,50,false),0);
  const turn=[{...p(0,-20),x:-16},p(1000,-20),p(2000,-14)];
  assert.equal(overlap(rail,turn,2000,50,false),50);
  assert.equal(overlap(rail,[p(0,-20),p(1000,-8,true)],1000,50,false),0);
  assert.equal(overlap(rail,[p(0,200),p(1000,-20)],1000,50,false),100);
  assert.equal(overlap(rail,[p(0,200),p(1000,-20)],500,50,false),undefined);
  const arrival=[p(0,-8),p(1000,-20),p(31001,-20)];
  assert.equal(overlap(rail,arrival,31000,50,false),98); // arrival still in history
  assert.equal(overlap(rail,arrival,31001,50,false),100);
  assert.equal(overlap(rail,[{...p(0,-20),x:106}],0,50,false),50);
});

test("angle weighting is symmetric and multiplies the distance score",()=>{
  // The endpoint is less than a second into the run to isolate one sample.
  for(const smooth of [false,true])for(const sign of [-1,1]){
    for(const [angle,expected] of [[0,100],[30,75],[45,50],[60,25],[90,0]]){
      const theta=angle*Math.PI/180;
      const start={...p(0,-20-sign*6*Math.sin(theta)),x:-10-sign*6*Math.cos(theta)};
      assert.equal(overlap(rail,[start,p(500,-20)],500,50,smooth),expected);
    }
    assert.equal(overlap(rail,[{...p(0,-18),x:-10-sign*4},p(500,-14)],500,50,smooth),25);
    assert.equal(overlap(rail,[p(0,-26),p(1000,-14)],500,50,smooth),0);
  }
});

test("a smoothed bend uses its local tangent instead of the full diagonal leg",()=>{
  const bend=[{...p(0,-20),x:-20},p(2000,-20),{...p(12000,-10),x:0}];
  // Both previous samples are on the horizontal rail. Just after the turn
  // the smoothed path is still almost parallel, while the straight leg is 45°.
  assert.equal(overlap(rail,bend,2250,50,false),74);
  assert.equal(overlap(rail,bend,2250,50,true),99);
});

test("junctions compare complete segment scores, ignore duplicate vertices and preserve diagonal bearings",()=>{
  const network=(...paths:number[][][])=>readRailway(paths.map(coordinates=>({
    properties:{world},geometry:{type:"LineString",coordinates}
  })),world);
  const east=[{...p(0,-20),x:-14},p(500,-20)];
  const across=[[-10,-32],[-10,-20],[-10,-20],[-10,-8]];
  const parallel=[[-30,-14],[20,-14]];
  const through=[[-30,-20],[20,-20]];
  assert.equal(overlap(network(across,parallel),east,500,50,false),50);
  assert.equal(overlap(network(parallel,across),east,500,50,false),50);
  assert.equal(overlap(network(across,through),east,500,50,false),100);
  assert.equal(overlap(network(across),east,500,50,false),0);
  assert.equal(overlap(network([[-10,-20],[-10,-20]]),east,500,50,false),undefined);
  const diagonal=[[-20,-30],[0,-10]];
  for(const path of [diagonal,[...diagonal].reverse()]){
    const line=network(path);
    assert.equal(overlap(line,[{...p(0,-24),x:-14},p(500,-20)],500,50,true),100);
    assert.equal(overlap(line,[{...p(0,-16),x:-14},p(500,-20)],500,50,true),0);
  }
});

test("stops, jitter, teleports and new sessions have no inferred direction",()=>{
  const stop={...p(500,-14),endTime:90000};
  assert.equal(overlap(rail,[p(0,-20),stop,p(91000,-10)],80000,50,true),50);
  assert.equal(overlap(rail,[p(0,-14.1),p(500,-14)],500,50,false),50);
  for(const first of [p(0,200),{...p(0,-12),world:"HyperionVoid"},{...p(0,-12),sessionStart:-1000}]){
    assert.equal(overlap(rail,[first,p(500,-20)],500,50,true),100);
  }
  assert.equal(overlap(rail,[p(0,-12),p(500,-20,true)],500,50,true),100);
});

test("overlap colors include the exact cutoffs",()=>{
  assert.deepEqual([0,9,10,29,30,80,81,100].map(overlapColor),
    ["#ff5b61","#ff5b61","#ff9b40","#ff9b40","#ffe05c","#ffe05c","#51ed97","#51ed97"]);
});

test("replay uses player colors, line scale and label toggles without hiding the cursor",()=>{
  const roster=[{name:"A",tint:"#cc66aa"},{name:"B",tint:"#2277dd"}];
  const style:ReplayStyle={roster,mode:"solid",speed:50,solid:"#ffeedd",trackWidth:150,trackAlpha:60,
    trail:"all",smooth:false,showTeleports:false,fade:false};
  const rows=[p(0,-20),p(1000,-20)];
  const records=roster.map(({name})=>({name,trajectory:rows,sessions:[]}));
  const multi=sceneTracks(records,world,style);
  assert.deepEqual(multi.map(t=>t.scale.color(.5)),roster.map(p=>p.tint));
  const [solo]=sceneTracks(records.slice(0,1),world,{...style,roster:roster.slice(0,1)});
  assert.equal(solo.scale.color(.5),style.solid);
  const scene=playbackLayers(solo,world,false);
  const cursor=frame(rows,1000,50,false);
  scene.update(cursor,1000,rail);
  const styles=(n:number)=>scene.layers[n].getSource()!.getFeatures().flatMap(f=>f.getStyle() as Style|Style[]);
  assert.equal(scene.layers[1].getOpacity(),.6);
  assert.equal(styles(2).find(s=>s.getStroke())?.getStroke()?.getWidth(),4.5);
  const label=()=>styles(3).find(s=>s.getText())?.getText()?.getText();
  assert.equal(label(),"A");
  const score=styles(3).find(s=>s.getText()?.getText()==="铁路匹配度 100%");
  assert.equal(score?.getText()?.getFill()?.getColor(),overlapColor(100));
  scene.update(cursor,1000);
  assert.equal(label(),"A");
  scene.layers.forEach(l=>l.dispose());
  const video=playbackLayers({...solo,labels:false},world,false);
  video.update(cursor,1000,rail);
  const markerStyles=video.layers[3].getSource()!.getFeatures().flatMap(f=>f.getStyle() as Style|Style[]);
  assert.ok(markerStyles.some(s=>s.getImage()));
  assert.ok(markerStyles.every(s=>!s.getText()));
  video.layers.forEach(l=>l.dispose());
});

test("station and line size use the same multiplier",()=>{
  const layers=railLayers();
  setTracks(layers,rail);
  paintTracks(layers,rail,undefined,"",2);
  setStations(layers,rail,1,undefined,"",2);
  const feature=layers.rail.getSource()!.getFeatures()[0];
  const style=layers.rail.getStyleFunction()!(feature,1) as Style;
  assert.equal(style.getStroke()?.getWidth(),rail.style.lineWidth*2);
  const station=layers.stations.getSource()!.getFeatures()[0].getStyle() as Style[];
  assert.equal((station[0].getImage() as Circle).getRadius(),rail.style.stationRadius*2);
  layers.rail.dispose();layers.stations.dispose();
});
