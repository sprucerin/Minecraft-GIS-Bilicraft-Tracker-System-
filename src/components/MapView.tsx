import React, { useMemo, useLayoutEffect, useRef, useState } from "react";
import { containsCoordinate, type Extent } from "ol/extent.js";
import Overlay from "ol/Overlay.js";
import DoubleClickZoom from "ol/interaction/DoubleClickZoom.js";
import {unByKey} from "ol/Observable.js";
import type {Target} from "../learning";
import {useSampleOverlay,type SampleView} from "../map/sampleOverlay";
import {TeleportInfo} from "./TeleportInfo";
import {JumpDetails,type JumpSelection} from "./JumpDetails";
import {RailInfo,useRail} from "./RailInfo";
import {MapSearch} from "./MapSearch";
import {places,tools,startMeasure,type Tool,type Place} from "../map/tools";
import "./mapTools.css";
import { Ruler, X, Plus, Minus, LocateFixed, Scan } from "lucide-react";
import { zoomByDelta } from "ol/interaction/Interaction.js";
import "ol/ol.css";
import type { TeleportZone } from "../travel";
import type { ViewState } from "./common";
import { useBasemap } from "./useBasemap";
import { RefreshButton, type Control } from "./MapSnapshots";
import { previousView, type HoverIndex } from "../utils/frames";
import { useVectors } from "./useVectors";
import { timings } from "../utils/performance";
import type { Visit } from "../utils/replay";
import { fmt, instant } from "../utils/api";
import { bitmapLayer, createEngine, type Engine } from "../map/engine";
import { fromMap, toMap, toExtent, snapshotExtent, type XY, type Bounds, type Camera } from "../map/coordinates";
import { markerFeatures, radarFeatures, replace, visibility, type Layers } from "../map/vectors";
import type { groupLayers } from "../map/playback";
import { followCamera, type SceneView } from "../map/replayScene";
import type { frame } from "../utils/track";

const useReviewOverlay = __VISITOR__ ? () => {} : useSampleOverlay;

type Props = {
  world: string; active: boolean; empty: boolean; layers: Layers; app: ViewState;
  children?: React.ReactNode; legend?: React.ReactNode; message?: string;
  readScene?: React.RefObject<(() => SceneView) | null>;
  readCamera?: React.RefObject<(() => Camera) | null>;
  onCamera?: (camera:Camera)=>void;
  heatBounds?: Bounds;
  heat?: ImageBitmap | null; heatControl?: Control; hover?: HoverIndex["hover"];
  enableRail:()=>void;
  switchWorld?: (world:string)=>void;
  focus?: XY | null; onPlayer?: (n: string) => void;
  zones?: TeleportZone[]; drawing?: {active:boolean;set:(active:boolean)=>void};
  box?: Bounds | null; select?: (b: Bounds | null) => void;
  sample?:SampleView;
  inspectJump?:(enabled:boolean)=>void;
  playback?: (world: string) => ReturnType<typeof groupLayers>;
  cursors?: ReturnType<typeof frame>[]; time?: number; follow?: number | "all"; seek?: (v:Visit)=>void; pause?:()=>void;
};

function useImage(engine: React.RefObject<Engine | null>, clip?: Extent, picture?: ImageBitmap | null, bounds?: Bounds, opacity = 100) {
  const overlay = useRef<ReturnType<typeof bitmapLayer> | null>(null);
  const visible=!!picture && !!bounds && !!clip;
  useLayoutEffect(()=>{
    if(!visible)return;
    const map=engine.current!.map;
    const next=overlay.current=bitmapLayer();
    map.addLayer(next.layer);
    return ()=>{map.removeLayer(next.layer);next.dispose();overlay.current=null};
  },[visible]);
  useLayoutEffect(()=>{
    if(picture && bounds && clip)overlay.current?.update(picture,bounds,clip);
  },[picture,bounds,clip]);
  useLayoutEffect(()=>overlay.current?.opacity(opacity/100),[visible,opacity]);
}

