import {StrokePad,ColorField} from "./StrokePad";
import { useEffect, useMemo, useRef, useState } from "react";
import { Play, Pause, SkipBack, SkipForward, ChevronLeft, ChevronRight, Download, Video, Route, SlidersHorizontal } from "lucide-react";
import { initialRange, instant, atInstant, rangeTime, fmt, download } from "../utils/api";
import { formatDurationChinese } from "../utils/playerUtils";
import { Sidebar, WorldTimeGroup, LayerList, Toggle, type ReplayLink, type ViewProps } from "./common";
import { MapView } from "./MapView";
import { defaultLayers } from "../map/vectors";
import { groupLayers } from "../map/playback";
import { TravelFilter } from "./TravelFilter";
import { Sensitivity } from "./Sensitivity";
import { jumpColors, jumpTitles, type JumpKind } from "../travel";
import { useStatistics } from "./useStatistics";
import { ReplayPlayers } from "./ReplayPlayers";
import {useReplay} from "./useReplay";
import {Timeline} from "./Timeline";
import {lastWhere,atTime,events,togglePlayer,trailOptions,type ReplayPlayer,type Trail} from "../utils/replay";
import "./replay.css";
import { speedAt, gpx, playbackAxis } from "../utils/track";
import { sceneTracks, type SceneView, type ReplayJob } from "../map/replayScene";
import { replayTiming, showTiming, type TimingInput } from "../utils/replayTiming";
import { VideoExportModal } from "./VideoExportModal";
import { modes, type ColorMode, type ColorScale } from "../map/trackColors";

function TrackLegend({scale}:{scale:ColorScale}) {
  const {min,max,mode,background} = scale;
  const labels = mode==="time" ? ["早","晚"] : mode==="speed" ? ["慢","快"] : ["低","高"];
  const unit = mode==="speed" ? " 米/秒" : " 米";
  const same = min===max;
  return <div className="trackLegend" aria-label="轨迹配色" title={mode==="time" && min ? instant(min)+" — "+instant(max) : undefined}>
    <div style={{background:same && mode!=="time" ? scale.color(.5) : background}} />
    <small>{mode==="time" || !Number.isFinite(min) ? <><span>{labels[0]}</span><span>{labels[1]}</span></>
      : same ? <span>{fmt(min)}{unit}</span> : <>
        <span>{labels[0]} {fmt(min)}</span><span>{fmt((min+max)/2)}</span><span>{fmt(max)}{unit} {labels[1]}</span>
      </>}</small>
  </div>;
}

