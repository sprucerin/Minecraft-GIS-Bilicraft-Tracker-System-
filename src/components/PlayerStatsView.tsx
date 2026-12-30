import type { MileageSummary } from "../travel";
import { Help } from "./Help";
import { TravelFilter } from "./TravelFilter";
import { useStatistics, type Result } from "./useStatistics";
import { useState, useEffect, useMemo } from "react";
import { Pin, ArrowUp, ArrowDown, Image, Route, Users, Copy, ExternalLink, ChartColumn, TrainFront, Orbit } from "lucide-react";
import { getPinnedPlayers, togglePinnedPlayer, sortPlayers, playerColumns, rankTitles, formatDurationChinese, getNameMCProfileUrl } from "../utils/playerUtils";
import {civilDate,dayBounds} from "../utils/timeZone";
import { PersonalCharts, ServerTrends, useActivity, type ActivityRevision } from "./ActivityCharts";
import type { PersonalActivity } from "../activity";
import { metric, ranking, type Rank } from "../shared";
import type { PlayerStats, PlayerSortOption, OnlineSession } from "../types";
import { api, post, fmt, errorText, date, atInstant, initialRange, instant, type Range } from "../utils/api";
import { LeaderboardImageModal, rankValue } from "./LeaderboardImageModal";
import { Modal, Toggle, TimePicker, type ViewProps, type ViewState } from "./common";
import { PlayerAvatar } from "./PlayerAvatar";
import {TravelReport} from "./TravelReport";
import "../activity.css";
import {sessionEnd} from "../sessionTime";

const columns = Object.keys(playerColumns) as PlayerSortOption[];
const sections=[
  ["server","全服统计",ChartColumn],["players","玩家列表",Users],
  ["rail","铁路统计",TrainFront],["teleports","传送统计",Orbit]
] as const;

function Board({
  players,
  k,
  show
}: {
  players: PlayerStats[];
  k: Rank;
  show: (n: string) => void;
}) {
  const [ratio, byRatio] = useState(false),
    [filter, minHour] = useState(true),
    [expanded, toggle] = useState(false),
    [bars, chart] = useState(true);
  const key = (ratio ? k + "Ratio" : k) as Rank;
  const list = useMemo(() => ranking(players, key, filter), [players, key, filter]);
  return <div className={"panel board " + k}>
    <div className="boardHead">
      <h3>{rankTitles[key]}</h3>
      {(k === "active" || k === "afk") &&
        <button aria-pressed={ratio} onClick={() => byRatio(!ratio)}>{ratio ? "按时长" : "按占比"}</button>}
      <button onClick={() => chart(!bars)}>{bars ? "列表" : "图表"}</button>
    </div>
    {ratio && <button aria-pressed={filter} onClick={() => minHour(!filter)}>在线 ≥ 1h</button>}
    <div className="rankList">{list.slice(0, expanded ? undefined : 5).map((p, i) => <button key={p.name} onClick={() => show(p.name)} title={p.name + " · " + rankValue(p, key)}>
        {bars && <i style={{
          width: 100 * metric(p, key) / (metric(list[0], key) || 1) + "%"
        }} />}<span>{i + 1}</span><strong>{p.name}</strong><em>{rankValue(p, key)}</em></button>)}</div>
    {!list.length && <p>没有符合条件的玩家</p>}
    {list.length > 5 && <button onClick={() => toggle(!expanded)}>{expanded ? "收起" : "展开全部 " + list.length + " 人"}</button>}
  </div>;
}

