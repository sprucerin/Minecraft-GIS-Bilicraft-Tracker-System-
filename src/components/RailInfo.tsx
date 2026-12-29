import {useLayoutEffect,useMemo,useState,type RefObject} from "react";
import {TrainFront, X, MapPin, ChevronDown} from "lucide-react";
import {isEmpty} from "ol/extent.js";
import {unByKey} from "ol/Observable.js";
import type {Engine} from "../map/engine";
import {paintTracks,setTracks,setStations} from "../map/railLayers";
import {isServiceLine,railFocus,serviceList,stationBounds,type Railway,type RailTarget} from "../map/railway";

export function useRail(engine:RefObject<Engine|null>, data:Railway|undefined, resolution:number, enabled:boolean, world:string,scale:number) {
  const [target,select]=useState<RailTarget>();
  const focus=data && railFocus(data,target);
  const [system,filter]=useState("");
  useLayoutEffect(()=>{if(!enabled){select(undefined);filter("")}},[enabled]);
  useLayoutEffect(()=>{select(undefined);filter("")},[world]);
  useLayoutEffect(()=>{
    const v=engine.current!.vectors;
    setTracks(v,enabled?data:undefined);
  },[engine,enabled,data]);
  useLayoutEffect(()=>{
    if(data && enabled)paintTracks(engine.current!.vectors,data,focus,system,scale);
  },[engine,enabled,data,focus,system,scale]);
  useLayoutEffect(()=>{
    setStations(engine.current!.vectors,enabled?data:undefined,resolution,focus,system,scale);
  },[engine,enabled,data,resolution,focus,system,scale]);
  useLayoutEffect(()=>{
    if(!enabled || !data)return;
    const {map,drag,pick,vectors:v}=engine.current!;
    const event=map.on("singleclick",e=>{
      if(!pick.getActive() || drag.getActive())return;
      const hit=(layer:typeof v.rail)=>map.forEachFeatureAtPixel(e.pixel,f=>
        layer===v.rail && !isServiceLine(data.lines.get(f.get("line")))?undefined:f,
        {layerFilter:l=>l===layer,hitTolerance:5});
      if(hit(v.radar)||hit(v.markers))return;
      const station=hit(v.stations)?.get("station") as string|undefined;
      const line=!station && hit(v.rail)?.get("line") as string|undefined;
      select(station?{station}:line?{line}:undefined);
    });
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape")select(undefined)};
    window.addEventListener("keydown",close);
    return ()=>{unByKey(event);window.removeEventListener("keydown",close)};
  },[engine,enabled,data]);

  function locate(target:RailTarget,reset=false) {
    if(!data || !railFocus(data,target))return;
    if(reset)filter("");
    select(target);
    const station="station" in target;
    const extent=station?stationBounds(data,target.station):data.lines.get(target.line)?.bounds;
    if(!extent || isEmpty(extent))return;
    const map=engine.current!.map;
    const [w,h]=map.getSize()!;
    const margin=Math.min(60,w*.1,h*.1);
    const view=map.getView();
    view.cancelAnimations();
    view.fit(extent,{duration:380,minResolution:station?1:.25,
      padding:[Math.min(110,h*.25),margin,margin,w>790?364:margin]});
  }
  return {focus,system,locate,close:()=>select(undefined),change:(id:string)=>{filter(id);select(undefined)}};
}

function LineBadge({src,name,color}:{src?:string;name:string;color:string}) {
  const [failed,fail] = useState("");
  return <span className="lineBadge" title={name}>
    <span className="systemLogo">{src && src!==failed
      ? <img src={src} decoding="async" loading="lazy" alt={name} onError={()=>fail(src)}/>
      : <span aria-label={name}>{Array.from(name)[0] || "铁"}</span>}
    </span>
    <span className="lineSwatch" style={{background:color}}/>
  </span>;
}

export function RailInfo({data,rail,mapId}:{mapId:string;data:Railway;rail:ReturnType<typeof useRail>}) {
  const [open,expand]=useState(false);
  const {focus,system,locate}=rail;
  const shown=open||!!focus;
  useLayoutEffect(()=>{if(focus)expand(false)},[focus]);
  useLayoutEffect(()=>{
    if(!open)return;
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape")expand(false)};
    window.addEventListener("keydown",close);
    return ()=>window.removeEventListener("keydown",close);
  },[open]);
  const station=focus && "station" in focus?focus.station:undefined;
  const route=focus && "line" in focus?data.lines.get(focus.line):undefined;
  const systems=new Set(open?[...data.lines.values()].filter(isServiceLine).map(l=>l.system).filter(Boolean):[]);
  const {lines,systemCount}=useMemo(()=>serviceList(data,station,system),[data,station,system]);
  const badge=(l:typeof lines[number])=><LineBadge name={data.systems.get(l.system)||l.system||"铁路"}
    color={l.color} src={data.logos.has(l.system)?"/api/railway/systems/logo?id="+encodeURIComponent(l.system)+"&map="+mapId:undefined}/>;
  const alias=station && data.stations.find(s=>s.name===station)?.alias;
  return <>
    <button className="frameButton railButton" aria-label="铁路线路" aria-expanded={shown}
      onClick={()=>{expand(!shown);rail.close()}}>
      <TrainFront/><span>铁路线路<small>{system?data.systems.get(system)??system:"全部系统"}</small></span><ChevronDown/>
    </button>
    {shown && <div role="region" className="railInfo" aria-label="铁路详情">
      <div className="row between"><b className="railTitle">{route && badge(route)}{station||route?.name||"铁路线路"}</b>
        <button className="icon" aria-label="关闭铁路详情" onClick={()=>{expand(false);rail.close()}}><X/></button></div>
      {route ? <small>{data.systems.get(route.system)??route.system} · {route.stations.length} 站{route.ring?" · 环线":""}</small>
        :station && alias?<small>{alias}</small>:station?null
        :<select aria-label="铁路系统" value={system} onChange={e=>rail.change(e.target.value)}>
          <option value="">全部铁路系统</option>
          {[...systems].map(id=><option key={id} value={id}>{data.systems.get(id)??id}</option>)}
        </select>}
      {!route && <small className="serviceCount">{lines.length} 条线路 · {systemCount} 个铁路系统</small>}
      {focus && <button className="railFit" onClick={()=>locate(focus)}><MapPin/>{station?"定位车站":"查看整条线路"}</button>}
      <div className="railList" key={station??route?.id??system}>
        {route ? route.stations.map((name,i)=><button key={i} onClick={()=>locate({station:name})}>
          <i style={{borderColor:route.color}}/>{name}</button>)
        :lines.map(l=><button key={l.id} onClick={()=>locate({line:l.id})}>
          {badge(l)}<span className="lineName">{l.name}</span></button>)}
      </div>
    </div>}
  </>;
}
