import {TeleportZones} from "./TeleportZones";
import {DataExport} from "./DataExport";
import React, { useEffect, useState } from "react";
import {PositionAlerts} from "./PositionAlerts";
import {Performance} from "./Performance";
import "./settings.css";
import { Archive, Image, Scan, AlertTriangle, Clock3, Gauge, Radio, Database, ShieldCheck, Globe, UserX, Save, Download, Trash2, SlidersHorizontal } from "lucide-react";
import { api, post, errorText, date, instant } from "../utils/api";
import { ImportButton, Toggle, type PageProps } from "./common";
import type { MonitorSettings, PlayerStats } from "../types";
import { LeaderboardImageModal } from "./LeaderboardImageModal";
import { exportResolutions, type ExportResolution } from "../mapSource";

const frequentZones = ["Asia/Shanghai","Asia/Hong_Kong","Asia/Taipei","Asia/Tokyo","Asia/Singapore","UTC",
  "Europe/Berlin","Europe/London","America/New_York","America/Los_Angeles","Australia/Sydney"];
const zoneList = Intl.supportedValuesOf?.("timeZone") ?? [];
function DisplayZone({app}:{app:PageProps["app"]}){
  const {automaticZone,timeZone,selectZone}=app;
  const [last,remember]=useState(timeZone);
  return <div className="panel displayZone">
    <h2><Clock3/>显示时区</h2>
    <Toggle label="自动获取时区" on={automaticZone} change={auto=>selectZone(auto?"":last)}/>
    {automaticZone?<div className="settingLine"><span>当前时区</span><strong className="zoneName">{timeZone}</strong></div>:
      <label>手动选择时区<select value={timeZone} onChange={e=>{
        remember(e.target.value);
        selectZone(e.target.value);
      }}>
        <optgroup label="常用时区">{frequentZones.map(z=><option key={z}>{z}</option>)}</optgroup>
        <optgroup label="其他时区">{[...new Set([...zoneList,timeZone])].filter(z=>!frequentZones.includes(z)).map(z=><option key={z}>{z}</option>)}</optgroup>
      </select></label>}
    <output className="timeExample">{instant(Date.now())}</output>
    <small>仅在本浏览器生效。切换时区会调整时间、日历和每日统计的显示，采集记录保持不变。</small>
  </div>;
}