function SessionList({sessions,replay}: {sessions:OnlineSession[];replay:(s:OnlineSession)=>void}) {
  const [page,go] = useState(0);
  const size=50, pages=Math.ceil(sessions.length/size), current=Math.min(page,Math.max(0,pages-1));
  return <>
    <div className="row between"><h3>游戏会话 · {fmt(sessions.length)}</h3>
      {pages>1 && <div className="row">
        <button disabled={!current} onClick={()=>go(current-1)}>上一页</button>
        <small>{current+1} / {pages}</small>
        <button disabled={current+1>=pages} onClick={()=>go(current+1)}>下一页</button>
      </div>}
    </div>
    {!sessions.length ? <small>此时段没有游戏会话明细</small> :
      <div className="scroll" key={current}><table><thead><tr><th>起止时间</th><th>起始世界</th><th>在线时长</th><th>移动里程</th><th>操作</th></tr></thead>
        <tbody>{sessions.slice(current*size,(current+1)*size).map(s => <tr key={s.id}>
          <td>{instant(s.startTime)} — {s.endTime == null ? "在线" : instant(s.endTime)}</td>
          <td>{s.world.toLowerCase().includes("bogus") ? "位置不可用" : s.world}</td>
          <td>{formatDurationChinese(Math.floor(s.durationSeconds))}{s.gaps?.length ? <small title="采集中断期间不计入在线时长或移动里程"> · 缺失 {s.gaps.length} 段</small>:null}</td><td>{fmt(s.distance)} 米</td><td><button onClick={()=>replay(s)}>回放轨迹</button></td>
        </tr>)}</tbody>
      </table></div>}
  </>;
}

function Details({
  app,
  p,
  period,
  scope,
  activityRevision,
  range,
  close
}: {
  app: ViewState;
  p: PlayerStats;
  period: string;
  scope: string;
  activityRevision:ActivityRevision;
  range: Range;
  close: () => void;
}) {
  const {data,error:readError} = useActivity<{sessions:OnlineSession[];activity:PersonalActivity;totals?:MileageSummary}>(period,scope,app.timeZone,activityRevision,p.name);
  const [hour,filter]=useState<number>();
  function replay(a:number,b:number,world=p.currentWorld){
    const period=atInstant(atInstant({...range,kind:"custom"},"start",a),"end",b);
    close();app.go("trajectory",p.name,world,period);
  }
  function day(id:string){
    replay(...dayBounds(id,app.timeZone));
  }
  const visible=useMemo(()=>{
    if(!data || hour===undefined)return data?.sessions??[];
    const starts=new Set(data.activity.starts);
    return data.sessions.filter(s=>starts.has(s.startTime) && civilDate(s.startTime,app.timeZone).getUTCHours()===hour);
  },[data,hour,app.timeZone]);
  const [uuid, save] = useState(p.uuid),
    [error, fail] = useState(""),
    [note, say] = useState("");
  useEffect(() => {
    if (uuid) return;
    const c = new AbortController();
    api<{
      uuid: string;
    }>("player/" + encodeURIComponent(p.name) + "/uuid", {
      signal: c.signal
    }).then(d => save(d.uuid)).catch(() => {});
    return () => c.abort();
  }, [p.name]);
  async function remove(block: boolean) {
    if (!confirm((block ? "加入黑名单，停止采集并彻底清除 " : "彻底删除 ") + p.name + " 的全部历史记录？此操作无法撤销。")) return;
    try {
      if (block) await post("blacklist/add", {
        playerName: p.name
      });else await api("players/" + encodeURIComponent(p.name), {
        method: "DELETE"
      });
      close();
      await app.refresh();
      app.notify("已清除该玩家记录");
    } catch (e) {
      fail(errorText(e));
    }
  }
  return <Modal title={p.name} close={close} wide>
    <div className="row playerDetails"><PlayerAvatar name={p.name} size={44} />
      <button className="primary" onClick={() => {
        close();
        app.go("trajectory", p.name, p.currentWorld, range);
      }}><Route />轨迹回放</button>
      <span className="mono">{uuid || "UUID 未确认"}</span>
      {uuid && <button className="icon" title="复制 UUID" onClick={() => navigator.clipboard.writeText(uuid).then(() => say("已复制")).catch(() => fail("未能复制"))}><Copy /></button>}{note}
      <a target="_blank" rel="noreferrer" href={getNameMCProfileUrl(p.name)}>NameMC <ExternalLink /></a></div>
    <div className="metrics">{(["online", "distance", "afk", "active"] as Rank[]).map(k => <div key={k}>{rankTitles[k]}<b>{rankValue(p, k)}</b></div>)}</div>
    {!__VISITOR__ && data?.totals && <div className="distanceAudit">
      <b>传送分析<Help label="传送分析">仅统计仍有明细的连续位移。总分达到当前阈值即扣除。40 分以上且未达阈值的可疑段保留在里程中。缺少明细的历史里程单独列出，沿用原会话数据。</Help></b>
      <span>原始位移 {fmt(data.totals.retained)} 米</span>
      <span>扣除 {data.totals.count} 次 · {fmt(data.totals.excluded)} 米</span>
      {data.totals.archived>.05 && <span>沿用历史里程 {fmt(data.totals.archived)} 米</span>}
      <span>保留可疑段 {fmt(data.totals.uncertain)} 米</span>
    </div>}
    {readError && <p className="warning">{readError}</p>}
    {data ? <PersonalCharts data={data} zone={app.timeZone} replay={day} selected={hour} filter={filter}/> : !readError && <p role="status">正在读取游戏会话和活动日历…</p>}
    <p>{p.lastX || p.lastZ ? p.currentWorld + " · " : ""}{p.lastX || p.lastZ ? `X ${p.lastX}　Y ${p.lastY}　Z ${p.lastZ}` : "位置不可用"} · {fmt(p.pointsCount)} 个轨迹点</p>
    <p>首次记录 {date(p.firstSeen)}　最后记录 {date(p.lastSeen)}</p>
    {hour!==undefined && <div className="row between"><b>仅显示 {hour}:00 – {hour+1}:00 上线的游戏会话</b><button onClick={()=>filter(undefined)}>取消筛选</button></div>}
    {data && <SessionList key={hour??"all"} sessions={visible} replay={s=>replay(s.startTime,sessionEnd(s),s.world)} />}
    {!__VISITOR__ && <div className="row end"><button className="danger" onClick={() => remove(false)}>删除该玩家全部历史记录</button>
      <button className="danger" onClick={() => remove(true)}>停止采集并清除历史记录</button></div>}
    {error && <p className="warning">{error}</p>}
  </Modal>;
}

