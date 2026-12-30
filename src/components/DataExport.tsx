import {useEffect,useState} from "react";
import {Download,Users} from "lucide-react";
import {Modal,TimePicker,type State} from "./common";
import {api,errorText,initialRange,instant,query,type Range} from "../utils/api";

type Options={from:number;to:number;players:string[]};
const formats={"json":"JSON 备份","csv":"轨迹 CSV","leaderboards/csv":"排行榜 CSV"};

export function DataExport({app,close}:{app:State;close:()=>void}){
  const [range,setRange]=useState<Range>(()=>({...initialRange(),kind:"all"}));
  const [format,choose]=useState("json");
  const [names,select]=useState<string[]|null>(null);
  const [search,find]=useState("");
  const [list,show]=useState<Options>();
  const [error,fail]=useState("");
  const key=query(range,"all");
  useEffect(()=>{
    if(!key)return;
    const controller=new AbortController();
    api<Options>("export/players?"+key,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)show(data)})
      .catch(e=>{if(!controller.signal.aborted)fail(errorText(e))});
    return ()=>controller.abort();
  },[key]);
  // Freeze rolling windows at preview time so a delayed download has the same boundaries.
  const q=new URLSearchParams(format==="leaderboards/csv"?app.travel.query:"");
  if(list && range.kind!=="all"){
    q.set("timeRange","custom");
    q.set("customStartTime",String(list.from));
    q.set("customEndTime",String(list.to));
  }
  if(format==="json")q.set("displayZone",app.automaticZone?"":app.timeZone);
  names?.forEach(name=>q.append("player",name));
  const count=names?.length??list?.players.length??0;
  const valid=list && !(format==="leaderboards/csv" && app.travel.loading) && (count>0 || (format==="json" && names===null && range.kind==="all"));
  const matches=list?.players.filter(n=>n.toLowerCase().includes(search.trim().toLowerCase()));
  return <Modal title="导出数据" close={close}>
    <div className="choices time">{Object.entries(formats).map(([id,title])=>
      <button key={id} aria-pressed={id===format} onClick={()=>choose(id)}>{title}</button>)}</div>
    <TimePicker value={range} zone={app.timeZone} players={app.players} shown={list} change={r=>{
      if(query(r,"all")!==key){select(null);show(undefined);fail("");find("")}
      setRange(r);
    }}/>
    {!key?<small className="warning">请填写有效的起止时间。</small>:error?<small className="warning">{error}</small>:
      !list?<small>正在读取玩家列表…</small>:<>
      {range.kind!=="all" && <small>{instant(list.from)} — {instant(list.to)}</small>}
      <div className="row between"><h3><Users/>玩家 · {count} / {list.players.length}</h3>
        <div className="row"><button aria-pressed={!names} onClick={()=>select(null)}>全部玩家</button>
          <button aria-pressed={!!names} disabled={!list.players.length} onClick={()=>select(names??[])}>指定玩家</button></div>
      </div>
      {!list.players.length && <small>此时段没有玩家记录。</small>}
      {names && <>
        <input type="search" aria-label="筛选导出玩家" placeholder="搜索玩家" value={search} onChange={e=>find(e.target.value)}/>
        <div className="exportPlayers">
          {!matches?.length && <small>没有匹配的玩家</small>}
          {matches?.map(name=><label key={name}><input type="checkbox" checked={names.includes(name)}
            onChange={e=>select(e.target.checked?[...names,name]:names.filter(n=>n!==name))}/>{name}</label>)}
        </div>
      </>}
    </>}
    {format==="json" && <small>包含已保存的系统设置、地图网址、显示时区、完整黑名单、告警规则和所选记录的异常标记。{!names && range.kind==="all"?"完整导出包含人工标注和传送识别模型。":"筛选导出不含人工标注和传送识别模型。"}请谨慎分享。导入此文件将整体替换数据。</small>}
    {valid?<a className="button primary" href={"/api/export/"+format+"?"+q} download><Download/>导出 {count} 人 · {format==="json"?"JSON":"CSV"}</a>:
      <button disabled><Download/>导出</button>}
  </Modal>;
}
