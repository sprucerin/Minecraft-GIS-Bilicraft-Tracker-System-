import {useId, useMemo, useRef, useState, type PointerEvent} from "react";
import {ChartSpline, ChevronDown, Plus, RotateCcw, Trash2, Undo2} from "lucide-react";
import {curvePoints, defaultHeatCurve, fullHeatDepth, heatCurves, heatLevel, heatMapper,
  type HeatCurve, type HeatKnot, type HeatMapping} from "../utils/density";
import {getPaletteGradientLUT} from "../utils/heatmapBaker";
import type {HeatStyle} from "../utils/renderHeat";
import {Help} from "./Help";
import "./heatCurve.css";

const labels: Record<HeatCurve,[string,string]> = {
  exponential: ["指数饱和", "兼顾常走的路线和繁忙区域。"],
  linear: ["线性映射", "按比例着色，便于比较热量。"],
  log: ["对数映射", "提亮零星足迹，方便找偏远路线。"],
  sqrt: ["平方根映射", "稍微提亮支路，保留主次差别。"],
  smoothstep: ["S 形映射", "增强中段对比，突出热点边界。"],
  square: ["平方映射", "淡化零星足迹，突出密集区。"]
};
const examples=heatCurves.map(key=>({
  key,name:labels[key][0],note:labels[key][1],
  points:Array.from({length:41},(_,x)=>x+","+(24-24*heatLevel(fullHeatDepth*x/40,key)/255).toFixed(2)).join(" ")
}));
const clamp=(v:number,lo=0,hi=255)=>Math.max(lo,Math.min(hi,Math.round(v)));
const grid=[0,1,2,3,4].map(i=>i*255/4);

function histogramPath(bins?:Uint32Array){
  if(!bins)return "";
  const max=Math.log1p(Math.max(...bins));
  if(!max)return "";
  let d="";
  bins.forEach((count,i)=>{
    if(count)d+="M"+(i-.5)+" 255V"+(255-235*Math.log1p(count)/max).toFixed(1)+"h1V255Z";
  });
  return d;
}

function Coordinate({name,value,min,max,set}:{
  name:string;value:number;min:number;max:number;set:(v:number)=>void;
}){
  const [draft,edit]=useState<string>();
  return <label>{name}<input type="number" inputMode="numeric" min={min} max={max}
    disabled={min===max} value={draft??value} onChange={e=>edit(e.target.value)}
    onFocus={e=>e.target.select()} onBlur={()=>{
      if(draft && Number.isFinite(+draft))set(clamp(+draft,min,max));
      edit(undefined);
    }} onKeyDown={e=>{
      if(e.key==="Enter")e.currentTarget.blur();
      if(e.key==="Escape"){e.preventDefault();edit(undefined)}
    }}/></label>;
}

type Props={
  curve?:HeatMapping;palette:HeatStyle["colorPalette"];histogram?:Uint32Array;
  frozen:boolean;change:(next:HeatMapping)=>void;
};
type Edit={curve:HeatMapping;index:number};
type Drag={pointer:number;start:HeatKnot;anchor:HeatKnot;index:number;before:Edit;changed:boolean};

