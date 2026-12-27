import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {usePageVisible} from "../usePageVisible";
import {BrainCircuit,ChartNoAxesCombined,ChevronLeft,ChevronRight,ClipboardCheck,EyeOff,History,Pause,Play,Shuffle,SkipForward,Undo2,X} from "lucide-react";
import {modes,tags,type Example,type LabStatus,type Sample,type Tag,type Target} from "../learning";
import {api,post,instant,fmt,errorText} from "../utils/api";
import {defaultLayers} from "../map/vectors";
import {sampleSpeed} from "../map/sampleOverlay";
import {MapView} from "./MapView";
import {Toggle,type State} from "./common";
import {RangeInput} from "./RangeInput";
import {ScoreCard} from "./TeleportInfo";
import {scanQuery} from "./learningQuery";
import {TrainingPanel} from "./TrainingPanel";
import "./learning.css";

type HistoryItem={key:string;tag:Tag;test:boolean;challenge?:boolean;reviewOnly?:boolean;time:number;updated:number};
type Selection=Target|string;
type Undo={token:string;target:Selection;queued?:Sample};
const choices=["move","jump","unsure"] as const;
function query(target:Selection){
  if(typeof target==="string")return "key="+encodeURIComponent(target);
  return new URLSearchParams({name:target.name,id:String(target.id),time:String(target.time)}).toString();
}

function Clip({app,data}:{app:State;data:Example}){
  const [layers,set]=useState({...defaultLayers,markers:true,rail:true,light:45});
  const {rows,index,sample}=data;
  const zones=useMemo(()=>app.settings.teleportZones.filter(z=>z.world===sample.world),[app.settings.teleportZones,sample.world]);
  const from=Math.max(rows[0].timestamp,rows[index-1].endTime-30000);
  const to=Math.min(rows.at(-1)!.endTime,sample.time+30000);
  const [position,seek]=useState(index-1);
  const last=rows.length-1;
  const point=Math.min(position,last);
  const current=rows[point];
  const [running,play]=useState(false);
  const [rate,speed]=useState(5);
  const [wide,overview]=useState(false);
  function move(i:number){
    play(false);
    seek(i);
  }
  useLayoutEffect(()=>{move(index-1)},[rows,index]);
  useEffect(()=>{
    if(!running)return;
    // Step through stored rows, including ties and the last observation before looping.
    const until=rows[point+1]?.timestamp??to;
    const duration=(until-Math.max(current.timestamp,from))/rate;
    const timer=setTimeout(()=>seek(point===last?0:point+1),Math.max(point===last?300:60,duration));
    return ()=>clearTimeout(timer);
  },[running,rows,point,last,current,from,to,rate]);
  return <div className="labClip">
    <MapView app={app} active empty={false} layers={layers} sample={{data,point,overview:wide}}
      world={sample.world} zones={zones}
      enableRail={()=>set(l=>({...l,rail:true}))}/>
    <div className="clipControls">
      <div className="row between"><b>{sample.name} · {instant(current.timestamp)}</b>
        <div className="row"><button onClick={()=>overview(v=>!v)} aria-pressed={wide}>整段视野</button>{(["markers","rail","grid"] as const).map((id,i)=><button key={id} aria-pressed={layers[id]}
          onClick={()=>set(x=>({...x,[id]:!x[id]}))}>{["星门地标","铁路","网格"][i]}</button>)}</div>
      </div>
      <div className="row">
        <button className="icon" title="上一点" disabled={point===0} onClick={()=>move(point-1)}><ChevronLeft/></button>
        <button className="primary icon" aria-label={running?"暂停":"循环回放"} onClick={()=>play(v=>!v)}>{running?<Pause/>:<Play/>}</button>
        <button className="icon" title="下一点" disabled={point===last} onClick={()=>move(point+1)}><ChevronRight/></button>
        <div className="clipAxis">
          <div style={{left:(index-1)*100/last+"%",width:100/last+"%"}}/>
          <RangeInput min={0} max={last} step={1} value={point} aria-label="标注回放轨迹点"
            aria-valuetext={`第 ${point+1} 个轨迹点，共 ${rows.length} 个`} onChange={e=>move(e.target.valueAsNumber)}/>
        </div>
        <select aria-label="标注回放倍速" value={rate} onChange={e=>speed(Number(e.target.value))}>{[1,2,5,10,20].map(n=><option key={n} value={n}>{n}×</option>)}</select>
      </div>
      <div className="row between">
        <output>轨迹点 {point+1} / {rows.length}　X {current.x}　Y {current.y}　Z {current.z}　速度 {sampleSpeed(data.speeds[point])}
          {current.endTime>current.timestamp && <>　停留 {fmt((current.endTime-current.timestamp)/1000)} 秒</>}
        </output>
        <small>金色为待判断段，白圈为当前点。速度按上一点到该点计算。</small>
      </div>
    </div>
  </div>;
}

