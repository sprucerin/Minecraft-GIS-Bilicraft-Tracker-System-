import {lazy,Suspense,useEffect,useMemo,useState} from "react";
import {ChartNoAxesColumn,ChevronRight,History,Network,Orbit,Route,TrainFront,Users} from "lucide-react";
import {jumpColors} from "../travel";
import type {ReportKind,TravelEvent,TravelGroup,TravelStats,TravelTotals} from "../travelStats";
import {api,customRange,date,fmt,instant} from "../utils/api";
import {railSystems} from "../utils/railSystems";
import {duration} from "../utils/playerUtils";
import {type ActivityRevision,useActivity} from "./ActivityCharts";
import type {ViewState} from "./common";
import {PlayerAvatar} from "./PlayerAvatar";
import {Help} from "./Help";

const TeleportGraph=lazy(()=>import("./TeleportGraph"));
type Measure=keyof TravelTotals;
const distance=(meters:number)=>meters>=10000?fmt(meters/1000)+" 千米":fmt(meters)+" 米";
function value(row:TravelTotals,by:Measure,rail:boolean){
  if(by==="meters")return distance(row.meters);
  if(by==="ms")return duration(row.ms);
  return fmt(row.count)+(rail?" 人次":" 次");
}

function Ranking({rows,by,rail,choose}:{rows:TravelGroup[];by:Measure;rail:boolean;choose?:(name:string)=>void}){
  const [expanded,toggle]=useState(false);
  const sorted=useMemo(()=>[...rows].sort((a,b)=>b[by]-a[by] || b.count-a.count || b.meters-a.meters || a.label.localeCompare(b.label,"zh-CN")),[by,rows]);
  const Icon=choose?Users:rail?TrainFront:Orbit;
  const title=choose?(rail?"乘车玩家排行":"传送玩家排行"):rail?"热门线路与快速车":"传送类别分布";
  const sum=rows.reduce((n,r)=>n+r[by],0);
  return <div className="panel travelRanking">
    <div className="row between"><h3><Icon/>{title}</h3><small>{rows.length} {choose?"人":"项"}</small></div>
    <div className="reportBars">
      {sorted.slice(0,expanded?undefined:6).map((r,i)=>{
        const color=r.kind?jumpColors[r.kind]:choose?"var(--green)":"#85c5ff";
        const hint=[value(r,"count",rail),distance(r.meters),rail?duration(r.ms):""].filter(Boolean).join(" · ");
        return <div className="reportBar" key={r.label} title={hint}>
          <small>{i+1}</small>
          {choose?<button className="link" onClick={()=>choose(r.label)}><PlayerAvatar name={r.label} size={22}/>{r.label}</button>:
            <span>{r.label}</span>}
          <strong>{value(r,by,rail)}</strong>
          <i><i style={{width:100*r[by]/(sum||1)+"%",background:color}}/></i>
          <small>{sum?fmt(100*r[by]/sum)+"%":"—"}</small>
        </div>;
      })}
    </div>
    {rows.length>6 && <button className="expandReport" onClick={()=>toggle(!expanded)}>{expanded?"收起":"展开全部 "+rows.length+" 项"}</button>}
  </div>;
}

function SystemStats({app,data,by}:{app:ViewState;data:TravelStats;by:Measure}){
  const [catalog,set]=useState<{lines:unknown;systems:unknown}>();
  useEffect(()=>{
    set(undefined);
    if(!app.map.railway)return;
    const ctrl=new AbortController();
    const read=(kind:string)=>api<unknown>("railway/"+kind,{signal:ctrl.signal}).catch(()=>undefined);
    void Promise.all([read("lines"),read("systems?summary=1")]).then(([lines,systems])=>{
      if(!ctrl.signal.aborted)set({lines,systems});
    });
    return ()=>ctrl.abort();
  },[app.map.railway,app.status.mapId,app.manual]);
  const rows=useMemo(()=>railSystems(data.lines??[],catalog?.lines,catalog?.systems,by),[data,catalog,by]);
  const metrics=(v:TravelTotals)=><>
    <span>{fmt(v.count)} 人次</span><span>{distance(v.meters)}</span><span>{duration(v.ms)}</span>
  </>;
  return <section className="panel systemStats">
    <h2><Network/>铁路系统统计<Help label="铁路系统统计">按当前线路目录汇总。展开系统可查看所有线路，包括时段内无人乘坐的线路。排序与上方排行指标同步。快速车可能跨系统，单列统计。无法唯一匹配的历史线路归入未归属线路。</Help></h2>
    {!catalog && app.map.railway?<small>正在读取铁路系统与线路…</small>:<>
      {!Array.isArray(catalog?.lines) && <small>线路目录暂不可用，保留已记录的行程汇总。</small>}
      {!!rows.length && <div className="systemRow systemHead"><span>系统 / 线路</span><span>乘车人次</span><span>乘车里程</span><span>乘车时长</span></div>}
      {rows.map(r=><details key={r.id}>
        <summary className="systemRow"><strong><ChevronRight/>{r.label}<small>{r.lines.length} {r.id==="express"?"项":"条"}</small></strong>{metrics(r)}</summary>
        {r.lines.map(l=><div key={l.id} className="systemRow systemLine"><span>{l.label}</span>{metrics(l)}</div>)}
      </details>)}
    </>}
  </section>;
}