export function TrajectoryViewer({
  app,
  active,
  redirect
}: ViewProps & {
  redirect: ReplayLink | null;
}) {
  const {players}=app;
  const [solid,setSolid]=useState("#60e9ce");
  const [roster,setRoster]=useState<ReplayPlayer[]>([]);
  const [range,change]=useState(initialRange), [world,dimension]=useState("Paralon"), [layers,setLayers]=useState(defaultLayers);
  const [mode,color]=useState<ColorMode>("speed");
  const [trim,trimOffline]=useState(true), [showTeleports,toggleTeleports]=useState(false), [smooth,toggleSmooth]=useState(true);
  const [follow,watch]=useState(""), [trail,display]=useState<Trail>("all"), [fade,dim]=useState(true);
  const [time,jump]=useState(0), [playing,play]=useState(false);
  const [timing,edit]=useState<TimingInput>({field:"rate",value:"60"});
  const [inspecting,inspect]=useState(false);
  const [video,exportVideo]=useState<ReplayJob>();
  const readScene=useRef<(()=>SceneView)|null>(null);
  const {players:ranked,status:rankStatus}=useStatistics(app,active,{kind:"all",start:"",end:""});
  const names=useMemo(()=>roster.map(p=>p.name),[roster]);
  const multi=roster.length>1;
  const single=roster.length===1 ? roster[0].name : undefined;
  function changeRoster(next:ReplayPlayer[]){
    play(false);
    setRoster(next);
    if(follow==="*" ? next.length<2 : !next.some(p=>p.name===follow))watch("");
  }
  const [focus,locate]=useState<ReplayLink["position"]>();
  const pendingLink=useRef<ReplayLink|null>(null);
  useEffect(()=>{
    pendingLink.current=redirect?.position?redirect:null;
    if(redirect){
      play(false);
      setRoster(togglePlayer([],redirect.name));watch("");
      dimension(redirect.world==="HyperionVoid"?"HyperionVoid":"Paralon");
      change(redirect.range??initialRange());
    }
  },[redirect]);
  useEffect(()=>{
    if(!active)play(false);
    const valid=roster.filter(r=>players.some(p=>p.name===r.name));
    if(valid.length!==roster.length)changeRoster(valid);
  },[active,players,roster]);
  // Don't extend a timed run or replace its records underneath the encoder.
  const {records,loading,error,reset,ready}=useReplay(app,active && !playing && !video && !inspecting,names,range);
  const speed=app.travel.rule;
  const visitorFilter=__VISITOR__ && "viewRevision" in app ? app.travel : undefined;
  useEffect(()=>{play(false)},[app.travel.replayQuery,speed.zones]);
  const [start,end]=useMemo(()=>{
    const valid=records.filter(r=>r.trajectory.length);
    return valid.length?[Math.min(...valid.map(r=>r.trajectory[0].timestamp)),Math.max(...valid.map(r=>r.trajectory.at(-1)!.endTime))]:[0,0];
  },[records]);
  const axis=useMemo(()=>playbackAxis(start,end,records.flatMap(r=>r.sessions),!multi&&trim),[records,start,end,trim,multi]);
  const timingResult=replayTiming(end>start?axis.length:0,timing);
  const rate=timingResult?.rate??0;
  const seconds=timingResult?.seconds??0;
  const {trackWidth,trackAlpha}=layers;
  const style=useMemo(()=>({roster,speed,smooth,showTeleports,mode,trail,fade,solid,trackWidth,trackAlpha}),
    [roster,speed,smooth,showTeleports,mode,trail,fade,solid,trackWidth,trackAlpha]);
  const tracks=useMemo(()=>sceneTracks(records,world,style),[records,world,style]);
  const playback=useMemo(()=>tracks.length?(w:string)=>groupLayers(tracks,w):undefined,[tracks]);
  const lanes=useMemo(()=>records.map(r=>events(r,speed)),[records,speed]);
  const cursors=useMemo(()=>tracks.map(t=>atTime(t.rows,time,speed,smooth)),[time,tracks,speed,smooth]);
  const solo=single ? tracks[0] : undefined;
  const soloRows=single ? records[0]?.trajectory : undefined;
  const current=soloRows ? atTime(soloRows,time,speed,smooth) : null;
  const followIndex=follow==="*"? "all" : names.includes(follow)?names.indexOf(follow):undefined;
  const seen=useRef("");
  useEffect(()=>{
    if(!ready){play(false);return}
    if(seen.current!==reset){
      seen.current=reset;
      const all=records.flatMap(r=>r.trajectory.length?[r.trajectory.at(-1)!]:[]).sort((a,b)=>b.timestamp-a.timestamp);
      const target=records.map(r=>lastWhere(r.trajectory,p=>p.world===world)).filter(p=>!!p).sort((a,b)=>b.timestamp-a.timestamp)[0]??all[0];
      if(target){dimension(target.world);jump(target.timestamp)}
    }else jump(t=>axis.snap(t));
    if(end<=start)play(false);
  },[ready,reset,axis,start,end]);
  useEffect(()=>{
    const link=pendingLink.current;
    if(!active || !link?.position || !reset || range!==link.range || single!==link.name || !ready)return;
    pendingLink.current=null;
    const point=link.position;
    if (!records[0]?.trajectory.some(p=>p.id===point.id)){
      app.notify("该记录已不在当前历史中");
      return;
    }
    dimension(point.world);
    jump(point.timestamp);
    locate({...point});
    play(false);
  },[active,ready,reset,records,range,single,redirect]);
  useEffect(()=>{
    if(!follow || follow==="*")return;
    const target=atTime(records.find(r=>r.name===follow)?.trajectory??[],time,speed,smooth);
    if(target && !target.gap && target.world!==world)dimension(target.world);
  },[time,follow,records,speed,smooth]);
  const playTime=useRef(time);
  playTime.current=time;
  useEffect(()=>{
    if(!playing || !active || !rate || end<=start)return;
    const began=performance.now(), initial=axis.offset(playTime.current);
    let id=0;
    const tick=(now:number)=>{
      const offset=initial+Math.max(0,now-began)*rate;
      const next=axis.time(offset);
      playTime.current=next;jump(next);
      if(offset>=axis.length)play(false);else id=requestAnimationFrame(tick);
    };
    id=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(id);
  },[active,playing,rate,axis,start,end]);
  const move=(t:number,w?:string)=>{
    play(false);jump(t);
    if(w)dimension(w);
  };
  const setPeriod=(a:number,b:number)=>change(atInstant(atInstant({...range,kind:"custom"},"start",a),"end",b));
  const mark=(at:"start"|"end")=>{
    const a=at==="start"?time:rangeTime(range,"start"), b=at==="end"?time:rangeTime(range,"end");
    setPeriod(a>b&&at==="end"?start:a,a>b&&at==="start"?end:b);
  };
  const save=()=>download(new Blob([gpx(tracks,speed)],{type:"application/gpx+xml"}),(single??"Minecraft-GIS")+"_"+world+".gpx");
  const i=current?.i??0;
  const interruption=current?.teleport?"传送":!axis.online(time)?"离线":"记录中断";
  const v=soloRows?speedAt(soloRows,current,speed):0;
  const times=useMemo(()=>{
    const sorted=records.flatMap(r=>r.trajectory.map(p=>p.timestamp)).sort((a,b)=>a-b);
    return [...new Set(sorted)];
  },[records]);
  let low=0,high=times.length;
  while(low<high){const mid=(low+high)>>>1;if(times[mid]<time)low=mid+1;else high=mid}
  const before=times[low-1],after=times[low+(times[low]===time?1:0)];
  const canPlay=!!times.length;
  const openVideo=()=>{
    const scene=readScene.current?.();
    if(!scene || !timingResult)return;
    play(false);
    exportVideo({...scene,layers,records,style,follow:followIndex,axis,...timingResult});
  };
  const sidebar=useMemo(()=>
    <Sidebar title="轨迹回放" icon={<Route/>} footer={<div className="replayExports">
      {!__VISITOR__ && <button disabled={app.travel.loading || !tracks.some(t=>t.rows.length)} onClick={save}><Download/>导出 GPX</button>}
      <button disabled={app.travel.loading || !timingResult} onClick={openVideo}><Video/>导出视频</button>
    </div>}>
      <WorldTimeGroup world={world} range={range} change={change} zone={app.timeZone} onWorld={w=>{
        watch("");dimension(w);
        if(soloRows && !playing && current?.world!==w) {
          const point=lastWhere(soloRows,p=>p.world===w);
          if(point)move(point.timestamp);
        }
      }}/>
      <LayerList layers={layers} set={setLayers} replay/>
      <ReplayPlayers recolor={(name,tint)=>setRoster(r=>r.map(p=>p.name===name?{name,tint}:p))} players={rankStatus?players:ranked} roster={roster} toggle={name=>changeRoster(togglePlayer(roster,name))}/>
      <details className="group trackSettings" open><summary><SlidersHorizontal/>轨迹显示</summary>
        {multi ? <small>按玩家颜色显示，共用完整时间轴。</small> : <>
          <div className="choices trackModes">
            {(Object.keys(modes) as ColorMode[]).map(k=><button key={k} aria-pressed={mode===k} onClick={()=>color(k)}>{modes[k]}</button>)}
          </div>
          {mode==="solid" ? <div className="row between">轨迹颜色<ColorField label="轨迹" value={solid} change={setSolid}/></div> : solo && <TrackLegend scale={solo.scale}/>}
        </>}
        {!__VISITOR__ && "settings" in app && <TravelFilter filter={app.travel}/>}
        {visitorFilter && <div className="visitorSensitivity">
          <Sensitivity value={visitorFilter.sensitivity} apply={visitorFilter.level}
            help="向右调高灵敏度，更多轨迹段会判为传送，并从本次回放的里程中扣除。仅影响当前页面的回放和视频导出，不改变玩家统计或其他人的显示。"/>
          <div className="row between"><small>仅影响本页回放和导出视频</small>
            <button type="button" disabled={!visitorFilter.customized} onClick={()=>visitorFilter.level()}>恢复默认</button>
          </div>
        </div>}
        <StrokePad label="轨迹" width={trackWidth} alpha={trackAlpha} change={(trackWidth,trackAlpha)=>setLayers(l=>({...l,trackWidth,trackAlpha}))}/>
        <label>镜头跟随<select value={follow} onChange={e=>watch(e.target.value)}>
          <option value="">自由浏览</option>
          {multi && <option value="*">同世界全部玩家</option>}
          {names.map(n=><option key={n}>{n}</option>)}
        </select></label>
        <label>轨迹尾迹<select value={trail} onChange={e=>display(e.target.value as Trail)}>
          {Object.entries(trailOptions).map(([v,n])=><option key={v} value={v}>{n}</option>)}
        </select></label>
        {!!Number(trail)&&<Toggle label="尾迹逐渐消退" on={fade} change={dim}/>}
        <Toggle label="显示传送连线" on={showTeleports} change={toggleTeleports} />
        {showTeleports && <div className="jumpLegend" aria-label="传送连线图例">
          {(Object.keys(jumpColors) as JumpKind[]).map(kind=><span key={kind}>
            <i style={{borderColor:jumpColors[kind]}}/>{jumpTitles[kind]}
          </span>)}
          <small>点击虚线查看传送详情</small>
        </div>}
        <Toggle label="平滑连线" on={smooth} change={toggleSmooth} />
        {!multi && <Toggle label="跳过离线时间" on={trim} change={trimOffline} />}
        {tracks.map(({name,rows,figures,scale})=>rows.length>0 && <div className="summary" key={name}>
          {multi && <><b style={{color:scale.tint}}>{name}</b><br/></>}
          里程 {fmt(figures.dist)} 米 · {fmt(rows.length)} 点 · {world}<br />海拔 {figures.min} ~ {figures.max} 米<br />
          {!multi && <>{trim?"在线时间轴":"完整时间轴"} {formatDurationChinese(Math.floor(axis.length/1000))}<br /></>}
          有效时长 {formatDurationChinese(Math.floor(figures.ms / 1000))}<br />均速 {fmt(figures.kmh)} km/h · {fmt(figures.kmh / 3.6)} 米/秒</div>)}
      </details>
    </Sidebar>
  ,[app.travel,ranked,rankStatus,players,roster,world,range,app.timeZone,layers,tracks,mode,solid,trim,showTeleports,smooth,speed,trail,follow,fade,axis,playing,current?.world,rate,seconds]);
  return <div className="workbench">{sidebar}
    <div className="playArea">
      <MapView readScene={readScene} focus={focus} enableRail={()=>setLayers(l=>({...l,rail:true}))} switchWorld={w=>{watch("");dimension(w)}} world={world} active={active} empty={!players.length} layers={layers} app={app}
        inspectJump={inspect} playback={playback} cursors={cursors} follow={followIndex} time={time} seek={v=>move(v.time)} pause={()=>play(false)}
        message={error || (loading?"正在读取轨迹…":"")}>
        {!canPlay && !loading && <div className="empty"><div className="emptyIcon"><Route /></div><h1>{!players.length?"还没有玩家轨迹":!roster.length?"选择回放玩家":"当前条件下没有轨迹"}</h1>
          <p>{!players.length?(__VISITOR__?"有新的玩家轨迹时，回放列表会自动更新。":"导入数据后即可查看玩家的移动路径。"):!roster.length?"在侧栏选择一名或多名玩家。":"可以调整时间范围。"}</p></div>}
        {canPlay && !tracks.some(t=>t.rows.length) && <span className="emptyNote">当前世界没有轨迹，请切换维度</span>}
      </MapView>
      <div className="playerStrip">
        <div className="row between"><b>{canPlay?instant(time):"等待数据"}</b>
          {multi?<div className="liveRoster">{records.map((r,k)=>{
            const f=atTime(r.trajectory,time,speed,smooth);
            return <small key={r.name} style={{color:roster[k].tint}}>{r.name} · {!f || f.gap?"无定位":f.world+" · "+(f.idle?"挂机":fmt(speedAt(r.trajectory,f,speed))+" 米/秒")+" · 海拔 "+fmt(f.y)+" 米"}</small>;
          })}</div>:<span>{current && (current.gap?interruption:current.world+" · X "+current.x+"　Z "+current.z+" · 海拔 "+current.y+" 米 · "+fmt(v)+" 米/秒"+(current.idle?" · 挂机 "+Math.floor((time-current.p.timestamp)/1000)+" 秒":""))}</span>}
          {!multi&&<small>双维度 {current?i+1:0} / {soloRows?.length??0}</small>}
        </div>
        {canPlay && <Timeline key={reset} roster={roster} lanes={lanes} axis={axis} time={time} move={move} range={setPeriod}/>}
        <div className="row between controls"><div className="row">
          <button className="icon" disabled={time <= start} title="回到起点" onClick={() => move(start)}><SkipBack /></button>
          <button className="icon" disabled={before===undefined} title="上一点" onClick={() => move(before)}><ChevronLeft /></button>
          <button className="primary icon" title={playing ? "暂停" : "播放"} disabled={!timingResult} onClick={() => {
              if (time >= end) jump(start);
              play(!playing);
            }}>{playing ? <Pause /> : <Play />}</button>
          <button className="icon" disabled={after===undefined} title="下一点" onClick={() => move(after)}><ChevronRight /></button>
          <button className="icon" disabled={time >= end} title="前往终点" onClick={() => move(end)}><SkipForward /></button>
          </div>
          <div className="timingFields">
            {(["rate","seconds"] as const).map(field=>{
              const label=field==="rate"?"倍速":"时长";
              const value=field===timing.field?timing.value:timingResult?showTiming(timingResult[field]):"";
              return <label key={field}>{label}
                <input type="number" step="any" min="0" inputMode="decimal" aria-label={label}
                  disabled={end<=start} value={value} placeholder="—" aria-invalid={end>start && !timingResult}
                  onChange={e=>{play(false);edit({field,value:e.target.value})}}/>
                {field==="rate"?"×":"秒"}
              </label>;
            })}
            {end>start && !timingResult && <small role="alert">请输入大于 0 的数值</small>}
          </div>
          <div className="row"><button disabled={!canPlay} onClick={() => mark("start")}>设为开始</button><button disabled={!canPlay} onClick={() => mark("end")}>设为结束</button></div>
        </div>
      </div>
    </div>
    {video && <VideoExportModal job={video} close={()=>exportVideo(undefined)}/>}
  </div>;
}
