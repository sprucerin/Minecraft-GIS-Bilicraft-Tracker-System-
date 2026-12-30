import {StrokePad,ColorField} from "./StrokePad";
import { useEffect, useMemo, useRef, useState } from "react";
import { Play, Pause, SkipBack, SkipForward, ChevronLeft, ChevronRight, Download, Video, Route, SlidersHorizontal } from "lucide-react";
import { initialRange, instant, atInstant, rangeTime, fmt, download,clock } from "../utils/api";
import { TrainFront } from "lucide-react";
import { rideLabel,rideReplay } from "../utils/rideReplay";
import { formatDurationChinese } from "../utils/playerUtils";
import { Sidebar, WorldTimeGroup, LayerList, Toggle, type ReplayLink, type ViewProps } from "./common";
import { MapView } from "./MapView";
import { defaultLayers } from "../map/vectors";
import { groupLayers } from "../map/playback";
import { TravelFilter } from "./TravelFilter";
import { jumpColors, jumpTitles, type JumpKind } from "../travel";
import { useReplayRanking } from "./useReplayRanking";
import { ReplayPlayers } from "./ReplayPlayers";
import {useReplay} from "./useReplay";
import {Timeline} from "./Timeline";
import {lastWhere,atTime,events,togglePlayer,trailOptions,type ReplayPlayer,type Trail} from "../utils/replay";
import "./replay.css";
import { speedAt, gpx, playbackAxis, metrics } from "../utils/track";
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
  const [trimSolo,setTrimSolo]=useState(true),[trimGroup,setTrimGroup]=useState(false);
  const [skipIdle,setSkipIdle]=useState(false);
  const [profiles,setProfiles]=useState({speed:false,altitude:false});
  const [showTeleports,toggleTeleports]=useState(false), [smooth,toggleSmooth]=useState(true);
  const [follow,watch]=useState(""), [trail,display]=useState<Trail>("all"), [fade,dim]=useState(true);
  const [time,jump]=useState(0), [playing,play]=useState(false);
  const [timing,edit]=useState<TimingInput>({field:"rate",value:"60"});
  const [inspecting,inspect]=useState(false);
  const [video,exportVideo]=useState<ReplayJob>();
  const readScene=useRef<(()=>SceneView)|null>(null);
  const ranked=useReplayRanking(app,active);
  const names=useMemo(()=>roster.map(p=>p.name),[roster]);
  const multi=roster.length>1;
  const trim=multi?trimGroup:trimSolo;
  const single=roster.length===1 ? roster[0].name : undefined;
  function changeRoster(next:ReplayPlayer[]){
    play(false);
    setRoster(next);
    if(next.length===1)watch(next[0].name);
    else if(follow==="*" ? next.length<2 : !next.some(p=>p.name===follow))watch("");
  }
  const [focus,locate]=useState<ReplayLink["position"]>();
  const pendingLink=useRef<ReplayLink|null>(null);
  useEffect(()=>{
    pendingLink.current=redirect?.position?redirect:null;
    if(redirect){
      play(false);
      setRoster(togglePlayer([],redirect.name));watch(redirect.name);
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
  const {records:sourceRecords,shown,loading,error,reset,ready}=useReplay(app,active && !playing && !video && !inspecting,names,range);
  const [useRides,showRides]=useState(true);
  const rawRecords=useMemo(()=>sourceRecords.map(r=>r.trajectory[0]?.railOnly?
    {...r,trajectory:r.trajectory.slice(1)}:r),[sourceRecords]);
  const rides=useMemo(()=>sourceRecords.map(rideReplay),[sourceRecords]);
  const records=useMemo(()=>useRides?rides.map(r=>r.record):rawRecords,[rides,rawRecords,useRides]);
  const journeys=useMemo(()=>rides.flatMap(r=>r.trips).sort((a,b)=>b.start.time-a.start.time),[rides]);
  const speed=app.travel.rule;
  // Fix the denominator to the expanded route for all worlds, even when
  // comparing against the unmodified Dynmap path.
  const shares=useMemo(()=>rides.map(({record})=>{
    const {dist,railDistance,railShare}=metrics(record.trajectory,speed);
    return {name:record.name,dist,railDistance,railShare};
  }),[rides,speed]);
  // Pause for an explicit rule change, not a late gate catalogue.
  const profile="active" in app.travel?app.travel.active:undefined;
  useEffect(()=>{play(false)},[speed.speed,speed.radius,speed.displacement,speed.back,speed.zones,profile?.id,profile?.mode]);
  const [first,last]=useMemo(()=>{
    const valid=records.filter(r=>r.trajectory.length);
    return valid.length?[Math.min(...valid.map(r=>r.trajectory[0].timestamp)),Math.max(...valid.map(r=>r.trajectory.at(-1)!.endTime))]:[0,0];
  },[records]);
  const axis=useMemo(()=>playbackAxis(first,last,records.flatMap(r=>r.sessions),trim,skipIdle?records:undefined),[records,first,last,trim,skipIdle]);
  const start=axis.time(0),end=axis.time(axis.length);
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
      if(target){dimension(target.world);jump(axis.snap(target.timestamp))}
    }else jump(t=>axis.snap(t));
    if(end<=start)play(false);
  },[ready,reset,axis,start,end]);
  useEffect(()=>{
    const link=pendingLink.current;
    if(!active || !link?.position || !reset || range!==link.range || single!==link.name || !ready)return;
    pendingLink.current=null;
    const point=link.position;
    if (!rawRecords[0]?.trajectory.some(p=>p.id===point.id)){
      app.notify("该记录已不在当前历史中");
      return;
    }
    dimension(point.world);
    jump(axis.snap(point.timestamp));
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
    play(false);jump(axis.snap(t));
    if(w)dimension(w);
  };
  const setPeriod=(a:number,b:number)=>change(atInstant(atInstant({...range,kind:"custom"},"start",a),"end",b));
  const mark=(at:"start"|"end")=>{
    const a=at==="start"?time:rangeTime(range,"start"), b=at==="end"?time:rangeTime(range,"end");
    setPeriod(a>b&&at==="end"?start:a,a>b&&at==="start"?end:b);
  };
  const save=()=>download(new Blob([gpx(sceneTracks(rawRecords,world,style),speed)],{type:"application/gpx+xml"}),(single??"Minecraft-GIS")+"_"+world+".gpx");
  const i=current?.i??0;
  const interruption=current?.teleport?"传送":axis.interrupted(time)||axis.online(time)?"记录中断":"离线";
  const v=soloRows?speedAt(soloRows,current,speed):0;
  const times=useMemo(()=>{
    const sorted=records.flatMap(r=>r.trajectory.map(p=>axis.snap(p.timestamp))).sort((a,b)=>a-b);
    return [...new Set(sorted)];
  },[records,axis]);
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
    <Sidebar collapsible title="轨迹回放" icon={<Route/>} footer={<div className="replayExports">
      {!__VISITOR__ && <button disabled={app.travel.loading || !tracks.some(t=>t.rows.length)} onClick={save}><Download/>导出 GPX</button>}
      <button disabled={app.travel.loading || !timingResult} onClick={openVideo}><Video/>导出视频</button>
    </div>}>
      <WorldTimeGroup world={world} range={range} change={change} zone={app.timeZone} shown={shown}
        players={names.length?players.filter(p=>names.includes(p.name)):players} onWorld={w=>{
        watch("");dimension(w);
        if(soloRows && !playing && current?.world!==w) {
          const point=lastWhere(soloRows,p=>p.world===w);
          if(point)move(point.timestamp);
        }
      }}/>
      <ReplayPlayers recolor={(name,tint)=>setRoster(r=>r.map(p=>p.name===name?{name,tint}:p))} players={ranked} roster={roster} toggle={name=>changeRoster(togglePlayer(roster,name))}/>
      <LayerList layers={layers} set={setLayers} railway={app.map.railway} replay/>
      {shares.length>0 && <details className="group rideHistory">
        <summary><TrainFront/>铁路行程 · {journeys.length}</summary>
        <div className="rideShares">
          <b>铁路替代率</b>
          {shares.map(({name,dist,railDistance,railShare})=><div key={name}>
            <div className="row between"><span>{name}</span><b>{railShare===null?"—":railShare.toFixed(1)+"%"}</b></div>
            <small>乘车 {fmt(railDistance)} 米 / 总移动 {fmt(dist)} 米</small>
          </div>)}
          <small>按所选时段全部世界的回放路径计算，排除传送与中断。仅统计有乘车记录的路段。</small>
        </div>
        {journeys.length>0 && <>
        <Toggle label="按铁路行程回放" on={useRides} change={on=>{play(false);showRides(on)}}/>
        <small>双箭头表示乘车方向。起止点为首次和末次确认在车的位置，使用车头坐标估算。点击时间定位。</small>
        <div className="rideList">{journeys.map(({name,start,last,world,matched})=>
          <div className="rideEntry" key={name+"-"+start.time}>
            <b>{name} · {world}</b>
            <span>{rideLabel(last)}</span>
            <small>{instant(start.time).slice(0,10)} · {last.end==="left"?(last.station?"站点附近离车":"途中离车"):
              last.end==="gone"?"列车消失":last.end==="lost"?"记录中断":"末次在车"}{!matched?" · 部分为车头位置":""}</small>
            {[start,last].map((p,i)=><button key={i} title={instant(p.time)} onClick={()=>{watch("");move(p.time,world)}}>
              <span>{i?"止":"起"} {clock(p.time)}</span><span>{p.station??(fmt(p.x)+" / "+fmt(p.z))}</span>
            </button>)}
          </div>)}</div>
        </>}
      </details>}
      <details className="group trackSettings"><summary><SlidersHorizontal/>轨迹显示</summary>
        {multi ? <small>按玩家颜色显示，共用同一条时间轴。</small> : <>
          <div className="choices trackModes">
            {(Object.keys(modes) as ColorMode[]).map(k=><button key={k} aria-pressed={mode===k} onClick={()=>color(k)}>{modes[k]}</button>)}
          </div>
          {mode==="solid" ? <div className="row between">轨迹颜色<ColorField label="轨迹" value={solid} change={setSolid}/></div> : solo && <TrackLegend scale={solo.scale}/>}
        </>}
        <StrokePad label="轨迹" width={trackWidth} alpha={trackAlpha} change={(trackWidth,trackAlpha)=>setLayers(l=>({...l,trackWidth,trackAlpha}))}/>
        {!__VISITOR__ && "settings" in app && <TravelFilter filter={app.travel}/>}
        <label>镜头跟随<select value={follow} onChange={e=>watch(e.target.value)}>
          <option value="">自由浏览</option>
          {multi && <option value="*">当前世界的已选玩家</option>}
          {names.map(n=><option key={n}>{n}</option>)}
        </select></label>
        <label>轨迹显示范围<select value={trail} onChange={e=>display(e.target.value as Trail)}>
          {Object.entries(trailOptions).map(([v,n])=><option key={v} value={v}>{n}</option>)}
        </select></label>
        {!!Number(trail)&&<Toggle label="尾迹渐隐" on={fade} change={dim}/>}
        <Toggle label="显示传送连线" on={showTeleports} change={toggleTeleports} />
        {showTeleports && <div className="jumpLegend" aria-label="传送连线图例">
          {(Object.keys(jumpColors) as JumpKind[]).map(kind=><span key={kind}>
            <i style={{borderColor:jumpColors[kind]}}/>{jumpTitles[kind]}
          </span>)}
          <small>点击虚线查看传送详情</small>
        </div>}
        <Toggle label="平滑连线" on={smooth} change={toggleSmooth} />
        <Toggle label="跳过离线时间" on={trim} change={on=>{play(false);(multi?setTrimGroup:setTrimSolo)(on)}}
          help={multi?"只跳过所选玩家全部离线或都无记录的时段。":undefined}/>
        <Toggle label="跳过挂机时间" on={skipIdle} change={on=>{play(false);setSkipIdle(on)}}
          help={multi?"仅跳过所选玩家中所有在线者都在挂机的时段。":undefined}/>
        {tracks.length>0 && <small>回放时间轴 · {formatDurationChinese(Math.floor(axis.length/1000))}</small>}
        {tracks.map(({name,rows,figures,scale})=>rows.length>0 && <div className="summary" key={name}>
          {multi && <><b style={{color:scale.tint}}>{name}</b><br/></>}
          移动里程 {fmt(figures.dist)} 米 · {fmt(rows.length)} 个{journeys.length && useRides?"回放":"轨迹"}点 · {world}<br />海拔 {figures.min} ~ {figures.max} 米<br />
          有效轨迹时长 {formatDurationChinese(Math.floor(figures.ms / 1000))}<br />均速 {fmt(figures.kmh)} km/h · {fmt(figures.kmh / 3.6)} 米/秒</div>)}
      </details>
    </Sidebar>
  ,[app.travel,ranked,players,roster,world,range,shown,app.timeZone,layers,tracks,mode,solid,trim,skipIdle,showTeleports,smooth,speed,trail,follow,fade,axis,playing,current?.world,rate,seconds,journeys,useRides,rawRecords,shares]);
  return <div className="workbench">{sidebar}
    <div className="playArea">
      <MapView readScene={readScene} focus={focus} enableRail={()=>setLayers(l=>({...l,rail:true}))} switchWorld={w=>{watch("");dimension(w)}} world={world} active={active} empty={!players.length} layers={layers} app={app}
        inspectJump={inspect} playback={playback} cursors={cursors} follow={followIndex} onPan={follow?()=>watch(""):undefined} time={time} seek={v=>move(v.time)} pause={()=>play(false)}
        message={error || (loading?"正在读取轨迹…":"")}>
        {!canPlay && !loading && <div className="empty"><div className="emptyIcon"><Route /></div><h1>{!players.length?"还没有玩家轨迹":!roster.length?"选择回放玩家":"当前条件下没有轨迹"}</h1>
          <p>{!players.length?(__VISITOR__?"有新的玩家轨迹时，回放列表会自动更新。":"导入数据后即可查看玩家的移动路径。"):!roster.length?"在侧栏选择一名或多名玩家。":"可以调整时间范围。"}</p></div>}
        {canPlay && !tracks.some(t=>t.rows.length) && <span className="emptyNote">当前世界没有轨迹，请切换世界</span>}
      </MapView>
      <div className="playerStrip">
        <div className="row between"><b>{canPlay?instant(time):"等待数据"}</b>
          {multi?<div className="liveRoster">{records.map((r,k)=>{
            const f=atTime(r.trajectory,time,speed,smooth);
            return <small key={r.name} style={{color:roster[k].tint}}>{r.name} · {!f || f.gap?(axis.interrupted(time,r.name)?"记录中断":"无定位"):f.world+" · "+(f.ride?rideLabel(f.ride)+" · ":"")+(f.idle?"挂机":fmt(speedAt(r.trajectory,f,speed))+" 米/秒")+" · 海拔 "+fmt(f.y)+" 米"}</small>;
          })}</div>:<span>{current && (current.gap?interruption:current.world+(current.ride?" · "+rideLabel(current.ride):"")+" · X "+current.x+"　Z "+current.z+" · 海拔 "+current.y+" 米 · "+fmt(v)+" 米/秒"+(current.idle?" · 挂机 "+Math.floor((time-current.p.timestamp)/1000)+" 秒":""))}</span>}
          {!multi&&<small>全部世界 {current?i+1:0} / {soloRows?.length??0}</small>}
        </div>
        {canPlay && !axis.empty && <Timeline key={reset+trim+skipIdle} roster={roster} lanes={lanes} axis={axis} time={time} move={move} range={setPeriod}
          records={records} rule={speed} profiles={profiles} setProfiles={setProfiles}/>}
        {axis.empty && <small>此时段全部为挂机时间。关闭「跳过挂机时间」即可回放。</small>}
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