function Evidence({data,blind,app}:{data:Example;blind:boolean;app:State}){
  const {sample:s,features:f,rows,index,detail:d}=data;
  const value=(n:number,u:string)=>n<0?"—":fmt(n)+" "+u;
  const entries=[
    ["三维位移",value(s.meters,"米")],["移动用时",value(s.ms/1000,"秒")],
    ["平均速度",s.ms>0?value(s.meters*1000/s.ms,"米/秒"):"—"],["海拔变化",value(f.vertical,"米")],
    ["前段速度",value(f.before,"米/秒")],["后段速度",value(f.after,"米/秒")],
    ["转向角",value(f.angle,"°")],["轨道匹配",f.alignment<0?"—":value(f.alignment*100,"%")],
    ["起点距星门",value(f.gateA,"米")],["终点距星门",value(f.gateB,"米")],
    ["起点区域",d.zoneFrom??"—"],["终点区域",d.zoneTo??"—"],["距历史起点",value(f.backD,"米")]
  ];
  return <div className="labEvidence">
    <div className="row between"><h3>{s.name}</h3><span>{s.world}</span></div>
    <small>{instant(s.time)}</small>
    {s.tag && <p>当前标注 · {tags[s.tag]}</p>}
    <div className="labEndpoints">{[rows[index-1],rows[index]].map((p,i)=><div key={i}><b>{i?"终点":"起点"}</b> {p.x}　{p.y}　{p.z}</div>)}</div>
    <dl>{entries.map(([key,v])=><div key={key}><dt>{key}</dt><dd>{v}</dd></div>)}</dl>
    {blind?<small className="row"><EyeOff/>盲标中，已隐藏预测与得分</small>:
      <ScoreCard detail={d} rule={app.travel.rule} color="#ffbc56"/>}
  </div>;
}

