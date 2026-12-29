import test from "node:test";
import assert from "node:assert/strict";
import {networkLayout,spacing,type Vertex} from "../src/utils/teleportGraph.ts";
import type {TeleportNetwork} from "../src/travelStats.ts";

const place={kind:"gate" as const,name:"北门",world:"Paralon",x:0,z:30};
const network:TeleportNetwork={
  places:[place,{...place,x:500,name:"南门"},{...place,x:15000,name:"东门"},{...place,world:"HyperionVoid"}],
  links:[{a:0,b:1,forward:15,reverse:5},{a:0,b:2,forward:2,reverse:0},{a:3,b:3,forward:1,reverse:0}]
};
const apart=(a:Vertex,b:Vertex)=>Math.hypot(a.x-b.x,a.y-b.y);

test("network weights, pair distances, world isolation and same-place trips",()=>{
  const graph=networkLayout(network,"");
  assert.equal(graph.trips,23);
  assert.equal(graph.nodes.length,4);
  const [loop,far,close]=graph.links;
  assert.equal(loop.source,loop.target);
  assert.equal(loop.source.neighbors.size,0);
  assert.equal(loop.source.departures,1);
  assert.equal(loop.source.arrivals,1);
  assert.ok(close.weight>far.weight && far.weight>loop.weight);
  assert.ok(spacing(close.meters)<spacing(far.meters));
  const main=networkLayout(network,"Paralon");
  assert.equal(main.trips,22);
  assert.equal(main.nodes.length,3);
  assert.equal(main.nodes[0].arrivals,5);
  assert.equal(main.nodes[0].departures,17);
  main.simulation.tick(110);
  assert.ok(apart(main.nodes[0],main.nodes[1])<apart(main.nodes[0],main.nodes[2]));
  const refreshed=networkLayout(network,"Paralon",main.nodes);
  assert.deepEqual(main.nodes.map(n=>[n.x,n.y]),refreshed.nodes.map(n=>[n.x,n.y]));
  assert.equal(network.places[0].x,0);
});

test("dragging a hub pulls adjacent points and a released node keeps moving",()=>{
  const {nodes,simulation}=networkLayout(network,"Paralon");
  simulation.tick(120);
  const [hub,neighbor]=nodes;
  const x=neighbor.x;
  hub.fx=hub.x+220;hub.fy=hub.y;
  simulation.alpha(.45).tick(15);
  assert.ok(neighbor.x>x+15);
  hub.fx=hub.fy=null;
  const previous=hub.x;
  simulation.tick(3);
  assert.ok(Math.abs(hub.x-previous)>1);
  simulation.tick(170);
  assert.ok(nodes.every(n=>Number.isFinite(n.x) && Math.abs(n.vx!)<.1));
});
