import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Activity, ChevronLeft, ChevronRight } from "lucide-react";
import { api, errorText, fmt, instant } from "../utils/api";
import {presenceAxis} from "../utils/presenceAxis";
import type { DayActivity, PersonalActivity, ServerActivity } from "../activity";
import type {ReportKind,TravelStats} from "../travelStats";
import type { OnlineSession } from "../types";

import {duration} from "../utils/playerUtils";
import {Help} from "./Help";
import {WeekGrid} from "./WeekGrid";
import {usePageVisible} from "../usePageVisible";

type Details = {sessions: OnlineSession[]; activity: PersonalActivity};

export type ActivityRevision={players:number;rule?:number;manual:number};

export function useActivity<T extends Details | ServerActivity | TravelStats>(period:string,scope:string,zone:string,revision:ActivityRevision,player?:string,report:ReportKind|"activity"="activity") {
  const url = "statistics/"+report+"?" + period + "&timeZone=" + encodeURIComponent(zone)
    + (player ? "&player=" + encodeURIComponent(player) : "");
  // Rolling start/end timestamps change on every poll. Keep the mounted charts
  // until the new interval arrives, but never mix players or different filters.
  const key = JSON.stringify([report,scope,zone,player]);
  const [result,set] = useState<{key:string;data:T}>();
  const visible=usePageVisible();
  const latest=useRef(revision.players);
  useEffect(()=>{latest.current=revision.players},[revision.players]);
  const [error,fail] = useState("");
  useEffect(() => {
    if(!visible)return;
    const controller = new AbortController();
    const {signal} = controller;
    let timer: ReturnType<typeof setTimeout>;
    const params = new URLSearchParams(period);
    const all=params.get("timeRange")==="all";
    let completed:number|undefined;
    async function read() {
      const current=latest.current;
      try {
        if(all && completed===current)return;
        const data = await api<T>(url,{signal});
        if (!signal.aborted) {
          completed=current;
          set({key,data});
          fail("");
        }
      } catch (e) {
        if (!signal.aborted) fail(errorText(e));
      } finally {
        if (!signal.aborted && (all || Number(params.get("customEndTime"))>Date.now())) timer = setTimeout(read,30000);
      }
    }
    fail("");
    timer = setTimeout(read,80);
    return () => { controller.abort(); clearTimeout(timer); };
  },[url,key,revision.manual,revision.rule,period,visible]);
  return {data:result?.key === key ? result.data : undefined,error};
}

const hourText = (n: number) => String(n).padStart(2,"0") + ":00";
const pad = (n: number) => String(n).padStart(2,"0");
const monthKey = (day: DayActivity) => day.day.slice(0,7);

function Calendar({days,replay}: {days: DayActivity[];replay:(day:string)=>void}) {
  const [mode,pick] = useState<"onlineMs"|"activeMs">("onlineMs");
  const [selected,select] = useState("");
  const [focus,inspect] = useState("");
  const months = useMemo(()=>[...new Set(days.map(monthKey))],[days]);
  const month = months.includes(selected) ? selected : months.at(-1)!;
  const i = months.indexOf(month);
  const values = days.filter(d=>monthKey(d)===month);
  const [year,m] = month.split("-").map(Number);
  // Only arrange civil labels here. The server already split all elapsed time
  // at real midnights in the browser's zone.
  const weekday = (new Date(Date.UTC(year,m-1,1)).getUTCDay()+6)%7;
  const count = new Date(Date.UTC(year,m,0)).getUTCDate();
  const max = Math.max(1,...values.map(d=>d[mode]));
  const chosen = values.find(d=>d.day===focus) ?? values.reduce((a,b)=>a[mode]>b[mode]?a:b);
  const tint = mode === "onlineMs" ? "var(--green)" : "var(--gold)";
  return <section className="calendar">
    <div className="row between"><h3>活动日历</h3>
      <div className="switchPair">{(["onlineMs","activeMs"] as const).map(key =>
        <button key={key} aria-pressed={key===mode} onClick={()=>pick(key)}>{key==="onlineMs"?"在线时长":"活跃时长"}</button>)}</div>
    </div>
    <div className="row between monthPicker">
      <button className="icon" title="上个月" disabled={!i} onClick={()=>select(months[i-1])}><ChevronLeft /></button>
      <select aria-label="日历月份" value={month} onChange={e=>select(e.target.value)}>
        {months.map(value=><option key={value} value={value}>{value.replace("-"," 年 ")} 月</option>)}
      </select>
      <button className="icon" title="下个月" disabled={i===months.length-1} onClick={()=>select(months[i+1])}><ChevronRight /></button>
    </div>
    <div className="dayGrid">
      {Array.from("一二三四五六日",d=><small key={d}>{d}</small>)}
      {Array.from({length:weekday},(_,key)=><span key={"empty"+key} />)}
      {Array.from({length:count},(_,index)=>{
        const id = month+"-"+pad(index+1);
        const day = values.find(d=>d.day===id);
        const intensity = day?.[mode] ? 16+Math.round(68*Math.sqrt(day[mode]/max)) : 0;
        const desc = id + (day ? " · 在线 "+duration(day.onlineMs)+" · 活跃 "+duration(day.activeMs) : " · 范围外");
        return <button key={id} disabled={!day} title={desc+" · 回放当天轨迹"} aria-label={desc} aria-pressed={chosen.day===id}
          style={{background: "color-mix(in srgb, "+tint+" "+intensity+"%,var(--raised))",color:intensity>=50?"#091820":undefined}}
          onPointerEnter={()=>day && inspect(id)} onClick={()=>replay(id)} onFocus={()=>inspect(id)}>{index+1}</button>;
      })}
    </div>
    <div className="dayScale"><small>0</small><i style={{background:"linear-gradient(90deg,var(--raised),"+tint+")"}} />
      <small>{duration(max)}</small></div>
    <small>{chosen.day} · 在线 {duration(chosen.onlineMs)} · 活跃 {duration(chosen.activeMs)}</small>
  </section>;
}

