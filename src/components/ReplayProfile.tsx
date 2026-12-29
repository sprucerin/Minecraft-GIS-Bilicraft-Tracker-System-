import {useEffect,useMemo,useRef,useState} from "react";
import {fmt,instant} from "../utils/api";
import {atTime,type RecordSet} from "../utils/replay";
import {replayProfile} from "../utils/replayProfile";
import {speedAt,type playbackAxis} from "../utils/track";
import type {TravelRule} from "../travel";

export type ProfileLayers={speed:boolean;altitude:boolean};
const colors={speed:"#ffda5c",altitude:"#82c5ff"};

export function ReplayProfile({record,rule,axis,start,span,layers,pos,move}:{
  record:RecordSet;rule:TravelRule;axis:ReturnType<typeof playbackAxis>;start:number;span:number;
  layers:ProfileLayers;pos:number;move:(time:number,world?:string)=>void;
}){
  const rows=record.trajectory;
  const canvas=useRef<HTMLCanvasElement>(null);
  const [hover,setHover]=useState<number>();
  const graph=useMemo(()=>replayProfile(rows,rule,axis,start,span),[rows,rule,axis,start,span]);
  // Only redraw for changes in data, visible interval, layers or canvas size.
  // Playback and pointer movement update the overlay independently.
  useEffect(()=>{
    const el=canvas.current!;
    const draw=()=>{
      const w=el.clientWidth,h=el.clientHeight;
      if(!w || !h)return;
      const ratio=Math.min(devicePixelRatio,2);
      el.width=Math.round(w*ratio);el.height=Math.round(h*ratio);
      const ctx=el.getContext("2d")!;
      ctx.scale(ratio,ratio);
      ctx.lineWidth=1.6;
      ctx.lineJoin="round";
      for(const key of ["altitude","speed"] as const){
        if(!layers[key])continue;
        ctx.strokeStyle=colors[key];
        ctx.beginPath();
        for(const s of graph.segments){
          const a=h*(key==="speed"?graph.speedY(s.v):graph.altitudeY(s.y0));
          const b=key==="speed"?a:h*graph.altitudeY(s.y1);
          if(s.join)ctx.lineTo(w*s.x0,a);
          else ctx.moveTo(w*s.x0,a);
          ctx.lineTo(w*s.x1,b);
        }
        ctx.stroke();
      }
    };
    const resize=new ResizeObserver(draw);
    resize.observe(el);
    return ()=>resize.disconnect();
  },[graph,layers]);
  const fraction=(e:React.MouseEvent<HTMLCanvasElement>)=>{
    const r=e.currentTarget.getBoundingClientRect();
    return Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
  };
  const time=hover===undefined?undefined:axis.time(start+hover*span);
  const frame=time===undefined?null:atTime(rows,time,rule,false);
  const fix=frame && !frame.gap?frame:null;
  const v=speedAt(rows,fix,rule);
  const {segments,peak,low,high}=graph;
  const range=segments.length>0;
  return <div className="replayProfile">
    <div className="profileReadout">
      {time!==undefined && <time>{instant(time)}</time>}
      {time!==undefined && !fix?<span>{frame?.teleport?"传送中":"无定位"}</span>:
        !range && !fix?<span>当前视野没有连续轨迹</span>:<>
          {layers.speed && <span style={{color:colors.speed}}>速度 {fix?fmt(v):"0 – "+fmt(peak)} 米/秒</span>}
          {layers.altitude && <span style={{color:colors.altitude}}>海拔 {fix?fmt(fix.y):low===high?fmt(low):fmt(low)+" – "+fmt(high)} 米</span>}
        </>}
    </div>
    <div className="profilePlot">
      <canvas ref={canvas} aria-label={record.name+" 的回放曲线"} onPointerMove={e=>setHover(fraction(e))}
        onPointerDown={e=>setHover(fraction(e))} onPointerLeave={e=>{if(e.pointerType==="mouse")setHover(undefined)}}
        onClick={e=>{
          const t=axis.time(start+span*fraction(e));
          const cursor=atTime(rows,t,rule,false);
          move(t,cursor && !cursor.gap?cursor.world:undefined);
        }}/>
      <i className="timeNeedle" style={{left:100*(pos-start)/span+"%"}}/>
      {hover!==undefined && <i className="profileCross" style={{left:hover*100+"%"}}>
        {fix && range && layers.speed && <b style={{top:100*graph.speedY(v)+"%",background:colors.speed}}/>}
        {fix && range && layers.altitude && <b style={{top:100*graph.altitudeY(fix.y)+"%",background:colors.altitude}}/>}
      </i>}
    </div>
  </div>;
}
