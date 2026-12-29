import test from "node:test";
import assert from "node:assert/strict";
import type Style from "ol/style/Style.js";
import type Circle from "ol/style/Circle.js";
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
  scene.update(cursor,1000);
  const styles=(n:number)=>scene.layers[n].getSource()!.getFeatures().flatMap(f=>f.getStyle() as Style|Style[]);
  assert.equal(scene.layers[1].getOpacity(),.6);
  assert.equal(styles(2).find(s=>s.getStroke())?.getStroke()?.getWidth(),4.5);
  const label=()=>styles(3).find(s=>s.getText())?.getText()?.getText();
  assert.equal(label(),"A");
  scene.update({...cursor!,ride:{run:1,time:1000,x:-10,z:-20,kph:144,matched:true,lineName:"红线"}},1000);
  assert.ok(styles(3).some(s=>s.getText()?.getText()==="红线 · 144 km/h"));
  scene.update(cursor,1000);
  assert.equal(label(),"A");
  scene.layers.forEach(l=>l.dispose());
  const video=playbackLayers({...solo,labels:false},world,false);
  video.update(cursor,1000);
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
