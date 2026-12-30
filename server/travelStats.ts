import {distance,type Point} from "../src/shared.ts";
import {defaultAnalysisSpeed,defaultThreshold,jumpTitles,type TravelRule} from "../src/travel.ts";
import {networkPlaceKey,type RailLineTotals,type TeleportLink,type TeleportPlace,type TravelEvent,type TravelGroup,type TravelStats,type TravelTotals} from "../src/travelStats.ts";
import {coordinates,endpointLabel,placeAt} from "./teleportPlaces.ts";
import {railAnchor,rideLabel,rideReplay,sameRide} from "../src/utils/rideReplay.ts";
import {sessionsIn,type StatisticsReader} from "./statistics.ts";
import {asPoint,fields} from "./store.ts";

const recentLimit=30;
const empty=():TravelTotals=>({count:0,meters:0,ms:0});

// Aggregate as events arrive. Only the most recent records leave the server.
function report(s:StatisticsReader){
  const blocked=new Set(s.cfg.blacklist.map(n=>n.toLowerCase()));
  const players=new Map<string,TravelGroup>(),groups=new Map<string,TravelGroup>();
  const recent:TravelEvent[]=[],total=empty();
  function group(map:Map<string,TravelGroup>,label:string,kind?:TravelGroup["kind"]){
    let row=map.get(label);
    if(!row)map.set(label,row={label,...empty(),...(kind?{kind}:{})});
    return row;
  }
  function add(event:TravelEvent){
    for(const row of [total,group(players,event.player),group(groups,event.label,event.kind)]){
      row.count++;
      row.meters+=event.meters;
      row.ms+=event.end-event.start;
    }
    if(recent.length===recentLimit && event.end<=recent[recent.length-1].end)return;
    const index=recent.findIndex(r=>r.end<event.end);
    recent.splice(index<0?recent.length:index,0,event);
    if(recent.length>recentLimit)recent.pop();
  }
  function finish():TravelStats{
    return {total,players:[...players.values()],groups:[...groups.values()],recent};
  }
  return {add,finish,include:(name:string)=>!blocked.has(name.toLowerCase())};
}

// A train fix is attached to the preceding player position. Replay also
// needs the following position to interpolate altitude and detect breaks.
// Avoid loading unrelated days of walking for every player who took a train.
function* passengerPaths(s:StatisticsReader,from:number,to:number,include:(name:string)=>boolean){
  const anchors=s.sql(`SELECT p.name,p.id,p.timestamp,NULL AS prefix FROM
    (SELECT DISTINCT pointId FROM rail_fixes WHERE at BETWEEN ? AND ?) AS f
    CROSS JOIN points AS p ON p.id=f.pointId
    UNION ALL SELECT name,NULL,NULL,json FROM rail_prefix
    ORDER BY 1,3,2`);
  const read=s.sql(`SELECT ${fields},(SELECT json_group_array(json(sample) ORDER BY at)
    FROM rail_fixes WHERE pointId=points.id AND at BETWEEN ? AND ?) AS fixes FROM points WHERE id=?`);
  const following=s.sql(`SELECT ${fields} FROM points WHERE name=? AND (timestamp,id)>(?,?)
    AND timestamp<=? ORDER BY timestamp,id LIMIT 1`);
  let name="",trajectory:Point[]=[];
  for(const row of anchors.iterate(from,to)){
    const player=String(row.name);
    if(!include(player))continue;
    if(player!==name){
      if(trajectory.length)yield {name,trajectory,sessions:[]};
      name=player;
      trajectory=[];
    }
    const p=row.prefix?railAnchor(JSON.parse(String(row.prefix)),from,to):asPoint(read.get(from,to,row.id)!);
    if(!p)continue;
    const next=following.get(name,p.timestamp,p.id??0,to);
    if(p.endTime<from && next && Number(next.timestamp)<from)continue;
    // Replace a look-ahead point when it has its own passenger observations.
    if(trajectory.at(-1)?.id===p.id)trajectory.pop();
    if(p.endTime<from){
      const anchor=railAnchor(p,from,to);
      if(anchor)trajectory.push(anchor);
    }else{
      p.timestamp=Math.max(p.timestamp,from);
      p.endTime=Math.min(p.endTime,to);
      trajectory.push(p);
    }
    if(next)trajectory.push(asPoint(next));
  }
  if(trajectory.length)yield {name,trajectory,sessions:[]};
}

