import {useMemo,useState} from "react";
import {weekly,personalSteps} from "../utils/weekly";
import type {OnlineSession} from "../types";
import {fmt} from "../utils/api";

export function WeekGrid({from,to,timeline,sessions,zone}:{from:number;to:number;timeline?:[number,number][];sessions?:OnlineSession[];zone:string}){
  const values=useMemo(()=>weekly(timeline??personalSteps(sessions??[]),from,to,zone),[from,to,timeline,sessions,zone]);
  const peak=Math.max(0,...values.map(v=>v??0));
  const [focus,set]=useState<number>();
  const format=(v:number|null)=>v==null?"范围外":sessions?fmt(v*100)+"%":(Math.round(v*100)/100).toLocaleString("zh-CN")+" 人";
  const label=(i:number)=>"周"+"一二三四五六日"[Math.floor(i/24)]+" "+i%24+":00 – "+(i%24+1)+":00 · "+format(values[i]);
  return <div className="weekPanel">
    <div className="row between"><h3>{sessions?"每周在线规律":"每周平均在线人数"}</h3>
      <small>{label(focus??Math.max(0,values.indexOf(peak)))}</small></div>
    <div className="weekScroll"><div className="weekGrid">
      <span/>{Array.from({length:24},(_,i)=><small key={i}>{String(i).padStart(2,"0")}</small>)}
      {Array.from("一二三四五六日",(d,j)=>[<small key={d}>周{d}</small>,...values.slice(j*24,j*24+24).map((v,h)=>{
        const i=j*24+h;
        return <button key={i} title={label(i)} aria-label={label(i)} disabled={v===null}
          style={{background:v===null?"transparent":"color-mix(in srgb,var(--green) "+(v?12+85*Math.sqrt(v/peak):0)+"%,var(--raised))"}}
          onClick={()=>set(i)} onPointerEnter={()=>set(i)} onFocus={()=>set(i)}/>;
      })])}
    </div></div>
    <div className="row between"><small>{zone} · {sessions?"在线时长占比":__VISITOR__?"按时长加权":"按时长加权，排除黑名单"} · 空格为范围外</small>
      <small className="weekKey">0 <i/> {format(peak)}</small></div>
  </div>;
}
