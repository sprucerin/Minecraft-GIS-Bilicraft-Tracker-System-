import { useEffect, useState, useMemo, useRef } from "react";
import {usePageVisible} from "../usePageVisible";
import { Map, Radar, Video, Download, SlidersHorizontal, MapPinned, Activity, Route, Locate, ChartColumn, X } from "lucide-react";
import { WorldTimeGroup, Slide, LayerList, Sidebar, ImportButton, type ViewProps } from "./common";
import { HeatCurveEditor } from "./HeatCurveEditor";
import { defaultHeatCurve } from "../utils/density";
import { MapView } from "./MapView";
import { api, clock, fmt, initialRange, query, rangeTime } from "../utils/api";
import { defaultLayers } from "../map/vectors";
import type { Camera, XY, Bounds } from "../map/coordinates";
import type { HeatStyle } from "../utils/renderHeat";
import { hoverFor } from "../utils/frames";
import { useFrame } from "./useFrame";
import type { ServerEventLog } from "../types";
import { BoxSelectionStatsModal } from "./BoxSelectionStatsModal";
import { HeatmapExportModal } from "./HeatmapExportModal";
import { VideoExportModal } from "./VideoExportModal";
import type { SceneView } from "../map/replayScene";
import type { HeatView } from "../map/heatVideo";
import { timeWindow } from "../shared";

const palettes = {
  thermal: "热成像",
  flame: "熔岩",
  plasma: "等离子",
  cyberpunk: "霓虹",
  emerald: "翡翠"
};
const styles: HeatStyle = {
  radius: 18,
  intensity: 20,
  curve: defaultHeatCurve,
  colorPalette: "thermal"
};

const groups = {
  all: "全部",
  online: "上线",
  offline: "离线",
  afk: "挂机",
  ...(__VISITOR__ ? {} : { record: "采集", system: "系统" })
};

