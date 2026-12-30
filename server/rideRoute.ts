// Track topology is keyed by station/switch IDs, never by intersections in X/Z.
// Each edge retains the published polyline, including unnamed connecting tracks.
type XY = [number,number];
type Edge = {from:string;to:string;line:string;points:XY[];length:number};
type Step = {edge:Edge;reverse:boolean};
export type Train = {
  trainId:string;world:string;lineId?:string;lineName?:string;destination?:string;express?:boolean;speedKph?:number;
  secondsLived?:number;
  head:{x:number;z:number};routeNodeIds?:string[];routeLineIds?:string[];
  passengers:{name:string;uuid?:string}[];
};
type Snap = {point:XY;edge:Edge;index:number;along:number;miss:number;step?:number};
export type Located = {point:XY;snap?:Snap;station?:string};
type Network = {stations:Map<string,string>; lines:Map<string,Edge[]>; links:Map<string,Edge[]>};
const dist=(a:XY,b:XY)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const round=(x:number)=>Math.round(x*100)/100;
export const xy=(x:number,z:number):XY=>[round(x),round(z)];
const list=(m:Map<string,Edge[]>,key:string,e:Edge)=>{
  if(!m.has(key))m.set(key,[]);
  m.get(key)!.push(e);
};

export function trainName(value:unknown){
  if(typeof value!=="string")return;
  const name=value.replace(/[\x00-\x1f]/g," ").trim().slice(0,128);
  return name && name!=="N/A"?name:undefined;
}

export function serviceInfo(graph:ReturnType<typeof railGraph>,lines:Map<string,string>,train:Train){
  if(!train.express)return {lineId:trainName(train.lineId),lineName:lines.get(train.lineId??"")??trainName(train.lineName)};
  const stations=graph.get(train.world)?.stations;
  let origin:string|undefined,destination:string|undefined;
  if(stations)for(const id of train.routeNodeIds??[]){
    const name=stations.get(id);
    if(!name)continue;
    if(!origin)origin=name;
    else destination=name;
  }
  return {express:true,origin,destination:destination??trainName(train.destination)};
}

export function railGraph(raw:unknown) {
  const worlds=new Map<string,Network>();
  const features=(raw as {features?:unknown[]})?.features;
  if(!Array.isArray(features))return worlds;
  for(const item of features){
    const {properties:p,geometry:g}=item as {properties?:Record<string,unknown>;geometry?:{type:string;coordinates:unknown[]}};
    if(!p || typeof p.world!=="string" || !g)continue;
    const net:Network=worlds.get(p.world)??{stations:new Map(),lines:new Map(),links:new Map()};
    worlds.set(p.world,net);
    if(p.type==="station" && typeof p.id==="string" && typeof p.name==="string"){
      const name=p.name.replace(/[\x00-\x1f]/g," ").trim().slice(0,128);
      if(name)net.stations.set(p.id,name);
      continue;
    }
    if(g.type!=="LineString" || !Array.isArray(g.coordinates) || typeof p.from!=="string" || typeof p.to!=="string")continue;
    const points:XY[]=[];
    let length=0;
    for(const c of g.coordinates){
      if(!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) || Math.max(Math.abs(c[0]),Math.abs(c[1]))>3e7)break;
      const a=points.at(-1), b=xy(c[0],c[1]);
      if(a && !dist(a,b))continue;
      if(a)length+=dist(a,b);
      points.push(b);
    }
    if(!length)continue;
    const edge={from:p.from,to:p.to,line:String(p.lineId??""),points,length};
    list(net.lines,edge.line,edge);
    list(net.links,edge.from,edge);list(net.links,edge.to,edge);
  }
  return worlds;
}

function project(head:XY,edge:Edge,step?:number){
  let best:Snap|undefined,along=0;
  for(let i=1;i<edge.points.length;i++){
    const a=edge.points[i-1],b=edge.points[i];
    const dx=b[0]-a[0],dz=b[1]-a[1],length=dist(a,b);
    const t=Math.max(0,Math.min(1,((head[0]-a[0])*dx+(head[1]-a[1])*dz)/(length*length)));
    const point=xy(a[0]+t*dx,a[1]+t*dz),miss=dist(head,point);
    if(miss<=16 && (!best || miss<best.miss))best={point,edge,index:i,along:along+t*length,miss,step};
    along+=length;
  }
  return best;
}

