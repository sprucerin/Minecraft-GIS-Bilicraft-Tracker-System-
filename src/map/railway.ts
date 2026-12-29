import {createEmpty, extendCoordinate, type Extent} from "ol/extent.js";
import type {Coordinate} from "ol/coordinate.js";
import {toMap} from "./coordinates.ts";

export type RailTarget = {line:string} | {station:string};
type Track = {id:string; layer:number; path:Coordinate[]};
type Station = {name:string; alias:string; coord:Coordinate; lines:string[]};
type Line = {
  id:string; name:string; system:string; color:string; stations:string[];
  bounds:Extent; ring:boolean;
};
export type Railway = {
  tracks:Track[]; stations:Station[]; systems:Map<string,string>; logos:Set<string>; lines:Map<string,Line>; style:RailStyle;
};
const defaults = {
  lineWidth:3, highlightWidth:5, dimOpacity:.15, lineOpacity:1, stationRadius:6,
  stationStrokeWidth:2, stationTextSize:12, stationEnTextSize:10, stationMergePixelDistance:28
};
type RailStyle = typeof defaults;
function record(v:unknown): Record<string,unknown> {
  return v && typeof v==="object" ? v as Record<string,unknown> : {};
}
const nameOf = (v:unknown) => typeof v==="string" ? v.trim().slice(0,160) : "";
const names = (v:unknown) => Array.isArray(v) ? v.map(nameOf).filter(Boolean) : [];
const colorOf = (v:unknown) => /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(nameOf(v)) ? nameOf(v) : "";
export function styleFrom(raw:unknown) {
  const values=record(record(raw).mapStyle);
  const style={...defaults};
  for (const k of Object.keys(style) as (keyof RailStyle)[]) {
    const n=values[k];
    const max=k.endsWith("Opacity")?1:k==="stationMergePixelDistance"?100:32;
    if (typeof n==="number" && n>=0 && n<=max) style[k]=n;
  }
  return style;
}

// Normalize once, retaining the line directions, ordered stops and original
// platform positions. A switch is part of track topology, never a station.
export function readRailway(features:unknown[],world:string,lines?:unknown,stops?:unknown,config?:unknown,systems?:unknown):Railway {
  const aliases=record(record(stops).aliases);
  const labels=new Map<string,Record<string,unknown>>();
  if (Array.isArray(lines)) for (const item of lines) {
    const line=record(item);
    labels.set(nameOf(line.id),line);
  }
  const network:Railway={lines:new Map(),systems:new Map(),logos:new Set(),tracks:[],stations:[],style:styleFrom(config)};
  if(Array.isArray(systems)) for(const item of systems) {
    const system=record(item);
    network.systems.set(nameOf(system.id),nameOf(system.name));
    if(system.hasLogo===true) network.logos.add(nameOf(system.id));
  }
  for (const raw of features) {
    const f=record(raw), p=record(f.properties), g=record(f.geometry);
    if ((p.world??"Paralon")!==world || !Array.isArray(g.coordinates)) continue;
    const point=g.type==="Point";
    if (point ? p.type!=="station" : g.type!=="LineString") continue;
    const path:Coordinate[]=[];
    const coords=point?[g.coordinates]:g.coordinates;
    for(const c of coords) {
      if(!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) break;
      path.push(toMap(c[0],c[1]));
    }
    if(path.length!==coords.length || path.length<(point?1:2)) continue;
    if(point) {
      const name=nameOf(p.name);
      if(name) network.stations.push({name,alias:nameOf(aliases[name])||nameOf(p.nameEn),coord:path[0],lines:names(p.lineIds)});
      continue;
    }
    const id=nameOf(p.lineId)||nameOf(p.name)||nameOf(p.id)||"contact";
    let line=network.lines.get(id);
    if(!line) {
      const info=labels.get(id);
      line={id,name:nameOf(info?.name)||nameOf(p.name)||id,system:nameOf(info?.systemId)||nameOf(p.railwaySystemId),
        color:colorOf(info?.color)||colorOf(p.color)||"#779dbb",bounds:createEmpty(),
        stations:names(info?.stations),ring:info?.ring===true};
      network.lines.set(id,line);
    }
    for (const coord of path) extendCoordinate(line.bounds,coord);
    const layer=typeof p.layer==="number" && Number.isFinite(p.layer) ? Math.min(500,Math.max(-500,p.layer)) : 0;
    network.tracks.push({id,path,layer});
  }
  for(const line of network.lines.values()) {
    if(!line.stations.length) line.stations=[...new Set(network.stations.filter(s=>s.lines.includes(line.id)).map(s=>s.name))];
  }
  return network;
}

export function stationBounds(data:Railway,name:string) {
  const extent=createEmpty();
  for(const s of data.stations) if(s.name===name) extendCoordinate(extent,s.coord);
  return extent;
}

// All connecting tracks share one ID, including those at unrelated stations.
// Keep their geometry for drawing and rail matching, never as a selectable service.
export function isServiceLine(line:Line|undefined):line is Line {
  return !!line && line.id!=="contact" && line.system!=="contact";
}

export function railFocus(data:Railway,focus?:RailTarget) {
  return focus && "line" in focus && !isServiceLine(data.lines.get(focus.line)) ? undefined : focus;
}

export function selectedLines(data:Railway,focus?:RailTarget) {
  focus=railFocus(data,focus);
  if(!focus) return new Set<string>();
  if("line" in focus) return new Set([focus.line]);
  const ids=data.stations.filter(s=>s.name===focus.station).flatMap(s=>s.lines);
  return new Set(ids.filter(id=>isServiceLine(data.lines.get(id))));
}

const lineOrder = new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
export function serviceList(data:Railway,station?:string,system="") {
  const ids = station ? selectedLines(data,{station}) : data.lines.keys();
  const lines:Line[] = [];
  const systems = new Set<string>();
  for (const id of ids) {
    const line = data.lines.get(id);
    if (!isServiceLine(line) || (system && line.system!==system)) continue;
    lines.push(line);
    if (line.system) systems.add(line.system);
  }
  if (station) lines.sort((a,b)=>lineOrder.compare(a.name,b.name) || lineOrder.compare(a.id,b.id));
  return {lines,systemCount:systems.size};
}

export function clusterStations(data:Railway,resolution:number,focus?:RailTarget,system="") {
  focus=railFocus(data,focus);
  const threshold=resolution*data.style.stationMergePixelDistance;
  const groups=new Map<string, {name:string;alias:string;coord:Coordinate;count:number;selected:boolean}[]>();
  for (const s of data.stations) {
    const ids=s.lines.filter(id=>!system || data.lines.get(id)?.system===system);
    if(system && !ids.length) continue;
    const selected=!!focus && ("station" in focus?s.name===focus.station:ids.includes(focus.line));
    const same=groups.get(s.name)??[];
    // Compare Euclidean world distance with the current pixel tolerance.
    // Highlighted platforms keep their exact positions even in a dense hub.
    const group=!selected && threshold>0 && same.find(g=>!g.selected &&
      Math.hypot(g.coord[0]-s.coord[0],g.coord[1]-s.coord[1])<=threshold);
    if(group) {
      group.count++;
      for(let i=0;i<2;i++) group.coord[i]+=(s.coord[i]-group.coord[i])/group.count;
    } else {
      same.push({name:s.name,alias:s.alias,coord:s.coord.slice(),count:1,selected});
      groups.set(s.name,same);
    }
  }
  return [...groups.values()].flat();
}
