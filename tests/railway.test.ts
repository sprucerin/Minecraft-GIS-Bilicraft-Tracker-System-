import test from "node:test";
import assert from "node:assert/strict";
import {clusterStations,readRailway,stationBounds,selectedLines,serviceList} from "../src/map/railway.ts";
import {lookup,places} from "../src/map/tools.ts";
import {railLayers,setTracks,setStations,paintTracks} from "../src/map/railLayers.ts";
import {Style} from "ol/style.js";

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
test("shared contact segments never highlight, even at an interchange with a grey service",t=>{
  const track=(lineId:string,railwaySystemId:string,x:number)=>({
    properties:{lineId,railwaySystemId,layer:4,color:"#868686"},
    geometry:{type:"LineString",coordinates:[[x,0],[x+10,10]]}
  });
  const net=readRailway([
    {...station(0,"1"),properties:{type:"station",name:"Central",lineIds:["1","contact","link"]}},
    station(10,"2"),station(1000,"contact"),
    track("1","city",0),track("2","city",10),track("contact","contact",20),
    track("contact","contact",1000),track("link","contact",2000)
  ],"Paralon");
  assert.deepEqual([...selectedLines(net,{station:"Central"})],["1","2"]);
  assert.deepEqual(serviceList(net,"Central").lines.map(l=>l.id),["1","2"]);
  assert.deepEqual(places("Paralon",[],{rail:net}).filter(p=>p.kind==="线路").map(p=>p.alias),["1","2"]);
  const v=railLayers();
  t.after(()=>{for(const layer of Object.values(v)){layer.getSource()?.dispose();layer.dispose()}});
  setTracks(v,net);
  const tracks=v.rail.getSource()!.getFeatures();
  assert.equal(tracks.length,5);
  const styleOf=(feature:typeof tracks[number])=>{
    const style=v.rail.getStyleFunction()!(feature,1);
    assert.ok(style instanceof Style);
    return style;
  };
  for(const focus of [{station:"Central"},{line:"1"},{line:"contact"},{line:"link"},undefined]){
    paintTracks(v,net,focus);
    for(const f of tracks){
      const id=f.get("line"),service=id==="1"||id==="2";
      const highlighted=service && (focus?.station==="Central" || focus?.line===id);
      const style=styleOf(f);
      assert.equal(style.getZIndex(),highlighted?1104:4);
      assert.equal(style.getStroke()?.getWidth(),highlighted?net.style.highlightWidth:net.style.lineWidth);
      if(!service){
        assert.equal(f.get("label"),undefined);
        const grey=[134,134,134,1];
        if(focus?.station || focus?.line==="1")assert.notDeepEqual(style.getStroke()?.getColor(),grey);
        else assert.deepEqual(style.getStroke()?.getColor(),grey);
      }
    }
  }
  for(const line of ["contact","link"]){
    assert.equal(selectedLines(net,{line}).size,0);
    assert.ok(clusterStations(net,1,{line}).every(s=>!s.selected));
  }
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
