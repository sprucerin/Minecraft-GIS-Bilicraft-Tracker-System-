import {useState,type PointerEvent} from "react";
import {ChevronRight} from "lucide-react";
import "./strokePad.css";

type Values={width:number;alpha:number};
type Props=Values & {label:string;change:(width:number,alpha:number)=>void};
const clamp=(v:number,min:number,max:number)=>Math.min(max,Math.max(min,v));
const dots=Array.from({length:121},(_,i)=>({x:i%11,y:Math.floor(i/11)}));

export function StrokePad({label,width,alpha,change}:Props){
  // Preview locally while dragging. Only rebuild the map's geometries on release.
  const [preview,set]=useState<Values>();
  const w=preview?.width??width, a=preview?.alpha??alpha;
  const col=w/25-1, row=Math.round(10-a/10);
  function position(e:PointerEvent<HTMLDivElement>){
    const r=e.currentTarget.getBoundingClientRect();
    const x=clamp(Math.round((e.clientX-r.left)*11/r.width-.5),0,10);
    const y=clamp(Math.round((e.clientY-r.top)*11/r.height-.5),0,10);
    return {width:(x+1)*25,alpha:100-y*10};
  }
  return <details className="settingDisclosure strokeControl">
    <summary><ChevronRight aria-hidden/><span>{label}宽度与不透明度</span><output>{w}% · {a}%</output></summary>
    <div className="strokePad" role="group" aria-label={label+"样式"} tabIndex={0}
      aria-description="左右键调整宽度，上下键调整不透明度"
      onKeyDown={e=>{
        const dx=Number(e.key==="ArrowRight")-Number(e.key==="ArrowLeft");
        const dy=Number(e.key==="ArrowUp")-Number(e.key==="ArrowDown");
        if(!dx&&!dy)return;
        e.preventDefault();
        change(clamp(width+dx*25,25,275),clamp(alpha+dy*5,0,100));
      }}
      onPointerDown={e=>{
        if(e.button!==0 || !e.isPrimary)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        set(position(e));
      }}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))set(position(e))}}
      onLostPointerCapture={()=>set(undefined)}
      onPointerUp={e=>{
        if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
        const v=position(e);
        set(undefined);change(v.width,v.alpha);
      }}>
      {dots.map(({x,y},i)=><i key={i} style={{width:3+x*.65,opacity:x===col || y===row?1:.12+(10-y)*.027}}/>)}
      <b style={{left:(col+.5)*100/11+"%",top:(row+.5)*100/11+"%"}}/>
    </div>
    <small>向右加宽，向上更不透明</small>
  </details>;
}

export function ColorField({label,value,change}:{label:string;value:string;change:(v:string)=>void}){
  const [draft,set]=useState<string>();
  const valid=(s:string)=>/^#?[\da-f]{6}$/i.test(s);
  function edit(s:string){
    set(s);
    if(valid(s))change("#"+s.replace("#","").toLowerCase());
  }
  return <span className="colorField">
    <input type="color" aria-label={label+"色板"} value={value} onChange={e=>{set(undefined);change(e.target.value)}}/>
    <input aria-label={label+"颜色代码"} maxLength={7} spellCheck={false} value={draft??value}
      aria-invalid={draft!==undefined&&!valid(draft)} onBlur={()=>set(undefined)}
      onChange={e=>edit(e.target.value.trim())} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur()}}/>
  </span>;
}
