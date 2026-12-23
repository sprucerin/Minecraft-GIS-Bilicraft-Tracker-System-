import {useEffect,useLayoutEffect,useMemo,useState} from "react";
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
import {featureLabels,type Example,type Target} from "../learning";
import {jumpColors,minMoveMs,type AnalysisRule,type ScoreDetail} from "../travel";
import type {JumpVisit} from "../utils/replay";
import {api,fmt,instant} from "../utils/api";
import "./teleportInfo.css";

const titles={speed:"速度与突变",gate:"星门传送",displacement:"位移判定",zone:"传送区识别",back:"/back 指令识别"};
const xyz=(p:Point)=>"X "+p.x+"　Y "+p.y+"　Z "+p.z;

const points=(n:number)=>Math.abs(n)<.05?"0":(n>0?"+":"−")+Math.abs(n).toFixed(1);
export function ScoreCard({detail:d,rule,color}:{detail:ScoreDetail;rule:AnalysisRule;color:string}){
  const refs=d.prediction?.references;
  const referenceSpeed=refs?.velocity??rule.speed;
  const referenceDistance=refs?.distance??rule.displacement;
  const radius=refs?.radius??rule.radius;
  const gate=radius?d.gateMissing || !rule.catalog?"星门数据不可用":
    d.gateFrom==null && d.gateTo==null?"半径 "+fmt(radius)+" 米内无星门":
      [d.gateFrom!=null?"起点 "+fmt(d.gateFrom)+" 米":"",d.gateTo!=null?"终点 "+fmt(d.gateTo)+" 米":"",
        d.sameGate?"同一星门":d.sameGate===false?"不同星门":""].filter(Boolean).join(" · "):"未启用";
  const zone=rule.zones?[d.zoneFrom && "起点 "+d.zoneFrom,d.zoneTo && "终点 "+d.zoneTo].filter(Boolean).join(" · ") || "两端均在区外":"未启用";
  const back=rule.back?d.match?"前 "+d.match.rank+" 次候选 · "+fmt(d.match.seconds)+" 秒前 · 相距 "+fmt(d.match.meters)+" 米 · 历史 "+d.match.score+" 分":"未匹配历史起点":"未启用";
  const rail=d.railway?"位置与走向 "+fmt(100*d.railway.alignment)+"% · 沿线 "+fmt(d.railway.route)+" 米 · 需 "+fmt(d.railway.speed)+" 米/秒":
    d.railAvailable?"无匹配的连通线路":"本世界无铁路数据";
  const continuous=d.angle==null?"无可比较的相邻方向":"同向与速度一致度 "+fmt(d.coherence*100)+"%";
  const groups=[
    {label:"移动特征",value:d.speed+d.displacement,rows:[
      ["速度",d.speed,"参考 "+fmt(referenceSpeed)+" 米/秒"],
      ["位移",d.displacement,Number.isFinite(referenceDistance)?"参考 "+fmt(referenceDistance!)+" 米":"未启用"]]},
    {label:"轨迹突变",value:d.spike+d.turn,rows:[
      ["速度突变",d.spike,(d.extreme?"极端速度":"相对突增")+" · "+(d.median==null?"无可用邻段":d.neighbors+" 段中位 "+fmt(d.median)+" 米/秒")],
      ["方向突变",d.turn,d.angle==null?"无可用方向":"平均转角 "+fmt(d.angle)+"°"]]},
    {label:"传送机制",value:d.mechanism,note:"最高项 + 次高项 × 15%，上限 44",rows:[
      ["星门",d.gate,gate],["传送区",d.zone,zone],["/back",d.back,back]]},
    {label:"正常移动",value:-d.deduction,note:"较强项 + 较弱项 × 15%",rows:[
      ["连续性",-d.continuous,continuous],["铁路",-d.rail,rail]]}
  ] as const;
  return <section className="scoreCard" aria-label="传送评分">
    <div className="scoreTotal"><strong style={{color}}>{d.score}<small> / 100 分</small></strong>
      <span>判定阈值 {rule.threshold} 分</span></div>
    <div className="scoreGauge"><div style={{width:d.score+"%",background:color}}/><span style={{left:rule.threshold+"%"}}/></div>
    {d.prediction && <div className="scoreGroup">
      <div><b>{d.prediction.mode==="tree"?"LightGBM":"自动优化"}</b><small>原规则 {d.prediction.base} 分</small></div>
      {refs && <small>星门半径 {fmt(refs.radius)} 米 · /back 半衰期 {fmt(refs.halfLife)} 秒</small>}
      {d.prediction.contributions && <>
        <small>SHAP 贡献 · 对数几率，正值支持传送，负值支持移动</small>
        <div><span>基准</span><span>{d.prediction.bias?.toFixed(3)}</span></div>
        {d.prediction.contributions.map(([k,n])=><div key={k}><span>{featureLabels[k]}</span><span>{n>0?"+":""}{n.toFixed(3)}</span></div>)}
      </>}
      {d.prediction.mode==="tree" && <small>下方为原始规则的对照分数</small>}
    </div>}
    {groups.map(g=><div key={g.label} className="scoreGroup">
      <div><b>{g.label}</b>{"note" in g && <small>{g.note}</small>}<b>{points(g.value)}</b></div>
      {g.rows.map(([label,n,reason])=><div key={label}>
        <span>{label}</span><small>{reason}</small><span>{points(n)}</span>
      </div>)}
    </div>)}
  </section>;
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
export function TeleportInfo({selection,engine,paths,close,annotate,filter}:{
  filter:string;annotate:(t:Target)=>void;
  selection:JumpSelection;engine:Engine;paths:ReturnType<typeof groupLayers>;close:()=>void;
}){
  const [index,show]=useState(0);
  const items=selection.items;
  const item=items[index]??items[0],{a,b,kind,name}=item;
  const color=jumpColors[kind];
  const [detail,receive]=useState<{item:JumpVisit;score?:ScoreDetail}>();
  const needsExplanation=b.analysis?.prediction?.mode==="tree" && b.id!=null;
  useEffect(()=>{
    if(!needsExplanation)return;
    const controller=new AbortController(),{signal}=controller;
    const params=new URLSearchParams({name,id:String(b.id),time:String(b.timestamp)});
    api<Example>("learning/example?"+filter+"&"+params,{signal}).then(result=>{
      if(!signal.aborted)receive({item,score:result.detail.score===b.analysis?.score?result.detail:undefined});
    }).catch(()=>{if(!signal.aborted)receive({item})});
    return ()=>controller.abort();
  },[item,filter,needsExplanation,name,b]);
  const inspected=detail?.item===item?detail:undefined;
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
        <b style={{color}}><i style={{borderColor:color}}/>{titles[kind]}</b>
        <button className="icon" aria-label="关闭传送详情" onClick={close}><X/></button>
      </div>
      <div className="row between"><strong>{name} · {a.world}</strong>
        {b.id!=null && <button onClick={()=>annotate({name,id:b.id!,time:b.timestamp})}>标注这次传送</button>}
      </div>
      <div className="jumpFacts"><span>位移<b>{fmt(meters)} 米</b></span><span>耗时<b>{seconds} 秒</b></span>
        <span>速度<b>{seconds>0?fmt(meters/seconds)+" 米/秒":"—"}</b></span></div>
      {seconds*1000<minMoveMs && b.analysis && <small>间隔过短，计分速度按 {minMoveMs} 毫秒折算为 {fmt(meters*1000/minMoveMs)} 米/秒。</small>}
      {needsExplanation && !inspected?.score && <small>{inspected?"无法还原该时刻的模型解释，请刷新轨迹。":"正在读取模型解释…"}</small>}
      {typeof item.rule!=="number" && b.analysis && <ScoreCard detail={inspected?.score??b.analysis} rule={item.rule} color={color}/>}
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
