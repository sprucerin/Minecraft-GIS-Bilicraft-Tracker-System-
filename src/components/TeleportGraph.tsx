import {useLayoutEffect,useMemo,useRef,useState} from "react";
import {Maximize,Minus,Plus,Share2} from "lucide-react";
import type {TeleportNetwork} from "../travelStats";
import {networkLayout,volume,type Vertex} from "../utils/teleportGraph";
import {fmt} from "../utils/api";
import {attachGraph,colors,placeLabel,type Focus} from "./teleportCanvas";
import {Help} from "./Help";
import "./teleportGraph.css";

const kinds={gate:"星门",zone:"传送区"};
function Readout({item,hover}:{item:NonNullable<Focus>;hover:boolean}){
  if("place" in item)return <>
    <b style={{color:colors[item.place.kind]}}>{placeLabel(item)}</b>
    <span>{item.place.world} · {item.place.gateCount?"合并 "+item.place.gateCount+" 座同名星门":kinds[item.place.kind]}</span>
    <span>出发 {fmt(item.departures)} 次　到达 {fmt(item.arrivals)} 次</span>
  </>;
  const {source,target,forward,reverse,meters}=item;
  return <>
    <span>{hover?source.place.world:"最常用连接"}</span>
    <b>{placeLabel(source)} {source!==target && <>↔ {placeLabel(target)}</>}</b>
    <strong>{fmt(volume(item))} 次</strong>
    {source!==target && <span>→ {fmt(forward)}　← {fmt(reverse)}　{source.place.gateCount || target.place.gateCount?"平均相距约":"相距约"} {fmt(meters)} 米</span>}
  </>;
}

type Controller=ReturnType<typeof attachGraph>;
function Diagram({data,world}:{data:TeleportNetwork;world:string}){
  const element=useRef<HTMLCanvasElement>(null),controls=useRef<Controller>(undefined);
  const last=useRef<{nodes:Vertex[];view:ReturnType<Controller["view"]>}>({nodes:[],view:undefined});
  const [focus,inspect]=useState<Focus>();
  // A new statistics snapshot need not restart a settled diagram.
  const signature=useMemo(()=>JSON.stringify(data),[data]);
  const layout=useMemo(()=>networkLayout(data,world,last.current.nodes),[signature,world]);
  useLayoutEffect(()=>{
    inspect(undefined);
    const controller=attachGraph(element.current!,layout,inspect,last.current.view);
    last.current.nodes=layout.nodes;
    controls.current=controller;
    return ()=>{
      last.current.view=controller.view();
      controller.dispose();
    };
  },[layout]);
  const top=layout.links.at(-1);
  return <>
    <div className="networkKey">
      <span>{fmt(layout.nodes.length)} 个地点 · {fmt(layout.links.length)} 条连接 · {fmt(layout.trips)} 次传送</span>
      {(["gate","zone"] as const).map(kind=><span key={kind}><i style={{background:colors[kind]}}/>{kinds[kind]}</span>)}
    </div>
    <div className="networkPlot">
      <canvas ref={element} role="img" aria-label="传送网络图，可拖动地点，悬停查看往返次数"/>
      <div className="networkTools">
        <button className="icon" title="放大网络" onClick={()=>controls.current?.zoom(1.35)}><Plus/></button>
        <button className="icon" title="缩小网络" onClick={()=>controls.current?.zoom(1/1.35)}><Minus/></button>
        <button className="icon" title="适应窗口" onClick={()=>controls.current?.reset()}><Maximize/></button>
      </div>
    </div>
    <div className="networkReadout">{top && <Readout item={focus??top} hover={!!focus}/>}</div>
  </>;
}

export default function TeleportGraph({data}:{data:TeleportNetwork}){
  const worlds=[...new Set(data.places.map(p=>p.world))].sort();
  const [chosen,setWorld]=useState("");
  const world=worlds.includes(chosen)?chosen:"";
  return <section className="panel teleportGraph">
    <div className="row between">
      <h2><Share2/>传送网络<Help label="传送网络">
        仅统计起点和终点均匹配到星门或传送区的传送。同一世界的同名星门及其同名传送区合并为一个星门节点，出发和到达次数分别相加。往返共用一条线，环线表示同一节点内的传送。节点越大，经过的次数越多。连线长度参考平均水平距离，方向和位置不对应真实地图。
      </Help></h2>
      {worlds.length>1 && <select aria-label="传送网络世界" value={world} onChange={e=>setWorld(e.target.value)}>
        <option value="">全部世界</option>
        {worlds.map(w=><option key={w}>{w}</option>)}
      </select>}
      <small>拖动节点或空白处 · 连线越粗越亮，往返越频繁</small>
    </div>
    <Diagram key={world} world={world} data={data}/>
  </section>;
}
