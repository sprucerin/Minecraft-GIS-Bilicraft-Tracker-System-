import Draw, {createBox} from "ol/interaction/Draw.js";
import LineString from "ol/geom/LineString.js";
import Polygon from "ol/geom/Polygon.js";
import { liveVectors } from "./vectorOptions.ts";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import {Stroke,Style,Fill} from "ol/style.js";
import type Map from "ol/Map.js";
import {unByKey} from "ol/Observable.js";
import {getCenter} from "ol/extent.js";
import {isServiceLine,type RailTarget} from "./railway.ts";
import {fromMap,type XY} from "./coordinates.ts";
import type {Vectors} from "./vectors.ts";
import type {PlayerStats} from "../types.ts";
import {fmt} from "../utils/api.ts";

export type Place = XY & {world:string; name:string; kind:string;alias?:string;target?:RailTarget};
export function places(world:string, players:PlayerStats[], vectors?:Vectors) {
  const result:Place[]=[];
  for(const p of players) if ((p.lastX || p.lastZ) && ["Paralon","HyperionVoid"].includes(p.currentWorld))
    result.push({world:p.currentWorld,name:p.name,kind:p.isOnline?"在线":"最后位置",x:p.lastX,z:p.lastZ});
  for(const m of vectors?.markers??[]) result.push({world,name:m.cleanLabel,kind:m.type==="stargate"?"星门":"地标",x:m.x,z:m.z});
  const seen=new Set<string>();
  for(const s of vectors?.rail?.stations??[]) if(!seen.has(s.name)) {
    seen.add(s.name);
    result.push({world,name:s.name,alias:s.alias,kind:"车站",target:{station:s.name},...fromMap(s.coord)});
  }
  for(const r of vectors?.rail?.lines.values()??[]) if(isServiceLine(r)) {
    result.push({world,name:r.name,alias:r.id,kind:"线路",target:{line:r.id},...fromMap(getCenter(r.bounds))});
  }
  return result;
}
export function lookup(index:Place[],world:string,raw:string) {
  const query=raw.toLowerCase().trim();
  if(!query) return [];
  const pair=query.match(/^(?:x\s*[:：]?\s*)?([+-]?\d+(?:\.\d+)?)(?:\s*[,，]\s*|\s+)(?:z\s*[:：]?\s*)?([+-]?\d+(?:\.\d+)?)$/);
  if(pair && [pair[1],pair[2]].every(s=>Math.abs(+s)<=3e7))
    return [{world,x:+pair[1],z:+pair[2],name:"X "+pair[1]+"  Z "+pair[2],kind:"坐标"}];
  const rank=(p:Place)=>p.name.toLowerCase()===query?0:p.name.toLowerCase().startsWith(query)?1:2;
  return index.filter(p=>p.name.toLowerCase().includes(query)||p.alias?.toLowerCase().includes(query)).sort((a,b)=>rank(a)-rank(b)).slice(0,20);
}

export const tools = {line:"折线测距", box:"矩形面积", polygon:"多边形面积"} as const;
export type Tool = keyof typeof tools;

export function measurement(g:LineString|Polygon) {
  const closed=g instanceof Polygon;
  const path=closed?g.getCoordinates()[0]:g.getCoordinates();
  if(!path?.length) return "";
  const first=fromMap(path[0]), last=fromMap(path[closed?path.length-2:path.length-1]);
  const dx=last.x-first.x, dz=last.z-first.z;
  if(closed) {
    const [x,y,a,b]=g.getExtent();
    return fmt(g.getArea())+" 平方米 · 周长 "+fmt(new LineString(path).getLength())+" 米 · X 跨度 "+fmt(a-x)+" · Z 跨度 "+fmt(b-y)+" 米";
  }
  const angle=(Math.atan2(dx,-dz)*180/Math.PI+360)%360;
  const direction=["北","东北","东","东南","南","西南","西","西北"][Math.round(angle/45)%8];
  return "全长 "+fmt(g.getLength())+" 米 · 直线 "+fmt(Math.hypot(dx,dz))+" 米 · ΔX "+fmt(dx)+" · ΔZ "+fmt(dz)+" 米"+(dx||dz?" · "+direction+" "+fmt(angle)+"°":"");
}

export function startMeasure(map:Map, mode:Tool, report:(text:string)=>void) {
  const source=new VectorSource({wrapX:false});
  const layer=new VectorLayer({ ...liveVectors,source,zIndex:21,style:new Style({stroke:new Stroke({width:2,color:"#70e9d8"}),fill:new Fill({color:"#62dcb825"})})});
  const draw=new Draw({source, type: mode==="box"?"Circle":mode==="line"?"LineString":"Polygon",
    geometryFunction:mode==="box"?createBox():undefined, stopClick:true});
  map.addLayer(layer);
  map.addInteraction(draw);
  let stop=()=>{};
  const keys=[draw.on("drawstart",e=>{
    source.clear();
    const g=e.feature.getGeometry() as LineString|Polygon;
    const k=g.on("change",()=>report(measurement(g)));
    stop=()=>unByKey(k);
  }),draw.on("drawend",e=>{
    stop();
    report(measurement(e.feature.getGeometry() as LineString|Polygon));
  }),draw.on("drawabort",()=>stop())];
  return ()=>{
    stop(); unByKey(keys); map.removeInteraction(draw); draw.dispose();
    map.removeLayer(layer); source.dispose(); layer.dispose();
  };
}
