import {useLayoutEffect,useMemo,useState,type RefObject} from "react";
import {TrainFront, X, MapPin, ChevronDown} from "lucide-react";
import {useTrains,trainLabel} from "./useTrains";
import {isEmpty} from "ol/extent.js";
import {unByKey} from "ol/Observable.js";
import type {Engine} from "../map/engine";
import {paintTracks,setTracks,setStations} from "../map/railLayers";
import {serviceList,stationBounds,type Railway,type RailTarget} from "../map/railway";

export function useRail(engine:RefObject<Engine|null>, data:Railway|undefined, resolution:number, enabled:boolean, world:string,live:boolean,scale:number) {
  const [focus,select]=useState<RailTarget>();
  const [system,filter]=useState("");
  const trains=useTrains(engine,world,data,system,enabled && live);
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
      const hit=(layer:typeof v.rail)=>map.forEachFeatureAtPixel(e.pixel,f=>f,
        {layerFilter:l=>l===layer,hitTolerance:5});
      if(hit(v.radar)||hit(v.markers))return;
      const train=map.forEachFeatureAtPixel(e.pixel,f=>f.get("train") as string|undefined,
        {layerFilter:l=>!!l.get("trains"),hitTolerance:5});
      trains.inspect(train??"");
      if(train){select(undefined);return}
      const station=hit(v.stations)?.get("station") as string|undefined;
      const line=!station && hit(v.rail)?.get("line") as string|undefined;
      select(station?{station}:line && line!=="contact"?{line}:undefined);
    });
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape"){select(undefined);trains.inspect("")}};
    window.addEventListener("keydown",close);
    return ()=>{unByKey(event);window.removeEventListener("keydown",close)};
  },[engine,enabled,data]);

  function locate(target:RailTarget,reset=false) {
    if(!data)return;
    trains.inspect("");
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
  return {focus,system,locate,trains:live?trains:undefined,close:()=>{select(undefined);trains.inspect("")},change:(id:string)=>{filter(id);select(undefined)}};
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
  const {focus,system,locate,trains}=rail;
  const train=trains?.list.find(t=>t.trainId===trains.selected);
  const shown=open||!!focus||!!train;
  useLayoutEffect(()=>{if(focus||train)expand(false)},[focus,train]);
  useLayoutEffect(()=>{
    if(!open)return;
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape")expand(false)};
    window.addEventListener("keydown",close);
    return ()=>window.removeEventListener("keydown",close);
  },[open]);
  const station=focus && "station" in focus?focus.station:undefined;
  const route=focus && "line" in focus?data.lines.get(focus.line):undefined;
  const systems=new Set(open?[...data.lines.values()].map(l=>l.system).filter(s=>s && s!=="contact"):[]);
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
      <div className="row between"><b className="railTitle">{route && badge(route)}{train?"实时列车":station||route?.name||"铁路线路"}</b>
        <button className="icon" aria-label="关闭铁路详情" onClick={()=>{expand(false);rail.close()}}><X/></button></div>
      {train && trains ? <>
        <small>{trainLabel(train)}</small>
        <button className="railFit" aria-pressed={trains.following} onClick={trains.track}><MapPin/>{trains.following?"取消跟随":"跟随列车"}</button>
        {train.lineId && data.lines.has(train.lineId) && <button onClick={()=>locate({line:train.lineId!})}>查看运营线路</button>}
      </> : route ? <small>{data.systems.get(route.system)??route.system} · {route.stations.length} 站{route.ring?" · 环线":""}</small>
        :station && alias?<small>{alias}</small>:station?null
        :<select aria-label="铁路系统" value={system} onChange={e=>rail.change(e.target.value)}>
          <option value="">全部铁路系统</option>
          {[...systems].map(id=><option key={id} value={id}>{data.systems.get(id)??id}</option>)}
        </select>}
      {!route && !train && <small className="serviceCount">{lines.length} 条线路 · {systemCount} 个铁路系统</small>}
      {!focus && !train && trains && <label className="toggle"><span>实时列车{trains.enabled && (trains.offline?" · 暂时离线":" · "+trains.list.length+" 列")}</span>
        <input type="checkbox" checked={trains.enabled} onChange={e=>trains.toggle(e.target.checked)}/></label>}
      {focus && <button className="railFit" onClick={()=>locate(focus)}><MapPin/>{station?"定位车站":"查看整条线路"}</button>}
      {!train && <div className="railList" key={station??route?.id??system}>
        {!focus && trains?.list.map(t=><button key={t.trainId} onClick={()=>{expand(false);trains.inspect(t.trainId)}}><TrainFront/>{trainLabel(t)}</button>)}
        {route ? route.stations.map((name,i)=><button key={i} onClick={()=>locate({station:name})}>
          <i style={{borderColor:route.color}}/>{name}</button>)
        :lines.map(l=><button key={l.id} onClick={()=>locate({line:l.id})}>
          {badge(l)}<span className="lineName">{l.name}</span></button>)}
      </div>}
    </div>}
  </>;
}
