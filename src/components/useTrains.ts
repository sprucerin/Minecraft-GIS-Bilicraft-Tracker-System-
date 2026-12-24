import {useEffect,useRef,useState,type RefObject} from "react";
import Feature from "ol/Feature.js";
import Point from "ol/geom/Point.js";
import { liveVectors } from "../map/vectorOptions";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import {Style,RegularShape,Stroke,Fill} from "ol/style.js";
import type {Engine} from "../map/engine";
import {toMap} from "../map/coordinates";
import {api} from "../utils/api";
import type {Railway} from "../map/railway";

type Train = {
  trainId:string;world:string;lineId?:string;lineName?:string;trainName?:string;express?:boolean;
  head:{x:number;z:number;yaw:number};speedKph:number;destination?:string;
};
export function trainLabel(t:Train) {
  return [t.trainName||t.lineName||(t.express?"快速列车":"列车"),t.destination && "往 "+t.destination,
    Number.isFinite(t.speedKph) && Math.round(t.speedKph)+" km/h"].filter(Boolean).join(" · ");
}

// Live telemetry is opt-in. It never enters the historical replay or export.
export function useTrains(engine:RefObject<Engine|null>,world:string,network:Railway|undefined,system:string,active:boolean) {
  const [enabled,toggle]=useState(false);
  const [list,set]=useState<Train[]>([]);
  const [offline,fail]=useState(false);
  const [selected,select]=useState("");
  const [following,follow]=useState(false);
  const tracked=useRef("");
  tracked.current=following?selected:"";
  useEffect(()=>{
    select("");follow(false);set([]);fail(false);
    if(!active || !enabled || !network)return;
    const {map}=engine.current!;
    const controller=new AbortController();
    const source=new VectorSource<Feature<Point>>({wrapX:false});
    const layer=new VectorLayer({ ...liveVectors,source,zIndex:7,properties:{trains:true}});
    map.addLayer(layer);
    let timer:number,frame=0,lastSuccess=0;
    function apply(trains:Train[]) {
      if(!trains.length && source.isEmpty())return;
      const current=new Set(trains.map(t=>t.trainId));
      set(trains);
      select(id=>current.has(id)?id:"");
      if(!current.has(tracked.current))follow(false);
      for(const f of source.getFeatures())if(!current.has(String(f.getId())))source.removeFeature(f);
      const moving:{point:Point;from:number[];to:number[];id:string}[]=[];
      for(const train of trains){
        const {x,z,yaw}=train.head;
        const to=toMap(x,z);
        let f=source.getFeatureById(train.trainId);
        if(!f){
          f=new Feature(new Point(to));
          f.setId(train.trainId);
          source.addFeature(f);
        }
        f.setProperties({train:train.trainId,label:trainLabel(train)});
        f.setStyle(new Style({image:new RegularShape({
          points:3,radius:12,rotation:Math.PI+(Number.isFinite(yaw)?yaw*Math.PI/180:0),
          fill:new Fill({color:train.express?"#ffb94e":"#4ce6cd"}),stroke:new Stroke({width:2,color:"#0d1622"})
        })}));
        const point=f.getGeometry()!, from=point.getCoordinates();
        moving.push({point,from,to,id:train.trainId});
      }
      cancelAnimationFrame(frame);
      const start=performance.now();
      function animate(now:number) {
        const t=Math.max(0,Math.min(1,(now-start)/650));
        for(const m of moving) {
          const xy=m.from.map((n,i)=>n+(m.to[i]-n)*t);
          m.point.setCoordinates(xy);
          const view=map.getView();
          if(tracked.current===m.id && !view.getInteracting() && !view.getAnimating())view.setCenter(xy);
        }
        if(t<1 && moving.length)frame=requestAnimationFrame(animate);
      }
      if(moving.length)frame=requestAnimationFrame(animate);
    }
    async function update(){
      try {
        if(document.hidden)return;
        const data=await api<Train[]>("railway/trains",{signal:controller.signal});
        if(controller.signal.aborted)return;
        const trains=data.filter(t=>t?.world===world && typeof t.trainId==="string" &&
          Number.isFinite(t.head?.x) && Number.isFinite(t.head?.z) &&
          (!system || network?.lines.get(t.lineId??"")?.system===system));
        apply(trains);
        lastSuccess=Date.now();
        fail(false);
      }catch{
        if(!controller.signal.aborted){fail(true);if(Date.now()-lastSuccess>15000)apply([])}
      }finally{
        if(!controller.signal.aborted)timer=window.setTimeout(update,5000);
      }
    }
    void update();
    return ()=>{
      controller.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      map.removeLayer(layer);
      source.dispose();
      layer.dispose();
    };
  },[active,enabled,world,system,network,engine]);
  function inspect(id:string) {
    follow(false);
    select(id);
  }
  function track() {
    const train=list.find(t=>t.trainId===selected);
    if(train && !following) engine.current!.map.getView().animate({center:toMap(train.head.x,train.head.z),duration:300});
    follow(!following);
  }
  return {list,enabled,toggle,offline,selected,inspect,following,track};
}