export function PlayerStatsView({
  app,
  active
}: ViewProps) {
  const [section,switchTo]=useState<typeof sections[number][0]>("server");
  const [range, change] = useState(() => initialRange("7d"));
  const { players, period, data, status, scope, warning, activityRevision } = useStatistics(app, active, range, section==="players");
  const stale=app.status.feed?.state==="lost" || app.status.feed?.state==="delayed";
  const [search, find] = useState(""),
    [sort, order] = useState<PlayerSortOption>("status"),
    [online, filter] = useState(false),
    [asc, flip] = useState(false);
  const [selected, select] = useState<{player:PlayerStats;period:string}>(),
    [pinned, pin] = useState(getPinnedPlayers),
    [poster, show] = useState<{players: PlayerStats[]; period?: Result} | null>(null);
  const rows = useMemo(() => active && section==="players" ? sortPlayers(players.filter(p => (!online || p.isOnline) && p.name.toLowerCase().includes(search.toLowerCase())), sort, asc ? "asc" : "desc", pinned) : [], [players, sort, asc, pinned, search, online, active,section]);
  const choose = (name:string) => {
    const player=players.find(p=>p.name===name);
    select(player?{player,period}:undefined);
  };
  const current = players.find(p => p.name === selected?.player.name);
  const sortBy = (key: PlayerSortOption) => {
    flip(key === sort ? !asc : key === "name");
    order(key);
  };
  const Direction = asc ? ArrowUp : ArrowDown;
  useEffect(() => {
    select(undefined);
    show(null);
  }, [scope]);
  if (!active) return null;
  return <div className="page statsPage">
    <header className="title"><h1>玩家统计 <small>{players.length} 人</small></h1>
      {section==="server" && <button disabled={!players.length || app.travel.loading} onClick={() => show({ players, period:data })}><Image />生成排行榜图片</button>}</header>
    <div className="statsTabs" role="group" aria-label="统计分类">
      {sections.map(([key,label,Icon])=><button key={key} aria-pressed={section===key} onClick={()=>switchTo(key)}><Icon/>{label}</button>)}
    </div>
    <div className="panel statsRange">
      <TimePicker headingIcon value={range} change={change} zone={app.timeZone} players={app.players} shown={data}/>
      {data && <div className="periodReadout">
        <time>{date(data.from)}</time> 至 <time>{date(data.to)}</time>
        <Help label="统计时间范围">在线状态以当前为准。跨时段游戏会话的移动里程和挂机时长按保留的轨迹统计。</Help>
      </div>}
      {!__VISITOR__ && "settings" in app && <TravelFilter filter={app.travel}/>}
    </div>
    {warning && <p className="warning">更新失败，暂时显示上次统计结果。{warning}</p>}
    {status ? <p role="status">{status}</p> : section==="rail" || section==="teleports" ?
      <TravelReport key={section} kind={section} app={app} period={period} scope={scope} revision={activityRevision} choose={choose}/> :
      !players.length ? <div className="quiet"><Users /><h2>{app.players.length ? "所选时段没有玩家记录" : "暂无玩家记录"}</h2>
      {!__VISITOR__ && "importFile" in app && !app.players.length && <button onClick={app.importFile}>导入并替换数据</button>}</div> : section==="server" ? <>
      <div className="boards">{(["online", "distance", "afk", "active"] as const).map(k => <Board key={k} players={players} k={k} show={choose} />)}</div>
      <ServerTrends period={period} scope={scope} zone={app.timeZone} revision={activityRevision} />
    </> :
      <div className="panel"><div className="row filters"><h2><Users/>玩家列表 · {rows.length}</h2>
        <input type="search" value={search} onChange={e => find(e.target.value)} placeholder="搜索玩家" aria-label="搜索玩家 ID" />
        <select value={sort} aria-label="玩家排序" onChange={e => sortBy(e.target.value as PlayerSortOption)}>
          {columns.map(k=><option key={k} value={k}>{playerColumns[k]}</option>)}
        </select><button title="切换顺序" onClick={() => flip(!asc)}><Direction />{asc?"正序":"倒序"}</button>
        <Toggle label="仅在线" on={online} change={filter} /></div>
        <div className="scroll"><table className="playersTable"><thead><tr>{columns.map(k=>
          <th key={k} scope="col" aria-sort={sort!==k?"none":asc?"ascending":"descending"}>
            <button title={"按"+playerColumns[k]+(sort===k ? asc?"倒序":"正序" : k==="name"?"正序":"倒序")} onClick={()=>sortBy(k)}>
              {playerColumns[k]}{sort===k && <Direction />}
            </button>
          </th>)}<th /></tr></thead>
        <tbody>{rows.map(p => <tr key={p.name}>
          <td><div className="row"><button aria-pressed={pinned.includes(p.name)} className="icon" title="置顶" onClick={() => pin(togglePinnedPlayer(p.name))}><Pin /></button>
            <button className="link" onClick={() => choose(p.name)}><PlayerAvatar name={p.name} />{p.name}</button></div></td>
          <td><span className={"presenceLabel"+(p.isOnline && !stale ? p.isAfk ? " idle" : " live" : "")}
            title={stale?"数据源中断，列表筛选沿用上次记录":undefined}>{stale?"待确认":!p.isOnline ? "离线" : p.isAfk ? "挂机" : "在线"}</span></td>
          <td>{formatDurationChinese(p.totalOnlineSeconds)}</td><td>{formatDurationChinese(metric(p,"active"))}</td>
          <td>{formatDurationChinese(metric(p,"afk"))}</td><td>{rankValue(p, "activeRatio")}</td><td>{fmt(p.totalDistanceTraveled)} 米</td>
          <td>{fmt(p.pointsCount)}{!__VISITOR__ && "settings" in app && p.pointsCount >= app.settings.maxHistoryPointsPerPlayer && <small> · 已达上限</small>}</td>
          <td>{fmt(p.sessionCount)}</td><td>{date(p.lastSeen)}</td><td><button onClick={() => app.go("trajectory", p.name, p.currentWorld, range)}>回放</button></td>
        </tr>)}</tbody></table></div>
        {!rows.length && <p>没有匹配的玩家</p>}</div>
    }
    {selected && <Details key={selected.player.name} app={app} p={current ?? selected.player} period={current?period:selected.period} scope={scope} range={range} activityRevision={activityRevision} close={() => select(undefined)} />}
    {poster && <LeaderboardImageModal players={poster.players} period={poster.period} close={() => show(null)} />}
  </div>;
}