export function SettingsView({
  app,
  active
}: PageProps) {
  const {
    status,
    settings,
    players,
    refresh,
    notify
  } = app;
  const [exporting,openExport]=useState(false);
  const [section,tab]=useState<"general"|"alerts"|"monitor"|"zones">("general");
  const [draft, set] = useState(settings),
    [dirty, mark] = useState(false),
    [saving, busy] = useState(false);
  const [name, change] = useState(""),
    [poster, show] = useState<PlayerStats[] | null>(null);
  const [base,begin]=useState({settings,generation:status.generation,revision:status.settingsRevision});
  const saved = JSON.stringify(settings);
  useEffect(() => {
    if (!dirty){
      set(settings);
      begin({settings,generation:status.generation,revision:status.settingsRevision});
    }
  }, [saved, dirty,status.generation,status.settingsRevision]);
  useEffect(() => {
    set(settings);
    mark(false);
    show(null);
  }, [status.generation]);
  const edit = (obj: Partial<MonitorSettings>) => {
    set(p => ({
      ...p,
      ...obj
    }));
    mark(true);
  };
  async function action(run: () => Promise<string>) {
    busy(true);
    try {
      const msg = await run();
      await refresh();
      notify(msg);
    } catch (e) {
      notify("操作失败 · " + errorText(e));
    } finally {
      busy(false);
    }
  }
  function save(e: React.FormEvent) {
    e.preventDefault();
    const keys=(Object.keys(draft) as (keyof MonitorSettings)[]).filter(k=>draft[k]!==base.settings[k]);
    const changes=(source:MonitorSettings)=>Object.fromEntries(keys.map(k=>[k,source[k]]));
    if (keys.includes("maxHistoryPointsPerPlayer") && draft.maxHistoryPointsPerPlayer < settings.maxHistoryPointsPerPlayer && players.some(p => p.pointsCount > draft.maxHistoryPointsPerPlayer) && !confirm("降低上限会移除超过限制的旧坐标。将先备份，生涯统计不受影响。继续吗？")) return;
    void action(async () => {
      if(keys.includes("autoBackupSlots") && draft.autoBackupSlots<settings.autoBackupSlots){
        const {count}=await api<{count:number}>("backups/automatic-count");
        const excess=Math.max(0,count-draft.autoBackupSlots);
        if(!confirm("将保留 "+draft.autoBackupSlots+" 份自动备份，按当前文件数会清理 "+excess+" 份旧备份。继续吗？"))return "已取消保存";
      }
      const result = await post<{
        settings: MonitorSettings;
      }>("settings", {...changes(draft),base:{
        generation:base.generation,revision:base.revision,values:changes(base.settings)
      }});
      set(result.settings);
      mark(false);
      return "设置已保存";
    });
  }
  function block(n: string, remove = false) {
    if (!n.trim() || !remove && !confirm("加入黑名单，立即清空 " + n + " 的轨迹和统计，并停止采集该玩家的数据？")) return;
    void action(async () => {
      await post("blacklist/" + (remove ? "remove" : "add"), {
        playerName: n.trim()
      });
      change("");
      return remove ? "已移出黑名单" : "已加入黑名单并删除历史记录";
    });
  }
  function clear() {
    if (!confirm("将备份玩家数据后清空全部玩家、轨迹、活动日志和统计，并暂停采集。确定继续？")) return;
    void action(async () => {
      await post("clear");
      return "记录已清空，采集已暂停";
    });
  }
  const input = (key: "pollIntervalSec" | "maxHistoryPointsPerPlayer" | "minMovementThreshold" | "autoBackupIntervalHours" | "autoBackupSlots", label: string, min: number, max: number, step = 1) => <label>{label}<input type="number" value={Number.isNaN(draft[key]) ? "" : draft[key]} required min={min} max={max} step={step} onChange={e => edit({
      [key]: e.target.valueAsNumber
    })} /></label>;
  if(section==="zones")return <TeleportZones app={app} active={active} close={()=>tab("general")}/>;
  return <div className="page settings">
    <header className="title configHead">
      <div className="configTitle"><h1>系统设置</h1><small className={dirty?"unsaved":""}>{dirty ? "有未保存的更改" : "数据库 · SQLite"}</small></div>
      <div className="configTabs">
        <button aria-pressed={section==="general"} onClick={()=>tab("general")}><SlidersHorizontal/>常规设置</button>
        <button aria-pressed={section==="alerts"} onClick={()=>tab("alerts")}><AlertTriangle/>异常位置告警</button>
        <button onClick={()=>tab("zones")}><Scan/>传送区标记</button>
        <button aria-pressed={section==="monitor"} onClick={()=>tab("monitor")}><Gauge/>运行监控</button>
      </div>
      {section==="general" && <div className="row end"><button type="button" disabled={!dirty||saving} onClick={() => {
              mark(false);
              set(settings);
            }}>放弃更改</button>
          <button type="submit" form="configForm" className="primary" disabled={!dirty||saving}><Save />{saving ? "保存中…" : "保存设置"}</button></div>}
    </header>
    {active && section==="monitor" && <Performance/>}
    {section==="alerts" && <PositionAlerts key={JSON.stringify(status.positionLimits)} app={app} active={active}/>}
    <div className="configGrid" hidden={section!=="general"}>
      <form id="configForm" onSubmit={save}><fieldset disabled={saving}>
        <div className="stack"><div className="panel sourceCard">
        <h2><Globe />地图来源</h2>
        <label>Dynmap 网址<input type="url" required={draft.autoTrack} placeholder="粘贴地图首页或玩家 JSON 地址" value={draft.targetUrl} onChange={e => edit({
              targetUrl: e.target.value
            })} /></label>
        <label>铁路系统网址<input type="url" placeholder="粘贴铁路地图首页或 API 根地址" value={draft.railwayUrl} onChange={e => edit({
              railwayUrl: e.target.value
            })} /></label>
        <small>优先加载 Dynmap 平面图，铁路地图补充概览和缺块。两项留空时显示坐标网格。</small>
        <label>普通导出的底图分辨率上限<select value={draft.mapBlocksPerPixel} onChange={e => edit({mapBlocksPerPixel:Number(e.target.value) as ExportResolution})}>
          {exportResolutions.map(n => <option value={n} key={n}>{n} 米/像素</option>)}
        </select></label>
        <small>框选导出含底图的热力图时使用原生分辨率，不受此上限影响。</small>
        </div><DisplayZone app={app}/></div><div className="stack"><div className="panel"><h2><Radio/>数据采集</h2>
        <Toggle label="后台自动采集" on={draft.autoTrack} change={autoTrack => edit({
            autoTrack
          })} />
        <small>需要 Dynmap 网址。服务运行期间，关闭浏览器仍会继续采集。</small>
        <small>填写铁路系统网址后，后台采集会自动根据列车乘客名单记录铁路行程。</small>
        {status.railMonitor && settings.autoTrack && <small>{status.railMonitor.pluginOnline===false?"铁路插件离线，正在等待恢复":
          status.railMonitor.failed?"列车数据暂不可用，正在重试":
          !status.railMonitor.at?"等待列车快照":(status.railMonitor.mode==="ws"?"实时推送":"HTTP 轮询")+" · "+status.railMonitor.trains+" 列车 · "+status.railMonitor.riders+" 人乘车 · "+
          (status.railMonitor.geometry?"已载入线网":"等待线网")+" · "+new Date(status.railMonitor.at).toLocaleTimeString()}</small>}
        {!!status.errorMessage && <p className="warning">{status.errorMessage}</p>}
        <div className="fields">{input("pollIntervalSec", "采样间隔（秒）", 1, 60)}{input("maxHistoryPointsPerPlayer", "每位玩家轨迹点上限", 100, 10000000)}</div>
        <div className="rule" /><h2><SlidersHorizontal />移动与挂机判定</h2>
        {input("minMovementThreshold", "最小移动距离（米）", 0, 20, .01)}
        <small>连续静止满 60 秒记为挂机。相邻记录间的移动距离低于设定值时会合并。传送识别仅用于回放与统计，不改变采集记录。</small>
        </div><div className="panel"><h2><ShieldCheck />定时备份</h2>
        <Toggle label="自动备份" on={draft.autoBackupEnabled} change={autoBackupEnabled => edit({
            autoBackupEnabled
          })} />
        {draft.autoBackupEnabled && <>
          <div className="fields">{input("autoBackupIntervalHours", "备份间隔（小时）", 1, 720)}
            {input("autoBackupSlots", "自动备份保留份数", 1, 1000)}</div>
          <small>写入 <code>data/backups/auto/</code>，超出保留份数时删除最旧的自动备份。调低保留份数并保存会立即清理超额文件。其他备份均保留。</small>
        </>}
        {status.backupWarning && <p role="alert" className="warning">{status.backupWarning}</p>}
        <dl className="backupTimes">
          <dt>上次备份</dt><dd>{status.lastAutoBackupTime ? date(status.lastAutoBackupTime) : "暂无"}</dd>
          <dt>下次备份</dt><dd>{status.nextAutoBackupTime ? players.length ? date(status.nextAutoBackupTime) : "等待数据" : "已关闭"}</dd>
        </dl>
      </div></div>
      </fieldset></form>
      <div className="stack configData">
        <div className="panel"><h2><Database />数据管理</h2>
          <dl className="storageCounts">
            <div><dt>玩家</dt><dd>{players.length.toLocaleString()}</dd></div>
            <div><dt>轨迹点数</dt><dd>{status.totalDataPoints.toLocaleString()}</dd></div>
          </dl>
          <div className="fields"><ImportButton app={app} /><button onClick={()=>openExport(true)}><Download />导出数据</button></div>
          <small>可按时间和玩家导出 JSON 或 CSV。导入第 2 版 JSON 会先备份已有记录，再<strong>整体替换数据</strong>。</small>
          <button disabled={saving || !players.length} onClick={() => action(async () => {
            const r = await post<{
              filename: string;
            }>("backups/trigger",{displayZone:app.automaticZone?"":app.timeZone});
            return "已备份至服务器 data/backups/" + r.filename;
          })}><Archive/>立即创建服务器备份</button>
          <button disabled={!players.length || app.travel.loading} onClick={() =>
            api<{players:PlayerStats[]}>("statistics?timeRange=all&"+app.travel.query)
              .then(data=>show(data.players)).catch(e=>notify(errorText(e)))}><Image/>生成排行榜图片</button>
        </div>
        <div className="panel"><h2><UserX />黑名单 · {settings.blacklist.length}</h2>
          <small>手动加入黑名单会清除该玩家的全部历史记录。备份中已列入黑名单的玩家保留历史记录，仍然停止采集。</small>
          <div className="row"><input placeholder="玩家 ID" title="Minecraft 玩家 ID" value={name} onChange={e => change(e.target.value)} />
            <button disabled={saving || !name.trim()} onClick={() => block(name)}>停止采集并清除历史记录</button></div>
          {settings.blacklist.map(n => <div className="row between" key={n}>{n}<button disabled={saving} onClick={() => block(n, true)}>移出黑名单</button></div>)}
        </div>
        <div className="clearRecords">
          <small>清空后会暂停采集</small>
          <button className="danger" disabled={saving || !players.length} onClick={clear}><Trash2 />清空全部记录</button>
        </div>
      </div>
    </div>
    {active && exporting && <DataExport app={app} close={()=>openExport(false)}/>}
    {active && poster && <LeaderboardImageModal players={poster} close={() => show(null)} />}
  </div>;
}