export function PersonalCharts({data,zone,replay,filter,selected}: {data: Details;zone:string;replay:(day:string)=>void;filter:(h?:number)=>void;selected?:number}) {
  const {sessions,activity:{days,arrivals,unallocatedMs}} = data;
  const count = sessions.length;
  const peak = Math.max(...arrivals);
  const [focus,hover] = useState<number>();
  const hour = focus ?? selected ?? arrivals.indexOf(peak);
  const sum = (k: "durationSeconds"|"distance")=>sessions.reduce((v,s)=>v+s[k],0);
  const best = arrivals.indexOf(peak);
  return <>
    <div className="metrics sessionMetrics">
      <div>游戏会话数<b>{fmt(count)} 次</b></div>
      <div>平均在线时长<b>{count ? duration(sum("durationSeconds")*1000/count) : "—"}</b></div>
      <div>平均移动里程<b>{count ? fmt(sum("distance")/count)+" 米" : "—"}</b></div>
      <div>最常上线时段<b>{peak ? hourText(best)+"–"+hourText(best+1) : "暂无上线"}</b></div>
    </div>
    {unallocatedMs>0 && <small>另有 {duration(unallocatedMs)} 的历史在线时长缺少游戏会话明细，无法分配到日历和上线时段。</small>}
    <div className="personalCharts">
      <Calendar days={days} replay={replay} />
      <section>
        <div className="row between"><h3>上线时段<Help label="上线时段">按游戏会话实际开始的小时统计上线次数。点击小时柱筛选下方会话，再次点击取消。时段开始前已上线的会话只计重叠时长，日历活跃时长扣除已记录的挂机区间。</Help></h3><small>{zone}</small></div>
        <div className="hourInfo"><b>{hourText(hour)}–{hourText(hour+1)}</b><span>{fmt(arrivals[hour])} 次上线</span></div>
        <div className="hours" onPointerLeave={()=>hover(undefined)}>
          {arrivals.map((n,i)=><button key={i} aria-label={hourText(i)+" 上线 "+n+" 次"} aria-pressed={hour===i}
            onClick={()=>filter(i===selected?undefined:i)} onPointerEnter={()=>hover(i)} onFocus={()=>hover(i)}>
            <i style={{height:100*n/(peak||1)+"%"}} /></button>)}
        </div>
        <div className="axis">{[0,6,12,18,24].map(h=><span key={h}>{pad(h)}</span>)}</div>
      </section>
    </div>
    <WeekGrid from={data.activity.from} to={data.activity.to} sessions={sessions} zone={zone}/>
  </>;
}

