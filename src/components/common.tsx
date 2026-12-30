import {StrokePad} from "./StrokePad";
import {RangeInput} from "./RangeInput";
import {allowDirect, setDirect, watchDirect} from "../map/railLink";
import React, { useEffect, useId, useRef, useState } from "react";
import { ArrowUpFromLine, ChevronDown, ChevronLeft, Clock3, Globe, X, Layers, LoaderCircle } from "lucide-react";
import { Help } from "./Help";
import { atInstant, customRange, errorText, fixedPeriod, post, instant, localTimes, rangeInZone, type Period, type Range } from "../utils/api";
import { importLimitBytes, type TimeRange } from "../shared";
import type { MonitorSettings, PlayerStats, ServerStatus } from "../types";
import type { Layers as LayerOptions } from "../map/vectors";
import type { PositionAlert } from "../positionAlerts";
export type ReplayLink = {name:string; world?:string; range?:Range; position?:PositionAlert};
export type Page = "heatmap" | "trajectory" | "stats" | "settings" | "learning";
export type State = {
  map: import("../visitor").VisitorSummary["map"];
  annotate:(target:import("../learning").Target)=>void;
  travel: import("./TravelFilter").TravelFilterState;
  timeZone: string;
  automaticZone:boolean;
  selectZone:(zone:string)=>void;
  players: PlayerStats[];
  settings: MonitorSettings;
  status: ServerStatus;
  manual: number;
  refresh: () => Promise<void>;
  notify: (msg: string) => void;
  go: (p: Page, player?: string, world?: string, range?: Range, position?:PositionAlert) => void;
  importFile: () => void;
};
export type ViewState = State | (Pick<State, "go" | "timeZone" | "manual" | "refresh" | "notify" | "players" | "map"> & {
  status: import("../visitor").ViewStatus;
  travel: Pick<State["travel"], "query" | "replayQuery" | "rule" | "loading">;
  viewRevision: number;
});
export type ViewProps = { app: ViewState; active: boolean };

export type PageProps = {
  app: State;
  active: boolean;
};

export function Modal({
  title,
  close,
  children,
  wide = false
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} onCancel={e => {
    e.preventDefault();
    close();
  }} className={wide ? "wide" : ""} aria-label={title}>
    <header><h2>{title}</h2><button className="icon" aria-label="关闭" onClick={close}><X /></button></header>
    <div className="body">{children}</div>
  </dialog>;
}