export function MapView(p: Props) {
  const { world,active,app,layers,empty,playback } = p;
  const { snapshotId, mapId } = app.status;
  const {data, loading} = useVectors(app, world, active, layers);
  const target = useRef<HTMLDivElement>(null), scale = useRef<HTMLSpanElement>(null);
  const coords = useRef<HTMLSpanElement>(null), nearby = useRef<HTMLSpanElement>(null);
  const engine = useRef<Engine | null>(null);
  const bounds=p.heatControl?.data?.bounds;
  const clip=useMemo(()=>active && bounds ? snapshotExtent(world,bounds) : undefined,[active,world,bounds]);
  // A transient heat overlay has no saved snapshot boundary or refresh control.
  const heatExtent=useMemo(()=>p.heatBounds?toExtent(p.heatBounds):clip,[p.heatBounds,clip]);
  const latest = useRef({props:p,clip});
  latest.current = {props:p,clip};
  const [mode,measure]=useState<Tool|null>(null), [result,report]=useState("");
  const [location,locate]=useState<Place>();
  const placesOnMap=useMemo(()=>places(world,[],data),[world,data.rail,data.markers]);
  const index=useMemo(()=>[...places(world,app.players),...placesOnMap],[world,app.players,placesOnMap]);
  function choose(place:Place) {
    p.switchWorld?.(place.world);
    if(place.target) {
      p.enableRail();
      rail.locate(place.target,true);
      return;
    }
    rail.close();
    locate({...place});
  }
  const [localMarking,setLocalMarking] = useState(false);
  const marking=p.drawing?.active??localMarking;
  const mark=p.drawing?.set??setLocalMarking;
  const [c, setCamera] = useState<Camera>();
  const pinned=useRef(false);
  const [offset,page]=useState(0);
  const [tip,showTip]=useState<{items:Visit[];x:number;y:number;fixed:boolean}>();
  const [labelTarget,setTarget]=useState<Target>();
  function visit(v:Visit){
    latest.current.props.seek?.(v);
    if (!__VISITOR__) setTarget(v.target);
  }
  useLayoutEffect(()=>setTarget(undefined),[world,active,mode]);
  const [picked,inspect]=useState<JumpSelection>();
  const path = useRef<ReturnType<typeof groupLayers> | null>(null);

  useLayoutEffect(() => {
    const instance = engine.current = createEngine(target.current!, scale.current!, {
      heat:!!latest.current.props.heatControl,
      moved: c=>{setCamera(c);latest.current.props.onCamera?.(c)},
      select: b => { latest.current.props.select?.(b); mark(false); },
      player: n => latest.current.props.onPlayer?.(n),
      hover: (x,z,label) => {
        if (coords.current) coords.current.textContent = "X " + x + "   Z " + z;
        const {clip,props}=latest.current;
        const hit = clip && containsCoordinate(clip,toMap(x,z)) ? props.hover?.(x,z) : undefined;
        const info = hit ? "快照内 150 米 · " + fmt(hit.nearby) + " 点" + (hit.name ? " · 最近 " + hit.name : "") : "";
        if (nearby.current) nearby.current.textContent = [label,info].filter(Boolean).join(" · ");
      },
      leave: () => {
        if (coords.current) coords.current.textContent = "";
        if (nearby.current) nearby.current.textContent = "";
      }
    });
    let began=0, count=0;
    const perf=instance.map.on("postrender",()=>{
      const view=instance.map.getView();
      if(!view.getInteracting() && !view.getAnimating()){began=0;return}
      if(latest.current.props.heatControl && instance.map.getSize()?.every(Boolean)){
        latest.current.props.heatControl.motion(instance.read());
      }
      const t=performance.now();
      if(!began){began=t;count=0;return}
      if(++count>=4)timings.fps=1000*count/(t-began);
    });
    return () => {unByKey(perf); instance.dispose(); engine.current = null; };
  }, []);

  useLayoutEffect(() => {
    mark(false);
    measure(null);
    if (!active) return;
    const e = engine.current!;
    e.activate(world,previousView(snapshotId,world));
    if (p.readCamera) p.readCamera.current = e.read;
    return () => {
      if (p.readCamera) p.readCamera.current = null;
      e.deactivate();
    };
  }, [world,active,snapshotId]);
  useReviewOverlay(engine,p.sample);
  const base = useBasemap(engine,world,mapId,active,!!(app.map.markers || app.map.railway));
  useImage(engine,heatExtent,p.heat,p.heatBounds??bounds,layers.heatAlpha);
  useLayoutEffect(()=>engine.current!.boundary(clip),[clip]);
  useLayoutEffect(()=>{
    const {map,drag,pick}=engine.current!;
    const dbl=map.getInteractions().getArray().find(i=>i instanceof DoubleClickZoom);
    pick.setActive(!mode);
    dbl?.setActive(!mode);
    report("");
    if(!active)return;
    const stop=mode && startMeasure(map,mode,report);
    const cancel=(e:KeyboardEvent)=>{if(e.key==="Escape") measure(null)};
    window.addEventListener("keydown",cancel);
    const key=map.on("dblclick",e=>{
      const control=latest.current.props.heatControl;
      if(mode || drag.getActive() || control){
        e.preventDefault();
        if(!mode && !drag.getActive() && control && !control.disabled && !control.busy &&
            "pointerType" in e.originalEvent && e.originalEvent.button===0 && e.originalEvent.pointerType==="mouse") control.run();
        return false;
      }
    });
    return ()=>{window.removeEventListener("keydown",cancel);unByKey(key);stop?.()};
  },[mode,active,world]);
  useLayoutEffect(() => { if(marking)measure(null);engine.current!.drag.setActive(marking); },[marking]);
  useLayoutEffect(() => { engine.current!.box(p.box,p.zones); },[p.box,p.zones,world]);
  useLayoutEffect(() => { visibility(engine.current!.vectors,layers); },[layers]);
  useLayoutEffect(() => {
    const v = engine.current!.vectors;
    replace(v.markers,active && data?.markers ? markerFeatures(data.markers,layers) : []);
  },[active,data.markers,layers.landmarks,layers.stargates]);
  useLayoutEffect(() => {
    replace(engine.current!.vectors.radar,active && layers.radar ? radarFeatures(app.players,world) : []);
  },[app.players,active,world,layers.radar]);
  useLayoutEffect(() => {
    if(p.focus) locate({...p.focus,world,name:"",kind:""});
  },[p.focus]);
  useLayoutEffect(()=>{
    if(!location)return;
    if(!active || location.world!==world){locate(undefined);return}
    const map=engine.current!.map, view=map.getView(), center=toMap(location.x,location.z);
    const element=document.createElement("div");
    element.className="locationPulse";
    const ring=new Overlay({element,position:center,positioning:"center-center",stopEvent:false});
    map.addOverlay(ring);
    view.cancelAnimations();
    view.animate({center,resolution:Math.min(view.getResolution()!,2),duration:380});
    const id=window.setTimeout(()=>locate(undefined),2200);
    return ()=>{clearTimeout(id);map.removeOverlay(ring);ring.dispose()};
  },[location,active,world]);
  useLayoutEffect(() => {
    if (!active || !playback) return;
    const map = engine.current!.map;
    const began=performance.now();
    const track = path.current = playback(world);
    for (const layer of track.layers) {
      layer.setZIndex(10);
      map.addLayer(layer);
    }
    track.update(latest.current.props.cursors??[],latest.current.props.time??0);
    timings.layers=performance.now()-began;
    return () => {
      path.current = null;
      for (const layer of track.layers) {
        map.removeLayer(layer);
        layer.getSource()?.dispose();
        layer.dispose();
      }
    };
  },[world,active,playback]);
  useLayoutEffect(()=>{
    if(!picked)return;
    const dismiss=(e:KeyboardEvent)=>{if(e.key==="Escape")inspect(undefined)};
    window.addEventListener("keydown",dismiss);
    p.inspectJump?.(true);
    return ()=>{p.inspectJump?.(false);window.removeEventListener("keydown",dismiss)};
  },[!!picked,p.inspectJump]);
  useLayoutEffect(()=>{inspect(undefined)},[active,mode,playback,world,p.time]);
  useLayoutEffect(()=>{
    showTip(undefined);
    if(!active || mode || !playback)return;
    const {map}=engine.current!;
    const node=target.current!;
    pinned.current=false;
    const hide=()=>{pinned.current=false;showTip(undefined)};
    const clear=()=>{if(!pinned.current)hide()};
    const keys=[
      map.on("movestart",hide),
      map.on("pointermove",e=>{
        if(e.dragging || pinned.current || e.originalEvent instanceof PointerEvent && e.originalEvent.pointerType==="touch")return;
        const pos=fromMap(e.coordinate),resolution=map.getView().getResolution()!;
        if(path.current?.jumps(pos,6*resolution).length){node.style.cursor="pointer";clear();return}
        if(picked)return;
        const items=path.current?.hits(pos,8*resolution);
        if(!items?.length){clear();return}
        showTip({items,x:e.pixel[0]+14,y:e.pixel[1]+14,fixed:false});
      }),
      map.on("singleclick",e=>{
        const pos=fromMap(e.coordinate),resolution=map.getView().getResolution()!;
        const jumps=path.current?.jumps(pos,6*resolution)??[];
        hide();
        setTarget(undefined);
        if(jumps.length){
          latest.current.props.pause?.();
          inspect({items:jumps,left:e.pixel[0]>(map.getSize()?.[0]??0)/2});
          return false;
        }
        inspect(undefined);
        const items=path.current?.hits(pos,9*resolution)??[];
        if(items.length===1)visit(items[0]);
        else if(items.length){
          items.sort((a,b)=>a.time-b.time);
          latest.current.props.pause?.();
          pinned.current=true;
          page(0);
          showTip({items,x:e.pixel[0],y:e.pixel[1],fixed:true});
        }
        if(items.length)return false;
      })
    ];
    node.addEventListener("pointerleave",clear);
    return ()=>{unByKey(keys);node.removeEventListener("pointerleave",clear)};
  },[active,mode,playback,picked]);
  useLayoutEffect(()=>{
    if(!active || !p.cursors)return;
    path.current?.update(p.cursors,p.time??0,layers.rail && layers.overlap ? data.rail??null : undefined);
    if(p.follow===undefined || mode || picked)return;
    const map=engine.current!.map, view=map.getView();
    if(view.getInteracting() || view.getAnimating())return;
    const next=followCamera(p.cursors,p.follow,map.getSize()!,view.getResolution()!);
    if(!next)return;
    const target=next.center, center=view.getCenter()!;
    if(next.resolution!==view.getResolution())view.setResolution(next.resolution);
    if(Math.hypot(center[0]-target[0],center[1]-target[1])>view.getResolution()!*.8)view.setCenter(target);
  },[p.cursors,p.time,p.follow,mode,playback,active,world,layers.rail,layers.overlap,data.rail]);

  const rail=useRail(engine,data.rail,c?.resolution??1,active && layers.rail,world,!!p.heatControl,layers.railWidth/100);
  useLayoutEffect(()=>{
    const ref=p.readScene;
    if(!ref || !active)return;
    ref.current=()=>({
      camera:engine.current!.read(), vectors:data, system:rail.system, focus:rail.focus,
      base:!!(app.map.markers || app.map.railway),
      railway:!!app.map.railway, markers:!!app.map.markers
    });
    return ()=>{ref.current=null};
  },[p.readScene,active,data,rail.system,rail.focus,app.map]);
  const zoom = (delta: number) => zoomByDelta(engine.current!.map.getView(),delta,undefined,180);
  const jump = picked && engine.current && path.current && {
    selection:picked, engine:engine.current, paths:path.current, close:()=>inspect(undefined)
  };
  return <div className={"map" + (empty ? " blank" : "") + (app.map.markers || app.map.railway ? " mapped" : "")}>
    <div className={"mapTarget" + (marking ? " marking" : "")} ref={target} tabIndex={0} role="region"
      aria-label="交互式世界地图" style={{"--light":layers.light + "%"} as React.CSSProperties} />
    <div className="frameControls">
      {c && p.heatControl && <RefreshButton c={c} control={p.heatControl} />}
      {active && layers.rail && data.rail && <RailInfo key={world} mapId={mapId} data={data.rail} rail={rail}/>}
    </div>
    <MapSearch world={world} index={index} choose={choose}/>
    <div className="tools">
      <button className="icon" title="放大" onClick={() => zoom(.5)}><Plus /></button>
      <button className="icon" title="缩小" onClick={() => zoom(-.5)}><Minus /></button>
      <button className="icon" title="重置视图" onClick={() => {
        engine.current?.home();
        if (p.heatControl && !p.heatControl.frozen) p.heatControl.settle();
      }}><LocateFixed /></button>
      {p.select && !empty && <button className="icon" title="框选区域" aria-pressed={marking} onClick={() => {
        measure(null); mark(!marking);
        p.select?.(null);
      }}><Scan /></button>}
      <button className="icon" title="测距与面积" aria-pressed={!!mode} onClick={()=>{
        mark(false); if(!mode) p.select?.(null); measure(mode?null:"line");
      }}><Ruler/></button>
    </div>
    {mode && <div className="measurePanel">
      <div className="row">{(Object.keys(tools) as Tool[]).map(k=><button key={k} aria-pressed={mode===k} onClick={()=>measure(k)}>{tools[k]}</button>)}
      <button className="icon" aria-label="退出测距" onClick={()=>measure(null)}><X/></button></div>
      <small>{mode==="box"?"点击两个对角点":"单击加点，双击完成"} · 重新绘制可替换 · Esc 退出</small>
      {result && <output>{result}</output>}
    </div>}
    {(marking || p.message || loading) && <div className="mapHint">{marking ? "拖动框选 · Esc 取消" : p.message || loading}</div>}
    {tip && <div className={"visitTip"+(tip.fixed?" fixed":"")} style={{left:Math.max(4,Math.min(tip.x,(c?.width??0)-295)),top:Math.max(4,Math.min(tip.y,(c?.height??0)-(tip.fixed?290:155)))}}>
      {tip.fixed && <div className="row between"><b>选择经过时刻 · {tip.items.length}</b><button className="icon" aria-label="关闭时刻" onClick={()=>{pinned.current=false;showTip(undefined)}}><X/></button></div>}
      {tip.items.slice(tip.fixed?offset:0,tip.fixed?offset+30:1).map((v,i)=><button key={i} tabIndex={tip.fixed?0:-1} onClick={()=>{pinned.current=false;showTip(undefined);visit(v)}}>
        <b>{v.name} · {instant(v.time)}</b><small>X {fmt(v.x)}　Y {fmt(v.y)}　Z {fmt(v.z)}</small>
        <small>{fmt(v.speed)} 米/秒 · 海拔 {fmt(v.y)} 米 · 累计 {fmt(v.distance)} 米</small>
      </button>)}
      {tip.fixed && tip.items.length>30 && <div className="row between">
        <button disabled={!offset} onClick={e=>{page(offset-30);e.currentTarget.closest(".visitTip")?.scrollTo(0,0)}}>上一页</button>
        <small>{offset/30+1} / {Math.ceil(tip.items.length/30)}</small>
        <button disabled={offset+30>=tip.items.length} onClick={e=>{page(offset+30);e.currentTarget.closest(".visitTip")?.scrollTo(0,0)}}>下一页</button>
      </div>}
      {!tip.fixed && tip.items.length>1 && <small>点击选择 {tip.items.length} 次经过中的一次</small>}
    </div>}
    {!__VISITOR__ && "annotate" in app && labelTarget && !picked && <div className="labelPrompt">
      <button onClick={()=>app.annotate(labelTarget)}>标注这段移动 · {labelTarget.name}</button>
      <button className="icon" aria-label="关闭标注入口" onClick={()=>setTarget(undefined)}><X/></button>
    </div>}
    {jump && (!__VISITOR__ && "annotate" in app
      ? <TeleportInfo {...jump} filter={app.travel.query} annotate={app.annotate}/>
      : <JumpDetails {...jump}/>)}
    {p.children}
    <div className="mapBar" hidden={empty && !(app.map.markers || app.map.railway)}>
      <span className="scale" ref={scale} />
      <span className="mono pointerReadout" ref={coords} data-zoom={Math.round((c?.view.zoom ?? 1)*100) + "%"} />
      <span className="near" ref={nearby} />
      <span className="baseName">{base}</span>
      {p.legend}
    </div>
  </div>;
}
