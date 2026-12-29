import {LearningPage} from "./components/LearningPage";
import type {Target} from "./learning";
import { useTravelFilter } from "./components/TravelFilter";
import { useEffect, useCallback, useRef, useState } from "react";
import { readPreference, zoneKey } from "./utils/timeZone";
import logo from "./gis.svg";
import { RefreshCw, Map, Route, Users, BrainCircuit, Settings, X, AlertCircle } from "lucide-react";
import {validLimits,type Limits} from "./positionAlerts";
import { useSnapshot } from "./useSnapshot";
import { post, viewerZone, type Range } from "./utils/api";
import type { ServerStatus, MonitorSettings } from "./types";
import { FileImport, type Page, type State, type ReplayLink } from "./components/common";
import { HeatmapCanvas } from "./components/HeatmapCanvas";
import { TrajectoryViewer } from "./components/TrajectoryViewer";
import { SettingsView } from "./components/SettingsView";
import { PlayerStatsView } from "./components/PlayerStatsView";
const tabs = [["heatmap", "热力图", Map], ["trajectory", "轨迹回放", Route], ["stats", "玩家统计", Users], ["learning","传送识别",BrainCircuit], ["settings", "系统设置", Settings]] as const;
type Summary = {
  settings: MonitorSettings;
  status: ServerStatus;
};
async function prepare(info: Summary, old: Summary | null) {
  if(!old && !info.status.positionLimits){
    try {
      const legacy=JSON.parse(localStorage.getItem("bilicraft.positionLimits.v1")??"null");
      if(validLimits(legacy)){
        info.status.positionLimits=await post<Limits>("position-alerts/rules",{limits:legacy,initial:true});
        localStorage.removeItem("bilicraft.positionLimits.v1");
      }
    } catch { /* Local storage may be unavailable. The original rule is retained on error. */ }
  }
  // Keep the replay classifier stable across unchanged five-second status polls.
  if(old && old.settings!==info.settings && JSON.stringify(old.settings.teleportZones)===JSON.stringify(info.settings.teleportZones)){
    info.settings.teleportZones=old.settings.teleportZones;
  }
  if(old && old.status.analysisModel!==info.status.analysisModel && JSON.stringify(old.status.analysisModel)===JSON.stringify(info.status.analysisModel)){
    info.status.analysisModel=old.status.analysisModel;
  }
}
export default function App() {
  const [zone,setZone]=useState(readPreference);
  const [page, setPage] = useState<Page>("heatmap"),
    [redirect, setRedirect] = useState<ReplayLink | null>(null);
  const [sample,selectSample]=useState<Target>();
  const [notice, notify] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { data, offline, busy, manual, refresh } = useSnapshot("status", notify, prepare);
  const go = useCallback((p: Page, player?: string, world?: string, range?: Range, position?: ReplayLink["position"]) => {
    if (player) setRedirect({
      name: player, world, range, position
    });
    selectSample(undefined);
    setPage(p);
  }, []);
  useEffect(() => {
    if (notice) {
      const id = setTimeout(() => notify(""), 8000);
      return () => clearTimeout(id);
    }
  }, [notice]);
  const travel=useTravelFilter(data?data.status.mapId+":"+data.status.serverStartTime:"",data?.settings.teleportZones,data?.status.analysisModel);
  if (!data) return <div className="veil">{offline ? "无法连接 MGIS 服务" : "正在读取数据库…"}<button onClick={refresh}>重新连接</button></div>;
  const app: State = {
    travel,
    annotate:target=>{selectSample(target);setPage("learning")},
    ...data,
    map: { markers: !!data.settings.targetUrl, railway: !!data.settings.railwayUrl },
    timeZone: viewerZone(zone),
    automaticZone: !zone,
    selectZone: next => {
      setZone(next);
      try {
        if (next) localStorage.setItem(zoneKey,next);
        else localStorage.removeItem(zoneKey);
      } catch {
        notify("浏览器无法保存时区，本次打开期间仍然有效");
      }
    },
    manual,
    go,
    notify,
    refresh,
    importFile: () => input.current?.click()
  };
  const s = data.status;
  const state = offline ? "离线" : !s.isMonitoring ? "采集已暂停" : s.lastPollStatus === "ok" ? "采集中" : s.lastPollStatus === "idle" ? "连接中" : s.lastPollStatus === "warning" ? "正在重试" : "连接异常";
  return <div className="shell">
    <header className="top">
      <div className="brand">
        <img src={logo} alt="" />
        <span>Minecraft <strong>GIS</strong><small>v{__MGIS_VERSION__}</small></span>
      </div>
      <nav aria-label="主导航">{tabs.map(([id, text, Icon]) => <button key={id} onClick={() => go(id)} aria-current={page === id ? "page" : undefined}><Icon />{text}</button>)}</nav>
      <div className="system"><span className="metric"><Users/>{s.feed?.state==="lost" || s.feed?.state==="delayed"?"上次 ":""}{s.currentOnlineCount} 在线</span>
        <button className={"status " + (state === "采集中" ? "ok" : offline || s.lastPollStatus === "error" ? "error" : "")} onClick={() => go("settings")} title={s.errorMessage || state}><i />{state}</button>
        <button title="刷新状态与玩家列表，自动模式下同步热力点" aria-label="刷新状态" className="icon" disabled={busy} onClick={refresh}><RefreshCw className={busy ? "spin" : ""} /></button>
      </div>
    </header>
    <main>
      <section hidden={page !== "heatmap"}><HeatmapCanvas app={app} active={page === "heatmap"} /></section>
      <section hidden={page !== "trajectory"}><TrajectoryViewer app={app} active={page === "trajectory"} redirect={redirect} /></section>
      <section hidden={page !== "stats"}><PlayerStatsView app={app} active={page === "stats"} /></section>
      {page==="learning" && <section><LearningPage app={app} target={sample}/></section>}
      <section hidden={page !== "settings"}><SettingsView app={app} active={page === "settings"} /></section>
    </main>
    <FileImport selectZone={app.selectZone} refresh={refresh} notify={notify} input={input} />
    {notice && <div className="toast" role="status"><AlertCircle />{notice}<button className="icon" aria-label="关闭通知" onClick={() => notify("")}><X /></button></div>}
  </div>;
}
