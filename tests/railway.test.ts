import test from "node:test";
import assert from "node:assert/strict";
import {clusterStations,readRailway,stationBounds,selectedLines,serviceList} from "../src/map/railway.ts";
import {lookup,places} from "../src/map/tools.ts";
import {railLayers,setTracks,setStations,paintTracks} from "../src/map/railLayers.ts";

const station=(x:number,line:string,type="station")=>({
  properties:{type,name:"Central",lineIds:[line]},geometry:{type:"Point",coordinates:[x,-32,70]}
});
const segment=(id:string)=>({properties:{lineId:id,layer:4,color:"#bb0000"},geometry:{
  type:"LineString",coordinates:[[0,10,75],[50,-20,80],[40,-32,70]]
}});
const data=readRailway([station(0,"1"),station(40,"2"),station(10,"1","switch"),segment("1"),segment("2")],
  "Paralon",[{id:"1",name:"Red Line",systemId:"city"},{id:"2",systemId:"suburbs"}],
  {aliases:{Central:"总站"}},{mapStyle:{stationMergePixelDistance:28,lineWidth:4}});
test("railway keeps world geometry, topology, aliases and layer order, not switch points",()=>{
  assert.equal(data.stations.length,2);
  assert.equal(data.tracks[0].layer,4);
  assert.equal(data.style.lineWidth,4);
  assert.deepEqual(data.lines.get("1")?.bounds,[0,-10,50,32]);
  assert.deepEqual(stationBounds(data,"Central"),[0,32,40,32]);
  assert.deepEqual([...selectedLines(data,{station:"Central"})],["1","2"]);
  const index=places("Paralon",[],{rail:data});
  assert.equal(lookup(index,"Paralon","Central").length,1);
  assert.deepEqual(lookup(index,"Paralon","总站")[0].target,{station:"Central"});
  assert.deepEqual(lookup(index,"Paralon","red")[0].target,{line:"1"});
});
test("station grouping uses screen distance and exact highlighted platforms",()=>{
  assert.equal(clusterStations(data,1).length,2);
  assert.deepEqual(clusterStations(data,2)[0].coord,[20,32]);
  assert.deepEqual(clusterStations(data,2,{line:"1"}).map(c=>c.coord),[[0,32],[40,32]]);
  assert.equal(clusterStations(data,2,undefined,"city").length,1);
  assert.deepEqual(data.stations[0].coord,[0,32]);
});
test("station regrouping does not reconstruct tracks and selection is reversible",()=>{
  const v=railLayers();
  setTracks(v,data);
  const source=v.rail.getSource()!;
  const line=source.getFeatures().find(f=>f.get("line")==="1")!;
  paintTracks(v,data,{line:"1"});
  setStations(v,data,1,{line:"1"});
  assert.equal(v.stations.getSource()?.getFeatures().length,2);
  paintTracks(v,data);
  setStations(v,data,2);
  assert.equal(v.stations.getSource()?.getFeatures().length,1);
  assert.ok(source.hasFeature(line));
  for(const layer of Object.values(v)){
    layer.getSource()?.dispose();
    layer.dispose();
  }
});

test("station services use natural name order, distinct systems and logo availability",()=>{
  const net=readRailway([station(0,"ten"),station(1,"two"),station(2,"ten"),station(3,"a"),
    segment("two"),segment("ten"),segment("a")],"Paralon",[
      {id:"ten",name:"10 号线",systemId:"metro"},{id:"two",name:"2 号线",systemId:"metro"},
      {id:"a",name:"1 号线",systemId:"airport"}],undefined,undefined,[{id:"metro",hasLogo:true}]);
  const {lines,systemCount}=serviceList(net,"Central");
  assert.deepEqual(lines.map(l=>l.id),["a","two","ten"]);
  assert.equal(systemCount,2);
  assert.deepEqual([...net.logos],["metro"]);
  assert.equal(serviceList(net,"Central","metro").systemCount,1);
});
