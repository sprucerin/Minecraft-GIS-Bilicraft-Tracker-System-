import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Map, RefreshCw, Route, Users, X } from "lucide-react";
import { HeatmapCanvas } from "./components/HeatmapCanvas";
import { TrajectoryViewer } from "./components/TrajectoryViewer";
import { PlayerStatsView } from "./components/PlayerStatsView";
import type { ReplayLink, ViewState } from "./components/common";
import { useSnapshot } from "./useSnapshot";
import { viewerZone } from "./utils/api";
import type { VisitorSummary } from "./visitor";
import { defaultThreshold } from "./travel";
import logo from "./gis.svg";

const tabs = [["heatmap", "热力图", Map], ["trajectory", "轨迹回放", Route], ["stats", "玩家统计", Users]] as const;

export default function VisitorApp() {
  const [page, setPage] = useState<typeof tabs[number][0]>("heatmap");
  const [redirect, setRedirect] = useState<ReplayLink | null>(null);
  const [notice, notify] = useState("");
  const { data, offline, busy, manual, refresh } = useSnapshot<VisitorSummary>("public/status", notify);
  const threshold=data?.jumpThreshold ?? defaultThreshold;
  const travel=useMemo(()=>({query:"",replayQuery:"",loading:false,rule:{speed:0,threshold}}),[threshold]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(""), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!data) return <div className="veil">{offline ? "无法连接地图服务" : "正在加载地图…"}
    {offline && <button onClick={refresh}>重新连接</button>}</div>;
  const {feed,currentOnlineCount}=data.status;
  const stale=feed?.state==="lost" || feed?.state==="delayed";
  const age=feed?.ageSec==null?"尚无成功采集":feed.ageSec<60?feed.ageSec+" 秒前更新":Math.floor(feed.ageSec/60)+" 分钟前更新";
  const label=offline?"连接中断":feed?.state==="paused"?"采集已暂停":feed?.state==="starting"?"正在连接":
    stale?(feed.state==="lost"?"数据源异常":"数据延迟"):currentOnlineCount+" 在线";
  const app: ViewState = {
    ...data, travel, timeZone: viewerZone(), manual, refresh, notify,
    go(next, name, world, range) {
      if (next !== "heatmap" && next !== "trajectory" && next !== "stats") return;
      if (name) setRedirect({ name, world, range });
      setPage(next);
    }
  };
  return <div className="shell visitor">
    <header className="top">
      <div className="brand"><img src={logo} alt="" /><span>Minecraft <strong>GIS</strong><small>v{__MGIS_VERSION__}</small></span></div>
      <nav aria-label="主导航">{tabs.map(([id, title, Icon]) =>
        <button key={id} onClick={() => setPage(id)} aria-current={page === id ? "page" : undefined}>
          <Icon />{title}
        </button>)}</nav>
      <div className="system">
        <span className={offline ? "error" : stale?"visitorStale":"visitorOnline"}
          title={label+" · "+age+(stale?"，在线状态和位置为最后一次记录":"")}><Users />
          {label}{stale && <small>{age} · 显示上次记录</small>}</span>
        <button aria-label="刷新状态" title="刷新状态与玩家列表" className="icon" disabled={busy} onClick={refresh}>
          <RefreshCw className={busy ? "spin" : ""} />
        </button>
      </div>
    </header>
    <main>
      <section hidden={page !== "heatmap"}><HeatmapCanvas app={app} active={page === "heatmap"} /></section>
      <section hidden={page !== "trajectory"}><TrajectoryViewer app={app} active={page === "trajectory"} redirect={redirect} /></section>
      <section hidden={page !== "stats"}><PlayerStatsView app={app} active={page === "stats"} /></section>
    </main>
    {notice && <div className="toast" role="status"><AlertCircle />{notice}
      <button className="icon" aria-label="关闭通知" onClick={() => notify("")}><X /></button></div>}
  </div>;
}