export function HeatCurveEditor({curve=defaultHeatCurve,palette,histogram,frozen,change}:Props){
  const id=useId(),custom=typeof curve!=="string",preset=custom?curve.preset:curve;
  const points=curvePoints(curve);
  const [selection,select]=useState(0);
  const [history,remember]=useState<Edit[]>([]);
  const drag=useRef<Drag|null>(null);
  const index=Math.min(selection,points.length-1),point=points[index];
  const min=points[index-1]?points[index-1].x+1:0;
  const max=points[index+1]?points[index+1].x-1:255;
  const endpoint=index===0 || index===points.length-1;
  const bars=useMemo(()=>histogramPath(histogram),[histogram]);
  const ramp=useMemo(()=>getPaletteGradientLUT(palette),[palette]);
  const line=useMemo(()=>{
    const map=heatMapper(curve);
    return Array.from({length:256},(_,x)=>x+","+(255-(x?map(x*fullHeatDepth/255):points[0].y))).join(" ");
  },[curve]);

  function checkpoint(state:Edit={curve,index}){
    remember(prev=>[...prev.slice(-29),state]);
  }
  function undo(){
    const last=history.at(-1);
    if(!last)return;
    remember(history.slice(0,-1));select(last.index);change(last.curve);
  }
  function apply(next:HeatKnot[],i:number){
    select(i);
    const original=curvePoints(preset);
    change(next.length===2 && next.every((p,k)=>p.y===original[k].y)?preset:{preset,points:next});
  }
  function move(i:number,x:number,y:number,save=true){
    const p=points[i];
    x=i===0||i===points.length-1?p.x:clamp(x,points[i-1].x+1,points[i+1].x-1);
    y=clamp(y);
    if(x===p.x && y===p.y)return false;
    if(save)checkpoint();
    apply(points.map((k,j)=>i===j?{x,y}:k),i);
    return true;
  }
  function add(p:HeatKnot){
    const i=points.findIndex(q=>q.x>=p.x);
    checkpoint();
    apply([...points.slice(0,i),p,...points.slice(i)],i);
    return i;
  }
  function addMiddle(){
    let gap=0,x=0;
    for(let i=1;i<points.length;i++){
      const span=points[i].x-points[i-1].x;
      if(span>gap){gap=span;x=Math.round(points[i-1].x+span/2)}
    }
    if(gap>1)add({x,y:heatMapper(curve)(x*fullHeatDepth/255)});
  }
  function remove(){
    if(endpoint)return;
    checkpoint();apply(points.filter((_,k)=>k!==index),index-1);
  }
  function choose(key:HeatCurve){
    if(curve===key)return;
    checkpoint();select(0);change(key);
  }

  function position(e:PointerEvent<SVGSVGElement>){
    const matrix=e.currentTarget.getScreenCTM()!;
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    return {x:p.x,y:255-p.y,scale:matrix.a};
  }
  function start(e:PointerEvent<SVGSVGElement>){
    if(e.button!==0 || drag.current)return;
    const p=position(e);
    if(p.x < -8 || p.x > 263 || p.y < -8 || p.y > 263)return;
    e.preventDefault();
    e.currentTarget.focus({preventScroll:true});
    e.currentTarget.setPointerCapture(e.pointerId);
    let i=-1,dist=e.pointerType==="touch"?16:9;
    points.forEach((k,j)=>{
      const d=Math.hypot(k.x-p.x,k.y-p.y)*p.scale;
      if(d<dist){dist=d;i=j}
    });
    const target={x:clamp(p.x),y:clamp(p.y)};
    if(i<0)i=points.findIndex(k=>k.x===target.x);
    const isNew=i<0;
    if(isNew)i=add(target);
    else select(i);
    drag.current={pointer:e.pointerId,start:p,anchor:isNew?target:points[i],index:i,before:{curve,index},changed:isNew};
  }
  function update(e:PointerEvent<SVGSVGElement>){
    const d=drag.current;
    if(!d || d.pointer!==e.pointerId)return;
    const p=position(e);
    if(move(d.index,d.anchor.x+p.x-d.start.x,d.anchor.y+p.y-d.start.y,false) && !d.changed){
      checkpoint(d.before);d.changed=true;
    }
  }
  function finish(e:PointerEvent<SVGSVGElement>){
    if(drag.current?.pointer===e.pointerId)drag.current=null;
  }

  return <details className="heatMapping" onToggle={e=>{
    const panel=e.currentTarget;
    if(panel.open)panel.scrollIntoView({block:"nearest"});
  }}>
    <summary><ChartSpline/>热力曲线<small>{custom?"自定义":labels[preset][0]}</small><ChevronDown/></summary>
    <div className="curveEditor">
      <div className="curveTools">
        <span>曲线预设</span>
        <Help label="热力映射方式">
          <span className="curveGuide">
            <span>横轴是输入热量，纵轴是输出色阶，范围均为 0–255。灰柱表示该档热量的像素数，按对数显示，不计空白。调曲线只改变着色。</span>
            {examples.map(({key,name,note,points:mini})=>
              <span className="curveExample" key={key} aria-current={key===preset}>
                <svg viewBox="-2 -2 44 28" aria-hidden="true">
                  <path d="M0 0V24H40" fill="none" stroke="currentColor" opacity=".4"/>
                  <polyline points={mini} fill="none" stroke="currentColor" strokeWidth="1.8"/>
                </svg>
                <span><b>{name}{key===preset && (custom?" · 基础曲线":" · 当前")}</b>{note}</span>
              </span>)}
          </span>
        </Help>
        <button className="curveUndo" aria-label="撤销曲线调整" title="撤销曲线调整" disabled={!history.length} onClick={undo}><Undo2/></button>
        <button aria-label="恢复当前预设" title="恢复当前预设" disabled={!custom} onClick={()=>choose(preset)}><RotateCcw/></button>
      </div>
      <div className="curvePresets">
        {examples.map(({key,name,note,points:mini})=>
          <button key={key} onClick={()=>choose(key)} aria-pressed={!custom && key===preset}
            aria-label={name} title={name+" · "+note} data-base={custom && key===preset}>
            <svg viewBox="-2 -2 44 28" aria-hidden="true"><polyline points={mini} fill="none" stroke="currentColor" strokeWidth="3.5"/></svg>
            {name.replace("映射","")}
          </button>)}
      </div>
      <svg className="curvePlot" viewBox="-20 -8 284 284" tabIndex={0} role="group"
        aria-label="热力曲线编辑区" aria-describedby={id+"-hint"}
        onPointerDown={start} onPointerMove={update} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onKeyDown={e=>{
          const n=e.shiftKey?10:1;
          if(e.key==="ArrowLeft")move(index,point.x-n,point.y);
          else if(e.key==="ArrowRight")move(index,point.x+n,point.y);
          else if(e.key==="ArrowUp")move(index,point.x,point.y+n);
          else if(e.key==="ArrowDown")move(index,point.x,point.y-n);
          else if(e.key==="PageUp")select(Math.min(points.length-1,index+1));
          else if(e.key==="PageDown")select(Math.max(0,index-1));
          else if(e.key==="Backspace" || e.key==="Delete")remove();
          else if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="z")undo();
          else if(e.key==="Enter")addMiddle();
          else return;
          e.preventDefault();e.stopPropagation();
        }}>
        <defs>
          <linearGradient id={id+"-palette"} x1="0%" x2="0%" y1="100%" y2="0%">
            {ramp && Array.from({length:33},(_,i)=>{
              const k=Math.round(i*255/32)*4;
              return <stop key={i} offset={i/32} stopColor={"rgb("+ramp[k]+","+ramp[k+1]+","+ramp[k+2]+")"} stopOpacity={ramp[k+3]/255}/>;
            })}
          </linearGradient>
          <linearGradient id={id+"-density"}><stop stopColor="#0d0e11"/><stop offset="1" stopColor="#f1f3f8"/></linearGradient>
        </defs>
        <rect x="-18" width="8" height="255" rx="2" fill={"url(#"+id+"-palette)"}/>
        <rect y="266" width="255" height="7" rx="2" fill={"url(#"+id+"-density)"}/>
        <rect width="255" height="255" fill="var(--bg)"/>
        <path className="curveHistogram" d={bars} aria-label="输入热量直方图"/>
        {grid.map(v=><path key={v} d={"M"+v+" 0V255M0 "+v+"H255"} stroke="#a9b6cb" opacity=".23" fill="none"/>)}
        <path d="M0 255L255 0" stroke="#a9b6cb" strokeDasharray="5 6" opacity=".55"/>
        {custom && <polyline className="curveBase" points={Array.from({length:86},(_,i)=>i*3+","+(255-heatLevel(fullHeatDepth*i/85,preset))).join(" ")}/>}
        {!endpoint && <path d={"M0 "+(255-point.y)+"H"+point.x+"V255"} stroke="var(--gold)" strokeDasharray="4 4" fill="none"/>}
        <polyline className="curveLine" points={line}/>
        {points.map((p,i)=><circle key={i} cx={p.x} cy={255-p.y} r={index===i?6:5}
          className={index===i?"selected":""} aria-label={"输入 "+p.x+"，输出 "+p.y}/>)}
        {!bars && <text x="12" y="23">暂无热量分布</text>}
      </svg>
      <div className="curveCoords">
        <Coordinate name="输入" min={endpoint?point.x:min} max={endpoint?point.x:max} value={point.x} set={x=>move(index,x,point.y)}/>
        <Coordinate name="输出" min={0} max={255} value={point.y} set={y=>move(index,point.x,y)}/>
        <button aria-label="添加控制点" title="添加控制点" onClick={addMiddle} disabled={points.length===256}><Plus/></button>
        <button aria-label="删除控制点" title="删除控制点" disabled={endpoint} onClick={remove}><Trash2/></button>
      </div>
      <small id={id+"-hint"}>{frozen?"热力图已暂停，刷新后应用曲线。":"点击加点，拖动或用方向键微调。"}</small>
    </div>
  </details>;
}