export function LearningPage({app,target}:{app:State;target?:Target}){
  const [tab,open]=useState<"labels"|"training"|"reports">("labels");
  const [state,update]=useState<LabStatus>();
  const [batch,list]=useState<Sample[]>([]);
  const [selected,select]=useState<Selection|undefined>(target);
  const [loadedSample,show]=useState<{target:Selection;filter:string;data:Example}>();
  const data=loadedSample && loadedSample.target===selected && loadedSample.filter===app.travel.query ? loadedSample.data : undefined;
  const [error,fail]=useState("");
  const [blind,hide]=useState(true);
  const [busy,working]=useState(false),[saving,save]=useState(false);
  const [history,past]=useState(false),[offset,page]=useState(0);
  const [log,display]=useState<{items:HistoryItem[];total:number}>();
  const [undo,stack]=useState<Undo[]>([]);
  const [note,say]=useState("");
  const [loaded,done]=useState(false);
  const ctrl=useRef<AbortController|null>(null);
  const version=useRef(0);
  const {query:filter,loading}=app.travel;
  const refresh=useCallback(async()=>{
    const n=++version.current;
    try{
      const info=await api<LabStatus>("learning");
      if(n===version.current)update(info);
    }catch(e){fail(errorText(e))}
  },[]);
  const visible=usePageVisible();
  useEffect(()=>{if(visible)void refresh()},[refresh,app.status.analysisModel,visible]);
  useEffect(()=>()=>{ctrl.current?.abort();version.current++},[]);
  useEffect(()=>{
    if(!visible || !state?.job?.running)return;
    const id=setInterval(refresh,1000);return ()=>clearInterval(id);
  },[refresh,state?.job?.running,visible]);
  useEffect(()=>{
    if(!history)return;
    const controller=new AbortController();
    api<{items:HistoryItem[];total:number}>("learning/history?offset="+offset,{signal:controller.signal})
      .then(display).catch(e=>{if(!controller.signal.aborted)fail(errorText(e))});
    return ()=>controller.abort();
  },[history,offset,state]);
  useEffect(()=>{
    if(!selected || tab!=="labels"){show(undefined);return}
    if(loading)return;
    const controller=new AbortController();
    const {signal}=controller;
    fail("");
    api<Example>("learning/example?"+filter+"&"+query(selected),{signal}).then(v=>{
      if(!signal.aborted)show({target:selected,filter,data:v});
    }).catch(e=>{if(!signal.aborted){show(undefined);fail(errorText(e))}});
    return ()=>controller.abort();
  },[selected,filter,loading,tab]);
  const index=batch.findIndex(s=>s.id===(typeof selected==="object"?selected.id:undefined));
  const forced=index>=0 && !!batch[index].blind;
  function queue(samples:Sample[]){
    list(samples);select(samples[0]);past(false);done(true);open("labels");say("");fail("");
  }
  function more(){
    open("labels");past(false);fail("");
    if(batch.length)select(batch[0]);
    else if(!busy && !loading)void draw();
  }
  async function draw(){
    ctrl.current?.abort();
    const controller=ctrl.current=new AbortController();
    working(true);fail("");say("");past(false);
    try{
      const skip=batch.map(s=>s.key).join(",");
      const params=await scanQuery(app,state?.runs[0],controller.signal);
      let next=await api<Sample[]>("learning/batch?"+params+"&skip="+skip,{signal:controller.signal});
      if(!next.length && skip)next=await api<Sample[]>("learning/batch?"+params,{signal:controller.signal});
      if(controller.signal.aborted)return;
      list(next);select(next[0]);done(true);
    }catch(e){if(!controller.signal.aborted)fail(errorText(e))}
    finally{if(!controller.signal.aborted)working(false)}
  }
  function skip(){
    if(index>=0 && batch.length>1){
      const later=batch.filter((_,i)=>i!==index);
      list([...later,batch[index]]);select(later[index]??later[0]);
    }else if(batch.length && index<0)select(batch[0]);
    else void draw();
  }
  async function label(tag:Tag|null){
    if(!data || loading || saving || busy || selected===undefined)return;
    const s=data.sample;
    save(true);
    try{
      const result=await post<{undo:string;test:boolean;reviewOnly:boolean}>("learning/label",{...s,tag,blind:forced});
      stack(old=>[...old.slice(-99),{token:result.undo,target:s,queued:batch[index]}]);
      say(tag?"已标注 · "+tags[tag]+(result.test?" · 独立测试":result.reviewOnly?" · 保留会话，仅复查":""):"已移除标注");
      const next=batch.filter(x=>x.key!==s.key);
      list(next);
      select(index>=0?(next[index]??next[0]):{...s});
      await refresh();
    }catch(e){fail(errorText(e))}finally{save(false)}
  }
  async function removeMissing(){
    if(typeof selected!=="string" || saving)return;
    save(true);
    try{
      const {undo}=await post<{undo:string}>("learning/label",{key:selected,tag:null});
      stack(old=>[...old.slice(-99),{token:undo,target:selected}]);
      select(undefined);fail("");say("已移除标注");await refresh();
    }catch(e){fail(errorText(e))}finally{save(false)}
  }
  async function revert(){
    const last=undo.at(-1);
    if(!last || saving)return;
    save(true);
    try{
      await post("learning/label",{undo:last.token});
      stack(old=>old.slice(0,-1));
      if(last.queued){
        const restored=last.queued;
        past(false);list(old=>[restored,...old.filter(s=>s.key!==restored.key)].slice(0,50));
      }
      select(last.target);say("已撤销上次标注");await refresh();
    }catch(e){fail(errorText(e))}finally{save(false)}
  }
  useEffect(()=>{
    if(tab!=="labels")return;
    const keys=(event:KeyboardEvent)=>{
      if(event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
        (event.target as Element)?.closest("input,textarea,select,[contenteditable=true]"))return;
      if(["1","2","3"].includes(event.key) && data)void label(choices[Number(event.key)-1]);
    };
    document.addEventListener("keydown",keys);
    return ()=>document.removeEventListener("keydown",keys);
  });
  const counts=state?.counts;
  const active=state?.active;
  return <div className="learning">
    <header className="labHead">
      <div className="labTabs">{(["labels","training","reports"] as const).map((key,i)=>{
        const Icon=[ClipboardCheck,BrainCircuit,ChartNoAxesCombined][i];
        return <button key={key} onClick={()=>{open(key);fail("")}} aria-pressed={key===tab}><Icon/>{["样本标注","模型训练","模型评估"][i]}</button>;
      })}</div>
      <div className="labTotals">{counts && choices.map(t=><span key={t}>{tags[t]} <b>{counts[t]}</b></span>)}
        <span>使用中 <b>{modes[active?.mode??"manual"]}</b></span></div>
    </header>
    {error && <div role="alert" className="labWarning">{error}{typeof selected==="string" && !data && tab==="labels" && error.includes("无连续轨迹") &&
      <button disabled={saving} onClick={removeMissing}>移除失效标注</button>}<button onClick={()=>fail("")}><X/></button></div>}
    {tab==="labels"?<div className="labBoard">
      <div className="labList" aria-label="标注样本">
        <div className="row between"><h3>{history?"标注记录":"待标注 · "+batch.length}</h3>
          <button disabled={busy || saving} onClick={()=>{past(v=>!v);page(0)}}><History/>{history?"队列":"记录"}</button></div>
        <button disabled={busy || saving || loading} onClick={draw}><Shuffle/>{busy?"正在筛选…":loaded?"换一批":"抽取 50 条"}</button>
        {history?<><div className="labScroll">{log?.items.map(m=><button key={m.key} disabled={busy || saving} aria-pressed={m.key===data?.sample.key}
          onClick={()=>{select(m.key);say("")}}><b>{tags[m.tag]}{m.challenge?" · 分层盲测":m.test?" · 自然盲测":m.reviewOnly?" · 仅复查":""}</b><small>{instant(m.time)}</small></button>)}</div>
          <div className="row between"><button disabled={!offset} onClick={()=>page(offset-50)}><ChevronLeft/></button>
            共 {log?.total??0} 条<button disabled={offset+50>=(log?.total??0)} onClick={()=>page(offset+50)}><ChevronRight/></button></div></>:
          <div className="labScroll">{batch.map((s,i)=><button key={s.key} disabled={busy || saving} aria-pressed={i===index} onClick={()=>{select(s);say("")}}>
          <b>{i+1}　{s.name}</b><small>{instant(s.time)}</small><span>{fmt(s.meters)} 米 · {s.blind?"独立盲测":blind?s.world:s.reason}</span></button>)}</div>}
        <Toggle label="盲标模式" on={blind} change={hide}/>
      </div>
      <div className="labCenter" aria-busy={!!loadedSample && !data}>
        {loadedSample?<Clip app={app} data={loadedSample.data}/>:<div className="labEmpty"><ClipboardCheck/>
          <h2>{busy?"正在筛选连续移动":selected && !error?"正在读取轨迹…":loaded?"本批已标注完毕":"从一段移动开始"}</h2>
          <p>{loaded?"可再次抽取未标注的事件，或从标注记录中复查。":"抽取临近判定阈值、模型意见不同和随机的轨迹。也可在回放中点击实线或虚线进入这里。"}</p>
          {loaded && !busy && <button className="primary" onClick={()=>open("training")}>前往模型训练</button>}
          <button className={loaded?"":"primary"} disabled={busy || loading || !app.players.length} onClick={draw}>{app.players.length?loaded?"再标一批":"开始抽样":"暂无玩家轨迹"}</button>
        </div>}
        {!!loadedSample && !data && <div className="labCover">正在读取下一段轨迹…</div>}
        <div className="labActions">
          <div className="labButtons">{choices.map((key,i)=><button key={key} disabled={!data || loading || saving || busy}
            className={key} onClick={()=>label(key)}><kbd>{i+1}</kbd>{tags[key]}</button>)}</div>
          <div className="row between"><small aria-live="polite">{note || (forced?"本条仅用于独立测试":"按 1、2、3 快速标注")}</small>
            <div className="row">{data?.sample.tag && <button onClick={()=>label(null)} disabled={saving}>移除标注</button>}
            <button disabled={busy || saving || !undo.length} onClick={revert}><Undo2/>撤销</button>
            <button disabled={busy || saving || !data} onClick={skip}><SkipForward/>跳过</button></div></div>
        </div>
      </div>
      {data?<Evidence data={data} blind={blind || forced} app={app}/>:<div className="labEvidence">
        <h3>样本进度</h3><p>可用训练与验证样本 <b>{(state?.development.move??0)+(state?.development.jump??0)}</b></p>
        <small>标注仅保存到服务器的学习库。「无法确定」不会用于训练。独立盲测按会话留出，这些会话里自行挑选的片段仅用于复查。</small>
        <p>独立盲测 <b>{state?.holdout??0}</b></p><button onClick={()=>open("training")}><BrainCircuit/>查看训练条件</button>
      </div>}
    </div>:state && <TrainingPanel app={app} state={state} report={tab==="reports"} refresh={refresh} fail={fail}
      queue={queue} more={more} evaluate={()=>open("reports")} inspect={key=>{select(key);past(true);open("labels")}}/>}
  </div>;
}
