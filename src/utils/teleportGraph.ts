import {forceCollide,forceLink,forceManyBody,forceSimulation,forceX,forceY,type SimulationNodeDatum} from "d3-force";
import {networkPlaceKey,type TeleportNetwork,type TeleportPlace} from "../travelStats.ts";

export type Vertex=SimulationNodeDatum & {
  place:TeleportPlace;key:string;x:number;y:number;arrivals:number;departures:number;
  r:number;neighbors:Set<Vertex>;
};
export type Edge={
  source:Vertex;target:Vertex;forward:number;reverse:number;meters:number;weight:number;
};
const distance=(a:Vertex,b:Vertex)=>Math.hypot(a.place.x-b.place.x,a.place.z-b.place.z);
const traffic=(v:Vertex)=>v.arrivals+v.departures;
export const volume=(edge:Edge)=>edge.forward+edge.reverse;
export const spacing=(meters:number)=>55+235*Math.sqrt(meters/(meters+10000));

// Let nearby endpoints in different parts of the network pull together too.
// Inspect a bounded neighbourhood on both axes instead of all pairs. These
// weak springs never count as trips, draw lines or cross worlds.
function proximity(nodes:Vertex[]){
  const nearby:{source:Vertex;target:Vertex;meters:number}[]=[];
  const chosen=new Set<string>();
  for(const axis of ["x","z"] as const){
    const sorted=[...nodes].sort((a,b)=>a.place[axis]-b.place[axis]);
    for(let i=0;i<sorted.length;i++){
      const source=sorted[i];
      let best=1600,partner:Vertex|undefined;
      for(let j=i+1;j<sorted.length && j<=i+10;j++){
        const target=sorted[j];
        if(target.place[axis]-source.place[axis]>best)break;
        if(target.place.world!==source.place.world || source.neighbors.has(target))continue;
        const meters=distance(source,target);
        if(meters<best){best=meters;partner=target}
      }
      if(!partner)continue;
      const key=[source.index,partner.index].sort().join("/");
      if(chosen.has(key))continue;
      chosen.add(key);
      nearby.push({source,target:partner,meters:best});
    }
  }
  return nearby;
}

export function networkLayout(data:TeleportNetwork,world:string,previous:Vertex[]=[]){
  const retained=new Map(previous.map(v=>[v.key,v]));
  const vertices=data.places.map((place):Vertex=>{
    const key=networkPlaceKey(place),old=retained.get(key);
    // Missing positions are seeded in a phyllotaxis spiral by d3-force.
    return {place,key,x:old?.x??NaN,y:old?.y??NaN,arrivals:0,departures:0,r:0,neighbors:new Set()};
  });
  const nodes=vertices.filter(v=>!world || v.place.world===world);
  const links:Edge[]=[];
  let peak=0,trips=0;
  for(const {a,b,forward,reverse,meanMeters} of data.links){
    const source=vertices[a],target=vertices[b];
    if(world && source.place.world!==world)continue;
    source.departures+=forward;source.arrivals+=reverse;
    target.departures+=reverse;target.arrivals+=forward;
    if(a!==b){source.neighbors.add(target);target.neighbors.add(source)}
    trips+=forward+reverse;
    peak=Math.max(peak,forward+reverse);
    links.push({source,target,forward,reverse,meters:meanMeters??distance(source,target),weight:0});
  }
  for(const edge of links)edge.weight=.12+.88*Math.log(volume(edge))/Math.log(Math.max(4,peak));
  links.sort((a,b)=>volume(a)-volume(b));
  nodes.sort((a,b)=>traffic(b)-traffic(a));
  const maxTraffic=nodes.length?traffic(nodes[0]):1;
  for(const v of nodes)v.r=4+9*Math.sqrt(traffic(v)/maxTraffic);
  const compact=nodes.length>400;
  const simulation=forceSimulation(nodes).stop().velocityDecay(.27).alphaDecay(.055)
    .force("trips",forceLink(links.filter(e=>e.source!==e.target))
      .distance(e=>spacing(e.meters))
      .strength(e=>(.52+.22*e.weight)/Math.sqrt(Math.min(e.source.neighbors.size,e.target.neighbors.size))))
    .force("local",forceLink(proximity(nodes)).distance(e=>spacing(e.meters)).strength(.15))
    .force("repulsion",forceManyBody<Vertex>().strength(compact?-110:-260).distanceMax(500))
    .force("collision",forceCollide<Vertex>(v=>v.r+(compact?5:12)))
    .force("x",forceX<Vertex>().strength(.015))
    .force("y",forceY<Vertex>().strength(.05));
  return {nodes,links,trips,simulation,fresh:!nodes.some(v=>retained.has(v.key))};
}
export type Layout=ReturnType<typeof networkLayout>;
