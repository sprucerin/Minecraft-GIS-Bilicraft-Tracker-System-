import {useLayoutEffect,useRef,type RefObject} from "react";
import Feature from "ol/Feature.js";
import Point from "ol/geom/Point.js";
import LineString from "ol/geom/LineString.js";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import {Stroke,Style,Circle,Fill,Text} from "ol/style.js";
import {boundingExtent} from "ol/extent.js";
import type {Example} from "../learning";
import {toMap} from "./coordinates";
import type {Engine} from "./engine";
import {liveVectors} from "./vectorOptions";
import {fmt} from "../utils/api";

export function sampleSpeed(speed:number|null){
  return speed==null?"—":fmt(speed)+" 米/秒";
}

// Blind review uses raw observations and a neutral highlight regardless of the verdict.
export type SampleView={data:Example;point:number;overview:boolean};
export function useSampleOverlay(engine:RefObject<Engine|null>,view?:SampleView){
  const {data:sample,point,overview}=view??{};
  const cursor=useRef<Point|null>(null);
  useLayoutEffect(()=>{
    if(!sample || !engine.current)return;
    const {map}=engine.current;
    const {rows,index}=sample;
    const coords=rows.map(p=>toMap(p.x,p.z));
    const a=coords[index-1],b=coords[index];
    const source=new VectorSource({wrapX:false});
    const layer=new VectorLayer({...liveVectors,zIndex:21,source,declutter:"sample-speeds"});
    const line=(color:string,width:number,zIndex:number)=>new Style({zIndex,stroke:new Stroke({width,color})});
    const context=[line("#09131cc9",4,0),line("#63d6ebed",2,1)];
    const focus=[line("#09131cdc",7,2),line("#ffbc56",3.5,3)];
    const dotStyle=(focus:boolean)=>new Style({zIndex:focus?6:4,image:new Circle({
      radius:focus?5:4,declutterMode:"none",stroke:new Stroke({color:"#09131c",width:1.6}),
      fill:new Fill({color:focus?"#ffbc56":"#63d6eb"})
    })});
    const normal=dotStyle(false),endpoint=dotStyle(true);
    const startOffset=b[1]>a[1]?23:-23;
    for(const [i,p] of coords.entries()){
      if(i && !rows[i].isBreak){
        const segment=new Feature(new LineString([coords[i-1],p]));
        segment.setStyle(i===index?focus:context);
        source.addFeature(segment);
      }
      const title=i===index-1?"起点":i===index?"终点":"";
      const speed=sampleSpeed(sample.speeds[i]);
      const feature=new Feature(new Point(p));
      const label=new Text({
        text:title?title+" · "+speed:speed,
        offsetY:(i-index)%2===0?-startOffset:startOffset,
        font:title?"bold 13px system-ui":"600 12px system-ui",
        fill:new Fill({color:title?"#ffd485":"#a1ebff"}),
        backgroundFill:new Fill({color:"#09131cdd"}),padding:[3,5,3,5],
        declutterMode:title?"obstacle":"declutter"
      });
      // Keep every point visible even when two speed labels would overlap.
      feature.setStyle([title?endpoint:normal,new Style({text:label,zIndex:title?8:7})]);
      source.addFeature(feature);
    }
    cursor.current=new Point(a);
    const dot=new Feature(cursor.current);
    dot.setStyle(new Style({zIndex:9,image:new Circle({radius:9,declutterMode:"none",stroke:new Stroke({color:"#fff",width:2})})}));
    source.addFeature(dot);
    map.addLayer(layer);
    map.updateSize();
    const view=map.getView();
    view.cancelAnimations();
    // A neighbouring long jump must not shrink a short sample to a single dot.
    const bounds=boundingExtent(overview?coords:[a,b]);
    const padding=Math.min(overview?92:150,Math.round((map.getSize()?.[0]??600)*.22));
    view.fit(bounds,{padding:[82,padding,54,padding],maxZoom:view.getMaxZoom()-1});
    return ()=>{cursor.current=null;map.removeLayer(layer);source.dispose();layer.dispose()};
  },[engine,sample,overview]);
  useLayoutEffect(()=>{
    if(!sample || point==null || !cursor.current)return;
    const {x,z}=sample.rows[point];
    cursor.current.setCoordinates(toMap(x,z));
  },[sample,point,overview]);
}
