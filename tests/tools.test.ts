import test from "node:test";
import assert from "node:assert/strict";
import LineString from "ol/geom/LineString.js";
import Polygon from "ol/geom/Polygon.js";
import {readRailway} from "../src/map/railway.ts";
import {markerFeatures,vectorLayers} from "../src/map/vectors.ts";
import {places,lookup,measurement} from "../src/map/tools.ts";

test("map searches game coordinates and cached landmark and station names while hidden",()=>{
  const world="Paralon";
  const index=places(world,[],{rail:readRailway([{properties:{type:"station",name:"Central"},geometry:{type:"Point",coordinates:[4,-5]}}],world),markers:[
    {type:"stargate",id:"a",label:"",cleanLabel:"西门",x:-10,z:-12,y:0}]});
  for(const q of ["10429 -5697","X:10429 Z:-5697","x：10429，z：-5697"]){
    const p=lookup(index,world,q)[0];
    assert.deepEqual([p.x,p.z],[10429,-5697]);
  }
  assert.equal(lookup(index,world,"central")[0].z,-5);
  assert.equal(lookup(index,world,"西门")[0].kind,"星门");
  assert.deepEqual(lookup(index,world,"test 123 90"),[]);
});
test("measure flat distances and bearings in metres with north at negative Z",()=>{
  assert.match(measurement(new LineString([[0,0],[3,0],[3,4]])),/全长 7 米 · 直线 5 米 · ΔX 3 · ΔZ -4 米 · 东北/);
  assert.match(measurement(new Polygon([[[0,0],[3,0],[3,4],[0,4],[0,0]]])),/12 平方米 · 周长 14 米/);
});

test("landmark and gate visibility are independent and every map vector updates while moving",()=>{
  const point={id:"p",x:-2,z:5,y:1,label:"",cleanLabel:"landmark"};
  const markers=[{...point,type:"marker" as const},{...point,type:"stargate" as const,cleanLabel:"gate"}];
  for(const landmarks of [true,false])for(const stargates of [true,false]){
    assert.deepEqual(markerFeatures(markers,{landmarks,stargates}).map(f=>f.get("label")),
      [landmarks && "landmark",stargates && "gate"].filter(Boolean));
  }
  for(const layer of Object.values(vectorLayers())){
    assert.ok(layer.getUpdateWhileAnimating() && layer.getUpdateWhileInteracting());
    layer.getSource()?.dispose();
    layer.dispose();
  }
});
