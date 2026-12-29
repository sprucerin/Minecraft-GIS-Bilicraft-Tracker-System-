import Feature from "ol/Feature.js";
import LineString from "ol/geom/LineString.js";
import Point from "ol/geom/Point.js";
import { liveVectors } from "./vectorOptions.ts";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import {Circle,Fill,Stroke,Style,Text} from "ol/style.js";
import {asArray} from "ol/color.js";
import {clusterStations,isServiceLine,railFocus,selectedLines,type Railway,type RailTarget} from "./railway.ts";

const makeLayer = (declutter=false) => new VectorLayer({ ...liveVectors,
  source:new VectorSource<Feature>({wrapX:false}), renderBuffer:120,
  declutter:declutter?"stations":false,
  renderOrder:declutter ? (a,b)=>Number(b.get("selected"))-Number(a.get("selected")) : undefined
});
export const railLayers=()=>({rail:makeLayer(),stations:makeLayer(true)});
type Layers=ReturnType<typeof railLayers>;

export function setTracks(v:Layers,data?:Railway) {
  const source=v.rail.getSource()!;
  source.clear(true);
  if(data) source.addFeatures(data.tracks.map(t=>{
    const line=data.lines.get(t.id);
    return new Feature({geometry:new LineString(t.path),line:t.id,level:t.layer,label:isServiceLine(line)?line.name:undefined});
  }));
}

export function paintTracks(v:Layers,data:Railway,focus?:RailTarget,system="",scale=1) {
  focus=railFocus(data,focus);
  const active=selectedLines(data,focus);
  const s=data.style;
  const styles=new Map<string,Style>();
  v.rail.setStyle(feature=>{
    const id=feature.get("line") as string;
    const line=data.lines.get(id);
    if(!line || (system && line.system!==system))return;
    const level=feature.get("level") as number;
    const key=id+"|"+level;
    let style=styles.get(key);
    if(!style) {
      const selected=active.has(id);
      const color=asArray(line.color).slice();
      // Several services can share the same physical track. Blend against the
      // map background once so repeated strokes never brighten a muted route.
      if(focus && !selected) {
        [16,27,40].forEach((base,i)=>{color[i]=Math.round(base+(color[i]-base)*s.dimOpacity)});
      }
      color[3]=s.lineOpacity;
      style=new Style({zIndex:level+(selected?1100:0),stroke:new Stroke({
        width:(selected?s.highlightWidth:s.lineWidth)*scale,color,lineCap:"round",lineJoin:"round"
      })});
      styles.set(key,style);
    }
    return style;
  });
}

export function setStations(v:Layers,data?:Railway,resolution=1,focus?:RailTarget,system="",scale=1) {
  const source=v.stations.getSource()!;
  source.clear(true);
  if(!data) return;
  focus=railFocus(data,focus);
  const s=data.style;
  const clusters=clusterStations(data,resolution,focus,system);
  const marks=new Map<string,Style>();
  const named=new Set<string>();
  source.addFeatures(clusters.map(c=>{
    const feature=new Feature({geometry:new Point(c.coord),station:c.name,selected:c.selected,
      label:c.name+(c.count>1?" · "+c.count+" 个站台":"")});
    const dim=focus && !c.selected;
    const key=c.selected?"selected":dim?"dim":"normal";
    let dot=marks.get(key);
    if(!dot) {
      dot=new Style({zIndex:c.selected?3:1,image:new Circle({
        radius:(s.stationRadius+(c.selected?1:0))*scale,declutterMode:"none",
        fill:new Fill({color:dim?"rgba(230,239,250,"+s.dimOpacity+")":"#f5f9ff"}),
        stroke:new Stroke({color:c.selected?"#ffbb52":"#111a28",width:s.stationStrokeWidth*scale})
      })});
      marks.set(key,dot);
    }
    if(c.selected && named.has(c.name)) {
      feature.setStyle(dot);
      return feature;
    }
    if(c.selected)named.add(c.name);
    const font="600 "+s.stationTextSize+"px system-ui";
    const text=c.alias && (resolution<=6 || c.selected)
      ? [c.name,font,"\n","",c.alias,s.stationEnTextSize+"px system-ui"] : c.name;
    const label=new Style({zIndex:c.selected?4:2,text:new Text({
      text,font,textAlign:"center",offsetY:s.stationRadius*scale+3,textBaseline:"top",padding:[2,4,2,4],
      fill:new Fill({color:c.selected?"#ffcc7c":dim?"#8994a5":"#e7eefb"}),
      stroke:new Stroke({color:"#0d1622",width:2.6})
    })});
    feature.setStyle([dot,label]);
    return feature;
  }));
}