function Logs({
  active,
  revision
}: {
  active: boolean;
  revision: number;
}) {
  const [list, set] = useState<ServerEventLog[]>([]),
    [open, show] = useState(false),
    [filter, change] = useState("all");
  const visible=usePageVisible();
  const cursor=useRef<{revision:number;id?:string}|undefined>(undefined);
  useEffect(() => {
    if (!active || !visible || cursor.current?.revision===revision) return;
    const ctrl = new AbortController();
    const after=cursor.current?.id;
    api<{
      events: ServerEventLog[];
      keep?:number;
    }>("events?limit=80"+(after?"&after="+encodeURIComponent(after):""), {
      signal: ctrl.signal
    }).then(d=>{
      if(ctrl.signal.aborted)return;
      cursor.current={revision,id:d.events[0]?.id??(d.keep?after:undefined)};
      set(old=>d.keep?d.events.concat(old.slice(0,d.keep)):d.events);
    }).catch(() => {});
    return () => ctrl.abort();
  }, [active,visible,revision]);
  function category(t: string) {
    return t.startsWith("record") ? "record" : t.includes("afk") ? "afk" : t === "player_online" ? "online" : t === "player_offline" ? "offline" : "system";
  }
  if (!list.length) return null;
  const items = list.filter(e => filter === "all" || filter === category(e.type));
  return <div className={"logs" + (open ? " expanded" : "")}>
    <button onClick={() => show(!open)} title="活动日志"><Activity />{open ? "活动日志" : <span>{clock(list[0].timestamp)}　{list[0].message}</span>}{open && <X />}</button>
    {open && <><select value={filter} onChange={e => change(e.target.value)}>{Object.entries(groups).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
      <div>{items.map(e => <p key={e.id}><time>{clock(e.timestamp)}</time>{e.message}</p>)}{!items.length && <p>没有相关记录</p>}</div></>}
  </div>;
}

export function HeatmapCanvas({
  app,
  active
}: ViewProps) {
  const {
    status,
    players,
    go,
    notify
  } = app;
  const [world, setWorld] = useState("Paralon"),
    [range, change] = useState(initialRange),
    [style, setStyle] = useState(styles);
  const [layers, setLayers] = useState(() => ({ ...defaultLayers, radar: true })),
    [search, find] = useState(""),
    [focus, locate] = useState<XY | null>(null);
  const readScene = useRef<(() => SceneView) | null>(null);
  const [video, exportVideo] = useState<HeatView>();
  const readCamera = useRef<(() => Camera) | null>(null),
    [box, select] = useState<Bounds | null>(null),
    [stats, inspect] = useState(false),
    [exporting, exportOpen] = useState<Camera | null>(null);
  const empty = !status.totalTrackedPlayers;
  const key = query(range, world);
  const frames=useFrame({world,status,active:active && !empty,range,style,readCamera,notify});
  const snapshot = frames.current?.data.world===world ? frames.current : undefined;
  const snap = snapshot?.data;
  // Keep the packed arrays out of React prop comparisons, especially in dev mode.
  const hover = useMemo(() => snap && hoverFor(snap), [snap]);
  function openVideo() {
    const scene=readScene.current?.();
    if (!scene) return;
    const now=Math.floor(Date.now()/60000)*60000;
    const [from,to]=range.kind==="all" ? [players.reduce((t,p)=>Math.min(t,p.firstSeen),now),now] :
      timeWindow(range.kind,rangeTime(range,"start"),rangeTime(range,"end"),now);
    exportVideo({...scene,from,to,heat:style,layers,players,snapshotId:status.snapshotId});
  }
  const openExport = () => exportOpen(readCamera.current?.() ?? null);
  useEffect(() => {
    select(null);
    inspect(false);
    exportOpen(null);
    exportVideo(undefined);
  }, [status.snapshotId, world]);
  const online = players.filter(p => p.isOnline && p.currentWorld === world && (p.lastX || p.lastZ));
  const replay = (name: string) => {
    inspect(false);
    go("trajectory", name, world, range);
  };
  const msg = !key ? "请确认起止时间" : "";
  return <div className="workbench">
    <Sidebar collapsible title="热力图" icon={<Map/>} footer={<div className="replayExports">
      <button disabled={empty || !key} onClick={openExport}><Download />导出图片</button>
      <button disabled={empty || !key} onClick={openVideo}><Video />导出视频</button>
    </div>}>
      <WorldTimeGroup world={world} onWorld={setWorld} range={range} zone={app.timeZone} change={change}/>
      <details className="group radarList" open><summary><Radar/>{app.status.feed?.state==="lost" || app.status.feed?.state==="delayed"?"上次在线":"在线玩家"} · {online.length}</summary>
        <input placeholder="搜索当前世界玩家" value={search} onChange={e => find(e.target.value)} />
        {online.filter(p => p.name.toLowerCase().includes(search.toLowerCase())).map(p => <div className="row" key={p.name}>
          <button className="radarPlayer" title={"定位 " + p.name} onClick={() => locate({
            x: p.lastX,
            z: p.lastZ
          })}><Locate /><span>{p.name}</span>{p.isAfk && <small>挂机</small>}</button>
          <button title="查看轨迹" aria-label={"查看 " + p.name + " 的轨迹"} className="icon" onClick={() => replay(p.name)}><Route /></button></div>)}
      </details>
      <LayerList layers={layers} set={setLayers} railway={app.map.railway}/>
      <details className="group"><summary><SlidersHorizontal />热力图外观</summary>
        <label>配色方案<select value={style.colorPalette} onChange={e => setStyle({
            ...style,
            colorPalette: e.target.value as HeatStyle["colorPalette"]
          })}>
          {Object.entries(palettes).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <HeatCurveEditor curve={style.curve} palette={style.colorPalette} histogram={snap?.histogram}
          frozen={frames.control.frozen} change={curve => setStyle(previous => ({...previous, curve}))}/>
        <Slide label="扩散半径" help="全景视图会放大过小的热力点。图片导出按设定的半径（米）渲染。" min={5} max={80} unit="米" value={style.radius} set={radius => setStyle({
          ...style,
          radius
        })} />
        <Slide label="热力强度" help="控制每个轨迹点贡献的热量。大片区域都达到最高色阶时可以调低，路线太淡时可调高。合并的停留只算一个点，静止满 60 秒的挂机记录不计入热力图。" min={1} unit="" value={style.intensity} set={intensity => setStyle({
          ...style,
          intensity
        })} />
        <Slide label="热力图不透明度" value={layers.heatAlpha} set={heatAlpha => setLayers({
          ...layers,
          heatAlpha
        })} />
      </details>
    </Sidebar>
    <MapView readScene={readScene} enableRail={()=>setLayers(l=>({...l,rail:true}))} switchWorld={setWorld} world={world} active={active} empty={empty} readCamera={readCamera} heat={snapshot?.picture} heatControl={frames.control} onCamera={frames.move} hover={hover} focus={focus} onPlayer={replay} layers={layers} app={app} select={select} box={box} message={msg} legend={snap && <span className="legend">低<i className={snap.style.colorPalette} />高</span>}>
      {empty ? <div className="empty">
        <div className="emptyIcon"><MapPinned /></div><h1>还没有轨迹数据</h1>
        {!__VISITOR__ && "settings" in app ? <>
          <p>导入已有的 JSON 备份{app.status.isMonitoring ? "，或等待下一次采样。" : "，或在设置中开启采集。"}</p>
          <div className="row"><ImportButton app={app} /><button onClick={() => go("settings")}>采集设置</button></div>
        </> : <p>有新的玩家轨迹时，地图会自动更新。</p>}
      </div> : <>
        {snap && !(snap.count??snap.points.length) && !msg && !frames.control.busy && !snapshot?.preview &&
          <span className="emptyNote">该范围内没有有效热力点</span>}
        {box && <div className="selection"><span>{fmt(box.maxX - box.minX)} × {fmt(box.maxZ - box.minZ)} 米</span>
          <button disabled={!key} onClick={() => inspect(true)}><ChartColumn />区域统计</button><button disabled={!key} onClick={() => openExport()}><Download />导出选区图片</button>
          <button className="icon" title="取消框选" onClick={() => select(null)}><X /></button></div>}
      </>}
      <Logs key={status.generation} active={active} revision={status.eventsRevision} />
    </MapView>
    {stats && box && active && <BoxSelectionStatsModal app={app} filter={key} bounds={box} close={() => inspect(false)} replay={replay} save={() => {
      inspect(false);
      openExport();
    }} />}
    {video && active && <VideoExportModal job={video} close={()=>exportVideo(undefined)} />}
    {exporting && active && <HeatmapExportModal app={app} world={world} filter={key} style={style} c={exporting} layers={layers} box={box} close={() => exportOpen(null)} />}
  </div>;
}
