import {type ReactNode,useLayoutEffect,useMemo,useState} from "react";
import {createPortal} from "react-dom";
import {ChevronLeft,ChevronRight,CirclePlay,Flag,X} from "lucide-react";
import Feature from "ol/Feature.js";
import Overlay from "ol/Overlay.js";
import LineString from "ol/geom/LineString.js";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import {Stroke,Style} from "ol/style.js";
import {liveVectors} from "../map/vectorOptions";
import type {Engine} from "../map/engine";
import type {groupLayers} from "../map/playback";
import {toMap} from "../map/coordinates";
import {distance,type Point} from "../shared";
import {jumpColors,jumpTitles} from "../travel";
import type {JumpVisit} from "../utils/replay";
import {fmt,instant} from "../utils/api";
import "./teleportInfo.css";

const xyz=(p:Point)=>"X "+p.x+"　Y "+p.y+"　Z "+p.z;

export function JumpScore({score,threshold,color}:{score:number;threshold:number;color:string}){
  return <>
    <div className="scoreTotal"><strong style={{color}}>{score}<small> / 100 分</small></strong>
      <span>判定阈值 {threshold} 分</span></div>
    <div className="scoreGauge"><div style={{width:score+"%",background:color}}/><span style={{left:threshold+"%"}}/></div>
  </>;
}

function Pin({engine,point,end}:{engine:Engine;point:Point;end?:boolean}){
  const node=useMemo(()=>document.createElement("div"),[]);
  useLayoutEffect(()=>{
    const pin=new Overlay({element:node,position:toMap(point.x,point.z),stopEvent:false,
      positioning:end?"top-center":"bottom-center",offset:[0,end?3:-3]});
    engine.map.addOverlay(pin);
    return ()=>{engine.map.removeOverlay(pin);pin.dispose()};
  },[engine,node,point,end]);
  return createPortal(<div className={"jumpPin"+(end?" arrival":"")}>
    {end?<><Flag/>终点</>:<><CirclePlay/>起点</>}
  </div>,node);
}

export type JumpSelection={items:JumpVisit[];left:boolean};
export type JumpProps={
  selection:JumpSelection;engine:Engine;paths:ReturnType<typeof groupLayers>;close:()=>void;
};
export function JumpDetails({selection,engine,paths,close,action,explain}:JumpProps & {
  action?:(item:JumpVisit)=>ReactNode;
  explain?:(item:JumpVisit,color:string)=>ReactNode;
}){
  const [index,show]=useState(0);
  const items=selection.items;
  const item=items[index]??items[0],{a,b,kind,name}=item;
  const color=jumpColors[kind];
  const route=b.jump?.route??b.analysis?.route;
  useLayoutEffect(()=>{show(0)},[selection]);
  useLayoutEffect(()=>{
    const original=paths.layers.map(layer=>layer.getOpacity());
    paths.layers.forEach((layer,i)=>layer.setOpacity(original[i]*.16));
    const geometry=new LineString([toMap(a.x,a.z),toMap(b.x,b.z)]);
    const layer=new VectorLayer({...liveVectors,zIndex:19,source:new VectorSource({wrapX:false,features:[new Feature(geometry)]}),
      style:[
        new Style({stroke:new Stroke({width:8,color:"#08111fce"})}),
        new Style({stroke:new Stroke({width:4,color,lineDash:[10,7]})})
      ]});
    engine.map.addLayer(layer);
    return ()=>{
      paths.layers.forEach((l,i)=>l.setOpacity(original[i]));
      engine.map.removeLayer(layer);
      layer.getSource()?.dispose();
      layer.dispose();
    };
  },[engine,paths,a,b,color]);
  const seconds=(b.timestamp-a.endTime)/1000,meters=distance(a,b);
  return <>
    <Pin point={a} engine={engine}/><Pin point={b} engine={engine} end/>
    <div role="region" aria-label="传送详情" className={"jumpInfo"+(selection.left?" left":"")}>
      <div className="row between">
        <b style={{color}}><i style={{borderColor:color}}/>{jumpTitles[kind]}</b>
        <button className="icon" aria-label="关闭传送详情" onClick={close}><X/></button>
      </div>
      <div className="row between"><strong>{name} · {a.world}</strong>
        {action?.(item)}
      </div>
      {route && <strong className="jumpRoute" style={{color}}>{route}</strong>}
      <div className="jumpFacts"><span>位移<b>{fmt(meters)} 米</b></span><span>耗时<b>{seconds} 秒</b></span>
        <span>速度<b>{seconds>0?fmt(meters/seconds)+" 米/秒":"—"}</b></span></div>
      {explain ? explain(item,color) : b.jump && typeof item.rule!=="number" &&
        <section className="scoreCard" aria-label="传送评分">
          <JumpScore score={b.jump.score} threshold={item.rule.threshold} color={color}/>
        </section>}
      {[a,b].map((p,i)=><div className="jumpEnd" key={i}>
        {i?<Flag/>:<CirclePlay/>}
        <div>{i?"终点":"起点"} · {instant(i?b.timestamp:a.endTime)}<small>{xyz(p)}</small></div>
      </div>)}
      {items.length>1 && <div className="row between">
        <button className="icon" aria-label="上一条传送" disabled={!index} onClick={()=>show(index-1)}><ChevronLeft/></button>
        <small>附近传送 {index+1} / {items.length}</small>
        <button className="icon" aria-label="下一条传送" disabled={index+1>=items.length} onClick={()=>show(index+1)}><ChevronRight/></button>
      </div>}
    </div>
  </>;
}