export function FileImport({
  refresh,selectZone,
  notify,
  input
}: {
  refresh: () => Promise<void>;
  notify: (s: string) => void;
  selectZone:State["selectZone"];
  input: React.RefObject<HTMLInputElement | null>;
}) {
  const [busy, setBusy] = useState(false);
  async function load(file: File) {
    if (file.size > importLimitBytes) return notify("文件超过 512 MiB，未修改现有记录");
    if (!confirm("导入 " + file.name + " 将整体替换现有记录，即使文件中只有部分玩家或时段。已有记录会先备份，采集将暂停。新格式还会恢复地图网址、系统设置、黑名单、告警规则和文件内的显示时区。含训练数据的文件将恢复标注、模型及启用状态。仅导入可信文件。继续吗？")) return;
    setBusy(true);
    try {
      const data = await post<{
        stats: {
          displayZone?:string;
          playersCount: number;
          totalPoints: number;
        };
      }>("database/import", file);
      const s = data.stats;
      if(s.displayZone!==undefined)selectZone(s.displayZone);
      await refresh();
      notify(`已导入 ${s.playersCount} 人 · ${s.totalPoints} 个轨迹点。采集已暂停。`);
    } catch (e) {
      notify("导入失败 · " + errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return <><input type="file" accept=".json,application/json" hidden ref={input} onChange={e => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (f) void load(f);
    }} />{busy && <div className="veil"><LoaderCircle className="spin" />正在校验并导入，请保持窗口打开…</div>}</>;
}

export function ImportButton({
  app
}: {
  app: State;
}) {
  return <button className="primary" onClick={app.importFile}><ArrowUpFromLine />导入并替换数据</button>;
}
export const timeNames: Record<TimeRange, string> = {
  "1h": "1 小时",
  "6h": "6 小时",
  "24h": "24 小时",
  "7d": "7 天",
  "30d": "30 天",
  all: "全部",
  custom: "自定义"
};

export function TimeField({value,field,change,label=field==="start"?"开始时间":"结束时间"}:{
  value:Range;field:"start"|"end";change:(r:Range)=>void;label?:string;
}){
  const later=field==="start"?"startLater":"endLater";
  const times=localTimes(value[field],value.zone);
  const current=times[value[later] && times.length===2?1:0];
  return <div className="timeField">
    <label>{label}<input type="datetime-local" aria-label={label} step="0.001" value={value[field]}
      onChange={e=>change({...value,[field]:e.target.value,[later]:false})}/>
      {value[field] && !times.length && <small className="warning">此时刻在当前时区不存在</small>}
    </label>
    <div className="timeShortcuts" role="group" aria-label={field==="start"?"快捷调整起点":"快捷调整终点"}>
      {[-1,-.5,0,.5,1].map(h=><button type="button" key={h} disabled={h!==0 && current===undefined}
        onClick={()=>change(atInstant(value,field,h===0?Date.now():current+h*3600000,value.zone))}>
        {h===0?"现在时刻":(h>0?"+":"")+h+"h"}
      </button>)}
    </div>
    {times.length===2 && <label>{label}重复，请选择
      <select value={value[later]?1:0} onChange={e=>change({...value,[later]:e.target.value==="1"})}>
        {times.map((t,i)=><option key={t} value={i}>{instant(t)}</option>)}
      </select>
    </label>}
  </div>;
}

export function TimePicker({
  value: range,
  players,shown,
  zone,
  headingIcon = false,
  change
}: {
  value: Range;
  players: ViewState["players"];
  shown?: Period;
  zone: string;
  headingIcon?: boolean;
  change: (r: Range) => void;
}) {
  const value=rangeInZone(range,zone);
  function choose(kind:TimeRange){
    if(kind===value.kind)return;
    if(kind!=="custom")return change({...value,kind});
    const {from,to}=fixedPeriod(value,players,shown);
    change(customRange(from,to,zone));
  }
  return <div className="group"><h3>{headingIcon && <Clock3/>}时间范围 <small className="zone">{zone}</small></h3><div className="choices time">
    {(["1h", "24h", "7d", "30d", "all", "custom"] as const).map(k => <button key={k} aria-pressed={value.kind===k}
      onClick={()=>choose(k)}>{timeNames[k]}</button>)}
  </div>{value.kind==="custom" && (["start","end"] as const).map(field=>
    <TimeField key={field} field={field} value={value} change={change}/>)}</div>;
}

export function WorldSelect({world,onWorld}:{world:string;onWorld:(world:string)=>void}){
  return <label>世界<select aria-label="世界" value={world} onChange={e => onWorld(e.target.value)}>
    <option value="Paralon">帕拉伦 · Paralon</option>
    <option value="HyperionVoid">海伯利安 · HyperionVoid</option>
  </select></label>;
}

export function WorldTimeGroup({world,onWorld,range,change,zone,players,shown}:{
  world:string; onWorld:(world:string)=>void; range:Range; change:(value:Range)=>void; zone:string;
  players:ViewState["players"]; shown?:Period;
}){
  return <details className="group">
    <summary><Globe/>世界与时间</summary>
    <WorldSelect world={world} onWorld={onWorld}/>
    <TimePicker headingIcon value={range} change={change} zone={zone} players={players} shown={shown}/>
  </details>;
}

export function Slide({
  label, help, value, min = 0, max = 100, unit = "%", set
}: {
  label: string;
  help?: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  set: (v: number) => void;
}) {
  const id=useId();
  return <div className="slide">
    <span><label htmlFor={id}>{label}</label>{help && <Help label={label}>{help}</Help>}
      <output>{value} {unit}</output></span>
    <RangeInput id={id} min={min} max={max} value={value} onChange={e => set(+e.target.value)} />
  </div>;
}

export function Toggle({
  label, help, on, change
}: {
  label: string;
  help?: string;
  on: boolean;
  change: (v: boolean) => void;
}) {
  const id=useId();
  const input=<input id={id} type="checkbox" checked={on} onChange={e => change(e.target.checked)} />;
  if(!help)return <label className="toggle"><span>{label}</span>{input}</label>;
  return <div className="toggle withHelp">
    <label htmlFor={id}>{label}</label><Help label={label}>{help}</Help>{input}
  </div>;
}

function RailLinkToggle() {
  const enabled=React.useSyncExternalStore(watchDirect,allowDirect);
  return <Toggle label="允许铁路底图直连" on={enabled} change={setDirect}
    help="允许浏览器从铁路公共图床直接取图。图床可见你的网络地址和瓦片坐标。关闭后经 MGIS 获取底图。仅对本机浏览器生效，热力图、轨迹回放与导出共用此设置，线路与站名不受影响。"/>;
}

export function LayerList({
  layers, set, replay = false, exporting = false, railway = false
}: {
  layers: LayerOptions;
  set: (l: LayerOptions) => void;
  replay?: boolean;
  exporting?: boolean;
  railway?: boolean;
}) {
  const controls=<div className="group">
    {exporting && <h3><Layers/>地图图层</h3>}
    <Slide label="底图亮度" max={200} value={layers.light} set={light=>set({...layers,light})}/>
    {railway && !exporting && <RailLinkToggle/>}
    <Toggle label="坐标网格" on={layers.grid} change={grid=>set({...layers,grid})}
      help={exporting?undefined:"在地图上标出 X、Z 坐标。网格间距随缩放调整，方便估算位置和距离。"}/>
    {!replay && <Toggle label="在线玩家雷达" on={layers.radar} change={radar=>set({...layers,radar})}
      help={exporting?undefined:"显示当前世界在线玩家的最新位置。绿色为活跃，橙色为挂机。点击标记可查看该玩家的轨迹。"}/>}
    <Toggle label="地标与星门" on={layers.markers} change={markers=>set({...layers,markers})}
      help={exporting?undefined:"显示 Dynmap 中的地标和星门。开启后可以分别控制两类标记，放大地图可查看名称。"}/>
    {layers.markers && <div className="markerTypes">
      <Toggle label="地标" on={layers.landmarks} change={landmarks => set({...layers,landmarks})} />
      <Toggle label="星门" on={layers.stargates} change={stargates => set({...layers,stargates})} />
    </div>}
    <Toggle label="铁路与站名" on={layers.rail} change={rail=>set({...layers,rail})}
      help={exporting?undefined:"按线路颜色显示铁路和车站。点击线路查看沿途车站，点击车站查看经过的线路和换乘信息。"}/>
    {layers.rail && <div className="markerTypes railOptions">
      <StrokePad label="铁路" width={layers.railWidth} alpha={layers.railAlpha} change={(railWidth,railAlpha)=>set({...layers,railWidth,railAlpha})}/>
    </div>}
  </div>;
  if(exporting)return controls;
  return <details className="group">
    <summary><Layers/>地图图层<Help label="地图图层">图层可独立开关，底图随视野自动加载。点击线路或车站可查看详情。</Help></summary>
    {controls}
  </details>;
}

export function Sidebar({
  title, icon, footer, collapsible=false,
  children
}: {
  title: string;
  icon: React.ReactNode;
  footer?: React.ReactNode;
  collapsible?:boolean;
  children: React.ReactNode;
}) {
  const [open, toggle] = useState(collapsible);
  const [folded,fold]=useState(false);
  const [sliding,slide]=useState(false);
  const id=useId();
  const controls=footer?id+" "+id+"-footer":id;
  const action=(folded?"展开":"收起")+title+"侧栏";
  const mobile=React.useSyncExternalStore(watchMobile,isMobile);
  const hidden=mobile?!open:folded;
  useEffect(()=>{
    // A tab switch or a change to reduced motion can cancel transitionend.
    if(!sliding)return;
    const timer=window.setTimeout(()=>slide(false),320);
    return ()=>clearTimeout(timer);
  },[sliding,folded]);
  return <aside className={[open && "opened",collapsible && "foldable",folded && "folded",
    sliding && !mobile && "sliding"].filter(Boolean).join(" ")}
    onTransitionEnd={e=>{if(e.target===e.currentTarget && e.propertyName==="margin-left")slide(false)}}>
    {collapsible && <button className="sideHandle" type="button" aria-label={action} title={action}
      aria-controls={controls} aria-expanded={!folded} onClick={()=>{
        slide(!matchMedia("(prefers-reduced-motion: reduce)").matches);
        fold(v=>!v);
      }}><ChevronLeft aria-hidden/></button>}
    <h2 className="sideTitle desktopTitle" aria-hidden={hidden}>{icon}{title}</h2>
    <button className="sideTitle mobileTitle" type="button" aria-controls={controls} aria-expanded={open} onClick={() => toggle(!open)}>{icon}{title}<ChevronDown /></button>
    <div className="sideContent" id={id} inert={hidden}>{children}</div>
    {footer && <div className="sideFoot" id={id+"-footer"} inert={hidden}>{footer}</div>}
  </aside>;
}

const isMobile=()=>matchMedia("(max-width:820px)").matches;
function watchMobile(update:()=>void){
  const media=matchMedia("(max-width:820px)");
  media.addEventListener("change",update);
  return ()=>media.removeEventListener("change",update);
}