function pathSteps(train:Train,net:Network) {
  const ids=train.routeNodeIds;
  if(!ids || ids.length<2)return;
  return ids.slice(1).map((to,i):Step|undefined=>{
    const from=ids[i],hint=train.routeLineIds?.[i];
    const options=(net.links.get(from)??[]).filter(e=>e.from===from && e.to===to || e.from===to && e.to===from);
    const edge=options.find(e=>e.line===hint && e.from===from)??options.find(e=>e.line===hint)
      ??options.find(e=>e.line===train.lineId && e.from===from)??options.find(e=>e.line===train.lineId)
      ??options.find(e=>e.from===from)??options[0];
    return edge && {edge,reverse:edge.from!==from};
  });
}

// For a regular train without node hints, stay on its own line. A shared
// switch is traversable, a visually crossing or merely parallel line isn't.
function bridge(net:Network,line:string,start:string,end:string,limit:number):Step[]|undefined {
  const todo=[{node:start,cost:0,path:[] as Step[]}],best=new Map([[start,0]]);
  while(todo.length && best.size<=512){
    todo.sort((a,b)=>b.cost-a.cost);
    const {node,cost,path}=todo.pop()!;
    if(node===end)return path;
    if(cost>best.get(node)! || path.length>=32)continue;
    for(const edge of net.links.get(node)??[]){
      if(edge.line!==line)continue;
      const reverse=edge.from!==node,next=reverse?edge.from:edge.to;
      const total=cost+edge.length;
      if(total>limit || total>=(best.get(next)??Infinity))continue;
      best.set(next,total);
      todo.push({node:next,cost:total,path:[...path,{edge,reverse}]});
    }
  }
}

function join(a:Snap,b:Snap,net:Network,steps:(Step|undefined)[]|undefined,limit:number) {
  if(a.edge===b.edge && a.step===b.step){
    const lo=Math.min(a.index,b.index),hi=Math.max(a.index,b.index);
    const points=a.edge.points.slice(lo,hi);
    return a.along>b.along?points.reverse():points;
  }
  let best:XY[]|undefined;
  function candidate(out:boolean,into:boolean,between:Step[]){
    const length=(out?a.along:a.edge.length-a.along)+(into?b.edge.length-b.along:b.along)
      +between.reduce((n,s)=>n+s.edge.length,0);
    if(length>limit)return;
    const points=out?a.edge.points.slice(0,a.index).reverse():a.edge.points.slice(a.index);
    for(const {edge,reverse} of between)points.push(...(reverse?[...edge.points].reverse():edge.points));
    points.push(...(into?b.edge.points.slice(b.index).reverse():b.edge.points.slice(0,b.index)));
    best=points;
    limit=length;
  }
  if(steps){
    const i=a.step,j=b.step;
    if(i===undefined || j===undefined || i>=j || steps[i]?.edge!==a.edge || steps[j]?.edge!==b.edge)return;
    const middle=steps.slice(i+1,j);
    if(middle.every((s):s is Step=>!!s))candidate(steps[i]!.reverse,steps[j]!.reverse,middle);
  }else if(a.edge.line===b.edge.line){
    for(const out of [false,true])for(const into of [false,true]){
      const mid=bridge(net,a.edge.line,out?a.edge.from:a.edge.to,into?b.edge.to:b.edge.from,limit);
      if(mid)candidate(out,into,mid);
    }
  }
  return best;
}

export function locateTrain(graph:ReturnType<typeof railGraph>,train:Train,previous?:Located,limit=800){
  const net=graph.get(train.world),head=xy(train.head.x,train.head.z);
  const position:Located={point:head};
  if(!net)return {position};
  const steps=pathSteps(train,net);
  let current:Snap|undefined;
  function consider(e:Edge,step?:number){
    const snap=project(head,e,step);
    if(!snap)return;
    if(!current || snap.miss<current.miss || snap.miss===current.miss && e===previous?.snap?.edge)current=snap;
  }
  if(steps)steps.forEach((s,i)=>{if(s)consider(s.edge,i)});
  else if(train.lineId)for(const e of net.lines.get(train.lineId)??[])consider(e);
  if(!current)return {position};
  const {edge,along}=current;
  position.snap=current;position.point=current.point;
  if(Math.min(along,edge.length-along)<=16)position.station=net.stations.get(along<edge.length/2?edge.from:edge.to);
  const prev=previous?.snap;
  if(!prev)return {position};
  const path=join(prev,current,net,steps,limit);
  if(!path || path.length>2048)return {position};
  const via:XY[]=[];
  let last=prev.point,length=0;
  for(const point of path){
    if(dist(last,point)<.01)continue;
    length+=dist(last,point);
    via.push(point);
    last=point;
  }
  length+=dist(last,position.point);
  if(length>limit)return {position};
  return {position,via};
}