type Props={kind:ReportKind;app:ViewState;period:string;scope:string;revision:ActivityRevision;choose:(player:string)=>void};
export function TravelReport({kind,app,period,scope,revision,choose}:Props){
  const rail=kind==="rail";
  const [by,setBy]=useState<Measure>("count");
  const {data,error}=useActivity<TravelStats>(period,scope,app.timeZone,{...revision,players:app.status.revision},undefined,kind);
  const Icon=rail?TrainFront:Orbit;
  const title=rail?"铁路统计":"传送统计";
  const measures:[Measure,string][]=[["count",rail?"人次":"次数"],["meters",rail?"里程":"位移"]];
  if(rail)measures.push(["ms","时长"]);
  const replay=(event:TravelEvent)=>{
    app.go("trajectory",event.player,event.world,customRange(Math.max(0,event.start-30000),event.end));
  };
  if(!data)return error?<p className="warning">{error}</p>:<p role="status">正在读取{title}…</p>;
  const {total,groups,players,recent}=data;
  if(!total.count)return <><div className="quiet"><Icon/>
    <h2>{rail?"所选时段没有乘车记录":"所选时段没有识别到传送"}</h2>
    <p>{rail?"只统计实时列车确认的乘车行程，沿铁路移动不会自动计入。":"可扩大时间范围，查看其他时段的传送记录。"}</p>
  </div>{rail && app.map.railway && <SystemStats data={data} by={by} app={app}/>}</>;
  return <>
    {error && <p className="warning">更新失败，暂时显示上次统计结果。{error}</p>}
    <div className="panel reportTotals">
      <div className="row between"><h2><Icon/>{title}
        <Help label={title}>{rail?
          "每位乘客的一段连续乘车记录计 1 人次，同车多人分别计入。同站上下车且乘车不足 1 分钟的完整行程不计入。里程按时段内回放路径估算。快速车按计划起终站分组，实际观测区间见下方记录。":
          "以到达时刻归入所选时段。位移为起终点的三维直线距离，已从移动里程中扣除。类别表示主要判定依据。已确认的乘车、换世界和记录中断不计入传送。"}</Help>
      </h2><small>{rail?"仅统计实时列车确认的乘车行程":"按当前判定结果统计，已排除确认的乘车移动"}</small></div>
      <div className="metrics">
        <div>{rail?"乘车人次":"传送次数"}<b>{value(total,"count",rail)}</b></div>
        <div>{rail?"乘车玩家":"传送玩家"}<b>{fmt(players.length)} 人</b></div>
        <div>{rail?"累计乘车里程":"累计传送位移"}<b>{distance(total.meters)}</b></div>
        <div>{rail?"累计乘车时长":"平均每次位移"}<b>{rail?duration(total.ms):distance(total.meters/total.count)}</b></div>
      </div>
      {!rail && !data.network?.links.length && <small>该时段没有起终点均匹配到星门或传送区的记录，暂无传送网络。</small>}
    </div>
    {!rail && data.network?.links.length ? <Suspense fallback={<p role="status">正在加载传送网络…</p>}>
      <TeleportGraph data={data.network}/>
    </Suspense> : null}
    <div className="reportComparison">
      <div className="row between"><h3><ChartNoAxesColumn/>排行与分布</h3>
        <div className="switchPair" role="group" aria-label="排行指标">{measures.map(([id,label])=>
          <button key={id} aria-pressed={by===id} onClick={()=>setBy(id)}>按{label}</button>)}</div>
      </div>
      <Ranking rows={groups} by={by} rail={rail}/>
      <Ranking rows={players} by={by} rail={rail} choose={choose}/>
    </div>
    {rail && <SystemStats data={data} by={by} app={app}/>}
    <div className="panel recentTravel">
      <div className="row between"><h2><History/>{rail?"近期乘车记录":"近期传送记录"}</h2>
        <small>最近 {recent.length} 条 · {app.timeZone}</small></div>
      <div className="scroll"><table>
        <thead><tr><th>{rail?"末次观测":"到达时间"}</th><th>玩家</th><th>世界</th><th>{rail?"线路或快速车":"类别"}</th>
          <th>{rail?"观测起点 → 终点":"起点 → 终点"}</th><th>{rail?"乘车里程":"位移"}</th>{rail && <th>乘车时长</th>}<th>操作</th></tr></thead>
        <tbody>{recent.map((e,i)=><tr key={e.player+"-"+e.end+"-"+i}>
          <td title={instant(e.start)+" — "+instant(e.end)}>{date(e.end)}</td>
          <td><button className="link" onClick={()=>choose(e.player)}>{e.player}</button></td><td>{e.world}</td>
          <td style={{color:e.kind?jumpColors[e.kind]:"#85c5ff"}}>{e.label}</td>
          <td>{e.origin} → {e.destination}</td><td>{distance(e.meters)}</td>
          {rail && <td>{duration(e.end-e.start)}</td>}
          <td><button onClick={()=>replay(e)}><Route/>回放</button></td>
        </tr>)}</tbody>
      </table></div>
      <small>{rail?"起终点取本次行程在时段内首次和末次观测的位置，途中离车也按实际记录显示。":
        "回放包含传送前 30 秒的记录。开启「显示传送连线」可查看起终点。"}</small>
    </div>
  </>;
}
