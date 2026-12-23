import test from "node:test";
import assert from "node:assert/strict";
import { minecraft, toMap, fromMap, toExtent, fromExtent, worldBounds, worldView, snapshotExtent, slice } from "../src/map/coordinates.ts";
import { sourceGrid, replacements, tilePlan, exportQuality } from "../src/map/tileGrid.ts";
import { coverage } from "../src/map/live.ts";
import { readRailway } from "../src/map/railway.ts";
import { segments } from "../src/map/playback.ts";
import MultiLineString from "ol/geom/MultiLineString.js";

test("Minecraft east and south, signed bounds and independent world views", () => {
  const size = [800, 600];
  for (const [x, z] of [[-123.25, 45], [12, -902], [0, 0]]) {
    assert.deepEqual(fromMap(toMap(x, z)), {x,z});
  }
  const b = {minX:-42, maxX:56, minZ:-50, maxZ:80};
  assert.deepEqual(toExtent(b), [-42,-80,56,50]);
  assert.deepEqual(fromExtent(toExtent(b)), b);
  assert.deepEqual(slice(b,98,130,0,0,49,65), {minX:-42,maxX:7,minZ:-50,maxZ:15});
  const a = worldView("Paralon",size), other = worldView("HyperionVoid",size);
  assert.equal(a.getProjection(),minecraft);
  assert.deepEqual(a.getCenter(),[11000,5600]);
  assert.deepEqual(other.getCenter(),[3900,-3900]);
  a.setCenter(toMap(-300,700));
  a.adjustZoom(2);
  assert.deepEqual(other.getCenter(),[3900,-3900]);
  const view = fromExtent(a.calculateExtent(size));
  assert.equal((view.minZ+view.maxZ)/2,700);
  assert.ok(view.maxX-view.minX < worldBounds("Paralon").maxX);
});

test("heat snapshot outline clips to each world without stretching the image",()=>{
  for(const world of ["Paralon","HyperionVoid"]){
    const bounds=worldBounds(world);
    const home=fromExtent(worldView(world,[1900,900]).calculateExtent([1900,900]));
    assert.deepEqual(snapshotExtent(world,home),toExtent(bounds));
    const {minX,maxX,minZ,maxZ}=bounds;
    const corner={minX:minX-123.4,maxX:minX+45,minZ:maxZ-67,maxZ:maxZ+123};
    assert.deepEqual(snapshotExtent(world,corner),[minX,-maxZ,minX+45,67-maxZ]);
    const inside={minX:minX+5,maxX:maxX-12,minZ:minZ+10,maxZ:maxZ-1};
    assert.deepEqual(snapshotExtent(world,inside),toExtent(inside));
    assert.equal(snapshotExtent(world,{...bounds,minX:maxX,maxX:maxX+50}),undefined);
    assert.equal(snapshotExtent(world,{...bounds,minZ:maxZ+1,maxZ:maxZ+50}),undefined);
  }
});

test("OpenLayers tile range and replacement coverage include only intersecting cells", () => {
  const spec = {kind:"dynmap" as const,world:"A",key:"test",scale:4,tileSize:128,maxDepth:7,originX:0,originZ:-32};
  const plan = tilePlan(spec,[-1024,-992,0,32],8,8);
  assert.equal(plan.count,1);
  assert.equal(plan.url(-1,0),"/api/tiles/test/5/-1/0");
  assert.deepEqual(plan.grid.getTileCoordExtent([0,-1,0]),[-1024,-992,0,32]);
  const rail = sourceGrid({...spec,maxDepth:0,originX:-16});
  const gaps=[[-32,0,0,32],[0,0,32,32]];
  assert.deepEqual([...replacements(rail,gaps)].sort(),["0/-1/0","0/0/0","0/1/0"]);
});

test("the railway adapter uses X/Z, ignores height and filters the selected world", () => {
  const station = {properties:{world:"HyperionVoid",type:"station",name:"104"},geometry:{type:"Point",coordinates:[-5,8,90]}};
  assert.equal(readRailway([station],"Paralon").stations.length,0);
  const [f] = readRailway([station],"HyperionVoid").stations;
  assert.deepEqual(f.coord,[-5,-8]);
});

const spec = {kind:"railway" as const,world:"Paralon",key:"test",scale:4,tileSize:128,maxDepth:7,originX:-262144,originZ:-262176};

test("live tiles cover the native level and translate unequal provider grids through world extents", () => {
  const grid=sourceGrid(spec);
  const extent = grid.getTileCoordExtent([7,8517,8014]);
  assert.equal(grid.getResolution(7),.25);
  assert.deepEqual(coverage({spec,grid},extent,.25),[{url:"/api/tiles/test/0/8517/8014",extent}]);
  const backup={...spec,originX:0,originZ:-32};
  assert.deepEqual(coverage({spec:backup,grid:sourceGrid(backup)},extent,.25),[{url:"/api/tiles/test/0/325/-178",extent}]);
  assert.equal(coverage({spec,grid:sourceGrid({...spec,originZ:-24})},extent,.25).length,2);
});

test("only a selected heatmap with a basemap gets native tiles, even for a reduced output canvas", () => {
  const extent = [7872,3424,7936,3488];
  for (const selected of [true,false]) for (const base of [true,false]) for (const heat of [true,false]) {
    const quality = exportQuality(16,selected,base,heat);
    if (selected && base && heat) {
      const plan = tilePlan(spec,extent,8,quality);
      assert.equal(plan.count,4);
      assert.equal(plan.grid.getResolution(0),.25);
      assert.deepEqual([...replacements(plan.grid,[extent])].sort(),["0/8438/8084","0/8438/8085","0/8439/8084","0/8439/8085"]);
      assert.equal(plan.url(8438,8084),"/api/tiles/test/0/8438/8084");
    } else {
      const plan = tilePlan(spec,extent,.01,quality);
      assert.equal(plan.count,1);
      assert.equal(plan.grid.getResolution(0),16);
      assert.equal(plan.url(131,126),"/api/tiles/test/6/131/126");
    }
  }
  assert.throws(() => sourceGrid({...spec,maxDepth:3},4), /上限/);
  assert.throws(() => sourceGrid({...spec,maxDepth:0,scale:1/16},4), /上限/);
});

test("playback batches keep their incoming segment and split teleports and dimensions", () => {
  const rows = [1,2,1000,1001,1002,1003].map((x,i) => ({
    x,z:-12,y:0,timestamp:i*1000,endTime:i*1000,world:i===4?"HyperionVoid":"Paralon",sessionStart:0,repeatCount:0
  }));
  const [f] = segments(rows,"Paralon",50,"",1,rows.length);
  const line = f.getGeometry();
  assert.ok(line instanceof MultiLineString);
  assert.deepEqual(line.getCoordinates(),[[[1,12],[2,12]],[[1000,12],[1001,12]]]);
});
