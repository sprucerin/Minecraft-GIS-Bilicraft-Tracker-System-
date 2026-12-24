import RBush from "ol/structs/RBush.js";
import PriorityQueue from "ol/structs/PriorityQueue.js";
import {boundingExtent} from "ol/extent.js";
import {toMap} from "../src/map/coordinates.ts";
import type {Railway} from "../src/map/railway.ts";
import type {Position,RailMatch} from "../src/travel.ts";

type Vertex={x:number;y:number;edges:Map<Vertex,number>};
type Edge={a:Vertex;b:Vertex;length:number};
type Snap={edge:Edge;offset:number;quality:number};
const radius=12;

// Bidirectional tracks. Only shared vertices on the same layer join two
// polylines. A crossing on the screen alone does not establish a connection.
export function railMatcher(network:Railway){
  const nodes=new Map<string,Vertex>();
  const edges:Edge[]=[];
  function vertex(x:number,y:number,layer:number){
    const key=x+","+y+","+layer;
    let v=nodes.get(key);
    if(!v){v={x,y,edges:new Map()};nodes.set(key,v)}
    return v;
  }
  for(const {layer,path} of network.tracks){
    let a:Vertex|undefined;
    for(const [x,y] of path){
      const b=vertex(x,y,layer);
      if(a && a!==b && !a.edges.has(b)){
        const length=Math.hypot(b.x-a.x,b.y-a.y);
        a.edges.set(b,length);b.edges.set(a,length);
        edges.push({a,b,length});
      }
      a=b;
    }
  }
  if(!edges.length)return;
  const index=new RBush<Edge>();
  index.load(edges.map(({a,b})=>boundingExtent([[a.x,a.y],[b.x,b.y]])),edges);
  function near(p:Position,ux:number,uy:number){
    const [x,y]=toMap(p.x,p.z);
    const snaps:Snap[]=[];
    for(const edge of index.getInExtent([x-radius,y-radius,x+radius,y+radius])){
      const {a,b,length}=edge, dx=(b.x-a.x)/length,dy=(b.y-a.y)/length;
      const offset=Math.max(0,Math.min(length,(x-a.x)*dx+(y-a.y)*dy));
      const distance=Math.hypot(x-a.x-offset*dx,y-a.y-offset*dy);
      const quality=(1-distance/radius)*(ux*dx+uy*dy)**2;
      if(quality>0)snaps.push({edge,offset,quality});
    }
    return snaps.sort((a,b)=>b.quality-a.quality).slice(0,4);
  }
  return (a:Position,b:Position,ms:number):RailMatch|undefined=>{
    const [dx,dy]=toMap(b.x-a.x,b.z-a.z),length=Math.hypot(dx,dy);
    if(length<.5 || ms<=0)return;
    const starts=near(a,dx/length,dy/length);
    if(!starts.length)return;
    const ends=near(b,dx/length,dy/length);
    if(!ends.length)return;
    const direct=Math.hypot(length,b.y-a.y);
    let best:RailMatch|undefined;
    for(const start of starts){
      const distances=shortest(start,ends,3*length+2*radius);
      for(const end of ends){
        const {edge,offset}=end;
        const route=edge===start.edge?Math.abs(offset-start.offset):Math.min(
          (distances.get(edge.a)??Infinity)+offset,(distances.get(edge.b)??Infinity)+edge.length-offset);
        if(!Number.isFinite(route) || !route)continue;
        const speed=Math.max(direct,route)*1000/ms;
        const alignment=Math.sqrt(start.quality*end.quality);
        const fit=alignment*Math.min(1,route/length)/(1+(speed/110)**4);
        if(!best || fit>best.fit)best={route,speed,alignment,fit};
      }
    }
    return best;
  };
}

// Bounded Dijkstra from the projection on the first edge. Exhaustion means
// insufficient railway evidence, never positive evidence for teleportation.
function shortest(start:Snap,ends:Snap[],limit:number){
  const targets=new Set<Vertex>();
  for(const {edge} of ends)if(edge!==start.edge){targets.add(edge.a);targets.add(edge.b)}
  const settled=new Map<Vertex,number>();
  if(!targets.size)return settled;
  const queue=new PriorityQueue<{v:Vertex;d:number;id:number}>(n=>n.d,n=>String(n.id));
  const pending=new Map<Vertex,number>();
  let id=0;
  function add(v:Vertex,d:number){
    if(d>limit || d>=(pending.get(v)??Infinity))return;
    pending.set(v,d);
    queue.enqueue({v,d,id:id++});
  }
  add(start.edge.a,start.offset);add(start.edge.b,start.edge.length-start.offset);
  while(targets.size && !queue.isEmpty() && settled.size<2048){
    const {v,d}=queue.dequeue();
    if(settled.has(v))continue;
    settled.set(v,d);targets.delete(v);
    for(const [next,length] of v.edges)add(next,d+length);
  }
  return settled;
}