export function railStats(s:StatisticsReader,from:number,to:number){
  const result=report(s);
  const lines=new Map<string,RailLineTotals>();
  for(const path of passengerPaths(s,from,to,result.include)){
    const player=path.name;
    const {record,trips}=rideReplay(path);
    const points=record.trajectory;
    let i=0;
    for(const {start,last,world} of trips){
      while(i<points.length && points[i].timestamp<start.time)i++;
      let meters=0;
      for(;i<points.length && points[i].timestamp<=last.time;i++){
        const p=points[i],prev=points[i-1];
        if(prev && prev.timestamp>=start.time && sameRide(prev,p))meters+=distance(prev,p);
      }
      const service=last.lineName || last.lineId || last.express?last:start;
      const label=service.express?(service.origin && service.destination?"快速车 · ":"")+rideLabel(service):
        service.lineName??"普通车 · 线路未知";
      const lineId=service.lineId??start.lineId;
      const key=JSON.stringify([!!service.express,lineId,label]);
      let row=lines.get(key);
      if(!row)lines.set(key,row={label,lineId,express:service.express,...empty()});
      row.count++;
      row.ms+=last.time-start.time;
      row.meters+=meters;
      result.add({player,world,start:start.time,end:last.time,meters,label,
        origin:start.station??coordinates(start.x,start.z),destination:last.station??coordinates(last.x,last.z)});
    }
  }
  return {...result.finish(),lines:[...lines.values()]};
}

// Keep the two directions separately even though each pair has one spring.
function connections(){
  const places:TeleportPlace[]=[],indices=new Map<string,number>(),sites=new Map<number,Set<string>>();
  const links=new Map<string,TeleportLink & {meters:number}>();
  function index(place:TeleportPlace){
    const key=networkPlaceKey(place);
    let id=indices.get(key);
    if(id===undefined){
      id=places.length;
      indices.set(key,id);
      places.push({...place});
    }
    // Use each distinct gate once for layout, regardless of how often it was visited.
    if(place.kind==="gate"){
      let seen=sites.get(id);
      if(!seen)sites.set(id,seen=new Set());
      const location=place.x+":"+place.z;
      if(!seen.has(location)){
        seen.add(location);
        const node=places[id];
        node.x+=(place.x-node.x)/seen.size;
        node.z+=(place.z-node.z)/seen.size;
        if(seen.size>1)node.gateCount=seen.size;
      }
    }
    return id;
  }
  function add(origin:TeleportPlace,destination:TeleportPlace){
    const i=index(origin),j=index(destination),a=Math.min(i,j),b=Math.max(i,j);
    const key=a+":"+b;
    let link=links.get(key);
    if(!link)links.set(key,link={a,b,forward:0,reverse:0,meters:0});
    link.meters+=Math.hypot(origin.x-destination.x,origin.z-destination.z);
    if(i===a)link.forward++;
    else link.reverse++;
  }
  function finish(){
    return {places,links:Array.from(links.values(),({meters,...link})=>{
      if(places[link.a].gateCount || places[link.b].gateCount)
        link.meanMeters=meters/(link.forward+link.reverse);
      return link;
    })};
  }
  return {add,finish};
}

export function teleportStats(s:StatisticsReader,from:number,to:number,rule:TravelRule={speed:defaultAnalysisSpeed,threshold:defaultThreshold}){
  const result=report(s);
  const network=connections();
  for(const {name,firstSeen,lastSeen} of s.all()){
    if(firstSeen>to || lastSeen<from || !result.include(name))continue;
    sessionsIn(s,name,from,to,{rule,onJump(world,x,z,toX,toZ,{kind,time,ms,meters}){
      const origin={x,z},destination={x:toX,z:toZ};
      const a=placeAt(rule,world,kind,origin),b=placeAt(rule,world,kind,destination);
      if(a && b)network.add(a,b);
      result.add({player:name,world,start:time-ms,end:time,meters,kind,label:jumpTitles[kind],
        origin:endpointLabel(kind,a,origin),destination:endpointLabel(kind,b,destination)});
    }});
  }
  return {...result.finish(),network:network.finish()};
}