type Series = {xs: number[]; ys: number[]; labels?: string[]; idle?:number[];midnights?:number[];zone?:string};
function plot({xs,ys}: Series,step: boolean,ceiling?:number) {
  const max = ceiling ?? ys.reduce((m,y)=>Math.max(m,y),0);
  const start = xs[0], span = xs.at(-1)!-start;
  const x = (n: number)=>span ? 1000*(n-start)/span : 500;
  const y = (v: number)=>130 - v/(max||1)*124;
  let path = "M"+x(start)+" "+y(ys[0]);
  const add = (i:number) => {
    const u = x(xs[i]).toFixed(3), v = y(ys[i]).toFixed(2);
    path += step ? "H"+u+"V"+v : "L"+u+" "+v;
  };
  // Preserve peaks and troughs within each horizontal column. Hover and
  // keyboard inspection still use the full, uncompressed event sequence.
  for (let i=1;i<xs.length;) {
    let j=i, low=i, high=i;
    const column=Math.floor(x(xs[i]));
    while (j+1<xs.length && Math.floor(x(xs[j+1]))===column) {
      j++;
      if (ys[j]<ys[low]) low=j;
      if (ys[j]>ys[high]) high=j;
    }
    if (i===j) add(i);
    else for (const k of new Set([i,Math.min(low,high),Math.max(low,high),j])) add(k);
    i=j+1;
  }
  return {path,max,start,span,x,y};
}

function Trend({series,title,help,unit,color,step=false}: {series:Series;title:string;help?:string;unit:string;color:string;step?:boolean}) {
  const id = useId();
  const {xs,ys,labels,idle} = series;
  const {path,max,start,span,x,y} = useMemo(()=>plot(series,step),[series,step]);
  const idlePath=useMemo(()=>idle && plot({xs,ys:idle},true,max).path,[xs,idle,max]);
  const [focus,inspect] = useState<{index:number}|{fraction:number}>();
  function indexAt(t:number) {
    let a=0, b=xs.length;
    while (b-a>1) {
      const i = (a+b) >>> 1;
      if (xs[i]<=t) a=i; else b=i;
    }
    return !step && b<xs.length && xs[b]-t<t-xs[a] ? b : a;
  }
  // An incoming poll can add or remove past transitions, including the
  // beginning of a newly confirmed idle interval. Keep the pointer in place.
  const pointer=focus && "fraction" in focus?start+span*focus.fraction:undefined;
  const at=pointer!==undefined?indexAt(pointer):focus && "index" in focus?Math.min(focus.index,ys.length-1):ys.length-1;
  const timestamp=step && pointer!==undefined?pointer:xs[at];
  function point(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    inspect({fraction:Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))});
  }
  const value = (n:number) => unit==="小时" ? duration(n*3600000) : fmt(n)+" "+unit;
  const label = labels?.[at] ?? instant(timestamp);
  const breakdown=idle?"活跃 "+value(ys[at]-idle[at])+" 挂机 "+value(idle[at]):"";
  const area=useRef<HTMLDivElement>(null);
  const [width,resize]=useState(720);
  useEffect(()=>{
    if(!step || !area.current)return;
    const observer=new ResizeObserver(([entry])=>resize(entry.contentRect.width));
    observer.observe(area.current);
    return ()=>observer.disconnect();
  },[step]);
  const ticks=useMemo(()=>labels
    ? [...new Set([0,Math.floor((xs.length-1)/2),xs.length-1])].map(i=>({x:x(xs[i]),text:labels[i].slice(5)}))
    : presenceAxis(start,start+span,series.midnights!,series.zone!,width).map(t=>({x:x(t.time),text:t.text})),
    [labels,xs,x,start,span,series,width]);
  const background=useMemo(()=>{
    if(!series.midnights?.length)return null;
    const edges=series.midnights.map(x);
    const bands=edges.map((u,i)=>i%2?"":"M"+u+" 0H"+(edges[i+1]??1000)+"V130H"+u+"Z").join("");
    return <g className="dayBoundaries">
      <path d={bands} fill="white" opacity=".045"/>
      <path d={edges.map(u=>"M"+u+" 0V130").join("")} stroke="white" opacity=".5"
        strokeDasharray="4 4" vectorEffect="non-scaling-stroke"/>
    </g>;
  },[series.midnights,x]);
  return <section className={"trend"+(step?" presence":"")} style={{"--series":color} as React.CSSProperties}>
    <div className="row between"><h3>{title}{help && <Help label={title}>{help}</Help>}</h3><small>峰值 {value(max)}</small></div>
    <div className="chartReadout"><b>{idle?"在线 ":""}{value(ys[at])}</b>
      {idle && <><span>活跃 {value(ys[at]-idle[at])}</span><span className="idleCount">挂机 {value(idle[at])}</span></>}
      <small>{label}</small>
    </div>
    <div ref={area} className="plot" role="slider" aria-label={title} aria-valuemin={0} aria-valuemax={xs.length-1} aria-valuenow={at}
      aria-valuetext={label+" "+value(ys[at])+" "+breakdown} tabIndex={0}
      onPointerMove={point} onPointerDown={point} onPointerLeave={e=>{if(e.pointerType==="mouse") inspect(undefined);}}
      onKeyDown={e=>{
        if (!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
        e.preventDefault();
        inspect({index:e.key==="Home"?0:e.key==="End"?xs.length-1:Math.max(0,Math.min(xs.length-1,at+(e.key==="ArrowLeft"?-1:1)))});
      }}>
      <svg viewBox="0 0 1000 130" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity=".27"/><stop offset="100%" stopColor={color} stopOpacity=".02"/>
        </linearGradient></defs>
        {background}
        {span>0 && <path d={path+"V130H0Z"} fill={"url(#"+id+")"} />}
        <path d={path} vectorEffect="non-scaling-stroke" fill="none" stroke={color} strokeWidth={idle?2.6:2} strokeLinejoin="round" />
        {idlePath && <path d={idlePath} vectorEffect="non-scaling-stroke" fill="none" stroke="var(--idle)" strokeWidth="1.6" strokeLinejoin="round"/>}
      </svg>
      <i style={{left:x(timestamp)/10+"%"}}><b style={{top:y(ys[at])*100/130+"%"}} />
        {idle && <b style={{top:y(idle[at])*100/130+"%",background:"var(--idle)"}}/>}
      </i>
    </div>
    <div className="axis">{ticks.map(t=>{
      const left=t.x*width/1000;
      const transform=step?`translateX(clamp(${-left}px, -50%, calc(${width-left}px - 100%)))`:undefined;
      return <span key={t.x} style={{left:t.x/10+"%",transform}}>{t.text}</span>;
    })}</div>
  </section>;
}

