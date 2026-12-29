import {useEffect,useMemo,useRef,useState} from "react";
import {ChevronsLeft,ChevronsRight,Gauge,Mountain,ZoomIn,ZoomOut} from "lucide-react";
import {clock,date,instant} from "../utils/api";
import {RangeInput} from "./RangeInput";
import {lastWhere,eventLabels,type EventKind,type RecordSet,type ReplayPlayer,type Span} from "../utils/replay";
import type {playbackAxis} from "../utils/track";
import type {TravelRule} from "../travel";
import {ReplayProfile,type ProfileLayers} from "./ReplayProfile";

type Props={
  lanes:Span[][]; roster:ReplayPlayer[]; axis:ReturnType<typeof playbackAxis>; time:number;
  records:RecordSet[];rule:TravelRule;profiles:ProfileLayers;setProfiles:(layers:ProfileLayers)=>void;
  move:(time:number,world?:string)=>void; range:(from:number,to:number)=>void;
};
const colors:Record<EventKind,string>={move:"#55cfac",ride:"#52b8ff",idle:"#efb15e",off:"#344456",jump:"#ff575e",world:"#c291ff",unknown:"#566579"};
export function Timeline({lanes,roster,axis,time,move,range,records,rule,profiles,setProfiles}:Props){
  const multi=roster.length>1;
  const [player,setPlayer]=useState("");
  const profile=records.find(r=>r.name===player)??records.find(r=>r.trajectory.length);
  const expanded=profiles.speed || profiles.altitude;
  const canvas=useRef<HTMLCanvasElement>(null);
  const [{left,width},setView]=useState({left:0,width:1});
  const [selection,select]=useState<number[]>();
  const [hover,inspect]=useState("");
  const drag=useRef<{offset:number;lane:number} | null>(null);
  const duration=axis.length, pos=axis.offset(time);
  const start=left*duration, span=width*duration;
  const offset=(pixel:number,w:number)=>start+Math.min(1,Math.max(0,pixel/w))*span;
  const markers=useMemo(()=>lanes.flat().filter(e=>e.kind==="jump"||e.kind==="world").sort((a,b)=>a.start-b.start),[lanes]);
  const jumps=useMemo(()=>markers.filter(e=>e.kind==="jump"),[markers]);
  let lo=0,hi=jumps.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(jumps[mid].start<time)lo=mid+1;else hi=mid;
  }
  const prev=jumps[lo-1];
  while(jumps[lo]?.start===time)lo++;
  const next=jumps[lo];
  function zoom(factor:number,center?:number){
    setView(v=>{
      const w=Math.min(1,Math.max(1000/duration,v.width*factor));
      const origin=center===undefined ? pos/duration-w*.5 : v.left+(v.width-w)*center;
      return {left:Math.max(0,Math.min(1-w,origin)),width:w};
    });
  }
  useEffect(()=>{
    const el=canvas.current!;
    const wheel=(e:WheelEvent)=>{e.preventDefault();zoom(e.deltaY<0?.65:1/.65,e.offsetX/el.clientWidth)};
    el.addEventListener("wheel",wheel,{passive:false});
    return ()=>el.removeEventListener("wheel",wheel);
  },[duration]);
  useEffect(()=>{
    if(width<1 && (pos<start || pos>start+span))setView({left:Math.max(0,Math.min(1-width,pos/duration-width*.5)),width});
  },[pos,duration]);
  useEffect(()=>{
    const el=canvas.current!;
    function draw(){
      const w=el.clientWidth,h=el.clientHeight;
      if(!w||!h)return;
      const ratio=Math.min(devicePixelRatio,2);
      el.width=Math.round(w*ratio);el.height=Math.round(h*ratio);
      const ctx=el.getContext("2d")!;
      ctx.scale(ratio,ratio);
      const x=(t:number)=>(axis.offset(t)-start)/span*w;
      const row=h/lanes.length;
      lanes.forEach((lane,i)=>{
        const y=i*row;
        ctx.fillStyle=colors.off;
        ctx.fillRect(0,y,w,row-2);
        for(const e of lane){
          const a=x(e.start), b=x(e.end);
          if(a>w || b<0 || (a===b && e.end>e.start))continue;
          ctx.fillStyle=colors[e.kind];
          if(e.kind==="jump"||e.kind==="world") {
            ctx.fillRect(a-1.6,y,3.2,row-1);
          }else if(e.kind==="unknown"){
            ctx.fillRect(a,y,b-a,row-2);
            ctx.save();ctx.beginPath();ctx.rect(a,y,b-a,row-2);ctx.clip();
            ctx.strokeStyle="#bed1ea73";ctx.beginPath();
            for(let n=Math.max(a,0);n<Math.min(w,b)+row;n+=7){ctx.moveTo(n,y);ctx.lineTo(n-row,y+row)}
            ctx.stroke();ctx.restore();
          }else ctx.fillRect(a,y,Math.max(1,b-a),row-2);
        }
      });
    }
    // Let CSS stretch the existing strip during a resize. Re-rasterize the
    // lanes at the settled width instead of scanning every span each frame.
    let timer:number;
    const observer=new ResizeObserver(()=>{
      clearTimeout(timer);
      timer=window.setTimeout(draw,70);
    });
    observer.observe(el);draw();
    return ()=>{clearTimeout(timer);observer.disconnect()};
  },[lanes,axis,start,span]);
  const hit=(lane:number,v:number)=>{
    const tol=span*5/(canvas.current?.clientWidth||1);
    const list=lanes[lane]??[];
    const t=axis.time(v);
    let best:Span|undefined, distance=tol;
    for(let i=list.length-1;i>=0;i--){
      const e=list[i];
      if(e.kind!=="jump" && e.kind!=="world")break;
      const d=Math.abs(axis.offset(e.start)-v);
      if(d<distance){best=e;distance=d}
    }
    return best??lastWhere(list,e=>e.start<=t && e.end>=t);
  };
  const percent=(n:number)=>100*(n-start)/span+"%";
  const tick=(i:number)=>{
    const t=axis.time(start+i*span);
    return span>86400000?date(t).slice(5,16):clock(t);
  };
  const point=(e:React.PointerEvent<HTMLCanvasElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    return {offset:offset(e.clientX-rect.left,rect.width),lane:Math.max(0,Math.min(lanes.length-1,Math.floor((e.clientY-rect.top)/rect.height*lanes.length)))};
  };
  const chosen=selection && selection[1]-selection[0]>span*.004;
  return <div className={"timeEditor"+(multi?" multiTime":"")}>
    <div className="row between timeLegend">
      <div>{Object.entries(eventLabels).map(([k,label])=><small key={k}><i style={{background:colors[k as EventKind]}}/>{label}</small>)}</div>
      <div>
        {multi && expanded && <select aria-label="曲线玩家" value={profile?.name} onChange={e=>setPlayer(e.target.value)}>
          {records.map(r=><option key={r.name} disabled={!r.trajectory.length}>{r.name}</option>)}
        </select>}
        <button className="speedGraph" aria-pressed={profiles.speed} onClick={()=>setProfiles({...profiles,speed:!profiles.speed})}><Gauge/>速度图</button>
        <button className="altitudeGraph" aria-pressed={profiles.altitude} onClick={()=>setProfiles({...profiles,altitude:!profiles.altitude})}><Mountain/>海拔图</button>
        <button title="上一次传送" disabled={!prev} onClick={()=>prev&&move(prev.start,prev.world)}><ChevronsLeft/></button>
        <button title="下一次传送" disabled={!next} onClick={()=>next&&move(next.start,next.world)}><ChevronsRight/></button>
        <button title="缩小时间轴" disabled={width>=1} onClick={()=>zoom(2)}><ZoomOut/></button>
        <button title="放大时间轴" disabled={span<=1000} onClick={()=>zoom(.5)}><ZoomIn/></button>
        {width<1 && <button onClick={()=>setView({left:0,width:1})}>完整时段</button>}
      </div>
    </div>
    {expanded && profile && <ReplayProfile record={profile} rule={rule} axis={axis} start={start} span={span} layers={profiles} pos={pos} move={move}/>}
    {multi && <div className="laneLabels">
      {roster.map(({name,tint})=><span key={name} title={name} style={{color:tint}}>{name}</span>)}
    </div>}
    <div className="timeCanvas">
      <canvas ref={canvas} aria-label="事件时间轴" style={{height:multi?lanes.length*22:20}}
        onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current=point(e);select(undefined)}}
        onPointerMove={e=>{
          const p=point(e),event=hit(p.lane,p.offset);
          inspect(roster[p.lane].name+" · "+instant(event && (event.kind==="world"||event.kind==="jump")?event.start:axis.time(p.offset))+
            " · "+eventLabels[event?.kind??"off"]+(event?.world?" · "+event.world:"")+(event?.route?" · "+event.route:""));
          if(drag.current)select([drag.current.offset,p.offset].sort((a,b)=>a-b));
        }}
        onPointerCancel={()=>{drag.current=null;select(undefined)}}
        onPointerLeave={()=>inspect("")}
        onPointerUp={e=>{
          const a=drag.current;if(!a)return;
          drag.current=null;
          const b=point(e);
          if(Math.abs(b.offset-a.offset)>span*.004){select([a.offset,b.offset].sort((x,y)=>x-y));return}
          const event=hit(a.lane,a.offset);
          move(event && (event.kind==="world"||event.kind==="jump")?event.start:axis.time(a.offset),event?.world);
          select(undefined);
        }}/>
      <i className="timeNeedle" style={{left:percent(pos)}}/>
      {selection && <i className="timeSelection" style={{left:percent(selection[0]),width:100*(selection[1]-selection[0])/span+"%"}}/>}
    </div>
    {chosen && selection ? <div className="timeRangeAction">{date(axis.time(selection[0]))} — {date(axis.time(selection[1]))}
      <button onClick={()=>{range(axis.time(selection[0]),axis.time(selection[1]));select(undefined)}}>回放选段</button>
      <button onClick={()=>select(undefined)}>取消</button></div>
      : <small className="timeTicks"><span>{tick(0)}</span><span>{hover || (tick(.5)+" · 滚轮缩放 / 拖动选段")}</span><span>{tick(1)}</span></small>}
    <RangeInput aria-label="播放时间" aria-valuetext={instant(time)} min={0} max={duration} step={1} value={pos}
      onChange={e=>move(axis.time(+e.target.value))} disabled={duration<=1}/>
  </div>;
}