function Graphs({data,zone}:{data:ServerActivity;zone:string}) {
  const series = useMemo(()=>{
    const xs=data.days.map((_,i)=>i), labels=data.days.map(d=>d.day);
    return {
      presence:{xs:data.presence.map(t=>t[0]),ys:data.presence.map(t=>t[1]),idle:data.presence.map(t=>t[2]),midnights:data.midnights,zone},
      hours:{xs,labels,ys:data.days.map(d=>d.onlineMs/3600000)},
      distance:{xs,labels,ys:data.days.map(d=>d.distance)}
    };
  },[data,zone]);
  return <div className="trendGrid">
    <Trend title="在线玩家数量" series={series.presence} unit="人" color="#62dcb8" step />
    <Trend title="每日累计在线时长" help={"按所选时区的自然日，累加当日所有玩家在筛选时段内的在线时长。包含挂机" + (__VISITOR__ ? "" : "，排除黑名单") + "。例如两人同时在线 1 小时，共计 2 小时。"} series={series.hours} unit="小时" color="#ffba5c" />
    <Trend title="每日累计移动里程" series={series.distance} unit="米" color="#83bdff" />
  </div>;
}

export function ServerTrends({period,scope,zone,revision}:{period:string;scope:string;zone:string;revision:ActivityRevision}) {
  const {data,error} = useActivity<ServerActivity>(period,scope,zone,revision);
  return <div className="panel serverTrends">
    <div className="row between"><h2><Activity />全服统计</h2><small>{zone}{!__VISITOR__ && " · 已排除黑名单玩家"}</small></div>
    {error && <p className="warning">{error}</p>}
    {data ? data.days.length?<Graphs data={data} zone={zone}/>:<p>所选时段暂无观测</p> : !error && <p role="status">正在汇总游戏会话…</p>}
    {!!data?.days.length && <WeekGrid from={data.from} to={data.to} timeline={data.timeline} zone={zone}/>}
    {!!data?.unallocatedMs && <small>历史累计中另有 {duration(data.unallocatedMs)} 缺少游戏会话明细，未计入每日累计在线时长和在线时间轴。</small>}
  </div>;
}
