import {modes,type Active,type Profile} from "../learning";
import {useEffect,useId,useMemo,useState} from "react";
import {ChevronRight} from "lucide-react";
import {defaultAnalysisSpeed,defaultThreshold,maxThreshold,minThreshold,gateWorlds,jumpColors,type JumpKind,type TeleportZone,type AnalysisRule,type GateCatalog} from "../travel";
import {api} from "../utils/api";
import {Help} from "./Help";
import "./travelFilter.css";

type Numeric="speed"|"gate"|"displacement"|"back";
type Optional=Exclude<JumpKind,"speed">;
type Values=Record<Numeric,number> & {sensitivity:number;on:Record<Optional,boolean>};
const noZones:TeleportZone[]=[];
type RailSource={id:string;worlds:string[]};
function useSource<T extends {id:string}>(key:string,path:string,retry:number){
  const [source,receive]=useState<{key:string;data?:T}>();
  useEffect(()=>{
    if(!key){receive(undefined);return}
    const controller=new AbortController();
    const {signal}=controller;
    let timer:number;
    async function read(){
      try{
        const data=await api<T>(path,{signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
        if(!signal.aborted)receive(prev=>prev?.key===key && prev.data?.id===data.id?prev:{key,data});
      }catch{
        if(!signal.aborted)receive({key});
      }
      if(!signal.aborted)timer=window.setTimeout(read,300000);
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[key,path,retry]);
  return key && source?.key===key?source:undefined;
}

function cut(sensitivity:number){
  const span=sensitivity<50?maxThreshold-defaultThreshold:defaultThreshold-minThreshold;
  return Math.round(defaultThreshold+(50-sensitivity)*span/50);
}

export function profileValues(p:Profile,threshold=p.threshold):Values{
  return {speed:p.speed,gate:p.radius,displacement:p.displacement??Infinity,back:p.back,
    sensitivity:Math.round(50+(60-threshold)*(threshold>60?2.5:50/30)),
    on:{gate:!!p.radius,displacement:p.displacement!=null,back:!!p.back,zone:p.zones}};
}

export function useTravelFilter(sourceKey:string,zones=noZones,railConfigured=false,active?:Active,initial?:Values){
  const [manual,set]=useState<Values>(initial??{speed:defaultAnalysisSpeed,gate:0,displacement:Infinity,back:0,sensitivity:50,
    on:{gate:false,displacement:false,zone:false,back:false}});
  const [override,adjust]=useState<{key:string;level:number}>();
  const modelKey=active?active.id+"."+active.mode:"";
  useEffect(()=>adjust(undefined),[modelKey]);
  const values=useMemo<Values>(()=>{
    if(!active)return manual;
    const profile=profileValues(active.profile,active.threshold);
    if(override?.key===modelKey)profile.sensitivity=override.level;
    return profile;
  },[active,manual,modelKey,override]);
  const level=useMemo(()=>(n:number)=>modelKey?adjust({key:modelKey,level:n}):set(old=>({...old,sensitivity:n})),[modelKey]);
  const [retry,reload]=useState(0);
  const enabled=values.on.gate && values.gate>0;
  const result=useSource<GateCatalog>(enabled?sourceKey:"","analysis/gates",retry);
  const rail=useSource<RailSource>(railConfigured?sourceKey:"","analysis/rail",retry);
  return useMemo(()=>{
    const {speed,on}=values;
    const catalog=result?.data;
    const radius=enabled?values.gate:0;
    const displacement=on.displacement?values.displacement:Infinity;
    const back=on.back?values.back:0;
    const threshold=cut(values.sensitivity);
    const rule:AnalysisRule={speed,threshold,radius,catalog,displacement,back,zones:on.zone?zones:undefined};
    const q=new URLSearchParams({teleportSpeed:String(speed)});
    if(modelKey)q.set("model",modelKey);
    if(radius && catalog){q.set("gateRadius",String(radius));q.set("gateId",catalog.id)}
    if(rail?.data)q.set("railId",rail.data.id);
    if(Number.isFinite(displacement))q.set("displacement",String(displacement));
    if(on.zone)q.set("zones","1");
    if(back)q.set("back",String(back));
    // Replay receives evidence down to the minimum selectable cutoff. A slider
    // change only reclassifies the existing data and preserves the playhead.
    const replayQuery=q.toString();
    q.set("threshold",String(threshold));
    const unavailable=gateWorlds.filter(w=>!catalog?.worlds[w]);
    const loading=enabled&&!result || railConfigured&&!rail;
    const warning=loading?"正在读取判定数据…":[
      enabled && unavailable.length?unavailable.join("、")+" 星门数据不可用。":"",
      railConfigured && !rail?.data?.worlds.length?"铁路数据不可用。":""
    ].join("");
    return {values,set,level,active,rule,zoneCount:zones.length,query:q.toString(),replayQuery,warning,loading,
      railWorlds:rail?.data?.worlds, retry:()=>reload(v=>v+1)};
  },[values,result,enabled,zones,rail,railConfigured,modelKey,level,active]);
}
export type TravelFilterState=ReturnType<typeof useTravelFilter>;

const checks:Record<JumpKind,{label:string;help:string}>={
  speed:{label:"传送过滤速度",help:"以三维位移除以上一点结束停留后的移动时间，计分间隔至少 0.25 秒。达到参考速度得 17 分，速度越高越接近 34 分。结合前后速度突变、转向和极端速度加分，连续同向移动会扣分。红色代表以速度或突变为主要依据。"},
  gate:{label:"星门判定半径",help:"按两端与最近星门的水平距离加分。两端靠近不同星门最强，只有一端靠近次之，两端在同一星门附近仅弱加分。越靠近半径边缘分数越低，填 0 关闭。"},
  displacement:{label:"传送判定位移",help:"三维位移等于参考值时加 4 分，距离越远越接近 8 分。留空恢复正无穷，关闭位移加分。"},
  zone:{label:"传送区识别",help:"按同世界的 X、Z 坐标检查起终点，包含矩形边界。两端位于不同区域加分最多，同一区域内移动仅弱加分。经过但未在区内起落不加分。"},
  back:{label:"/back 指令识别",help:"比较本次终点和最近 8 次候选的起点，按三维距离、历史分数、顺序和时间衰减，取最强一项。换世界、离线或断点后重新计，填 0 关闭。"}
};

function Sensitivity({filter}:{filter:TravelFilterState}){
  const {values,level:apply}=filter;
  const id=useId();
  const [draft,preview]=useState<number>();
  const level=draft??values.sensitivity;
  useEffect(()=>{
    if(draft===undefined)return;
    const timer=setTimeout(()=>{apply(draft);preview(undefined)},120);
    return ()=>clearTimeout(timer);
  },[draft,apply]);
  return <div className="travelField sensitivity">
    <div className="travelName">
      <label htmlFor={id}>传送识别灵敏度</label>
      <Help label="传送识别灵敏度">向右调高灵敏度，达到判定分数的轨迹会显示为传送并从里程中扣除。保守、标准、灵敏、最高分别对应 80、60、45、30 分。各项共同评分，虚线颜色表示主要依据，分数越高越醒目。仅影响回放和统计，不改变采集。</Help>
      <output htmlFor={id}>{level}</output>
    </div>
    <input id={id} type="range" min={0} max={100} value={level} onChange={e=>preview(e.target.valueAsNumber)}
      onBlur={()=>{if(draft!==undefined){apply(draft);preview(undefined)}}}/>
    <div className="scoreTicks">{[0,50,75,100].map((n,i)=><button type="button" key={n}
      aria-pressed={level===n} onClick={()=>{preview(undefined);apply(n)}}>{["保守","标准","灵敏","最高"][i]}</button>)}</div>
    <div className="scoreCut">总分 ≥ <b>{cut(level)}</b> 判为传送</div>
  </div>;
}

function Field({kind,filter}:{kind:JumpKind;filter:TravelFilterState}){
  const {values,set,zoneCount}=filter;
  const {label,help}=checks[kind];
  const id=useId();
  const [draft,setDraft]=useState<string>();
  const value=kind==="zone"?0:values[kind];
  const infinity=kind==="displacement";
  const min=kind==="speed" ? 0.01 : 0;
  const max=kind==="speed" || kind==="gate"?30000000:Number.MAX_SAFE_INTEGER;
  const next=infinity && draft===""?Infinity:Number(draft);
  const valid=draft!==undefined && (infinity && draft==="" || draft!=="" && next>=min && next<=max);
  const apply=useMemo(()=>()=>set(old=>{
    if(kind==="zone")return old;
    if(kind==="speed")return {...old,speed:next};
    return {...old,[kind]:next,on:{...old.on,[kind]:infinity?Number.isFinite(next):next>0}};
  }),[set,kind,next,infinity]);
  useEffect(()=>{
    if(!valid || next===value)return;
    const timer=setTimeout(apply,300);
    return ()=>clearTimeout(timer);
  },[valid,next,value,apply]);
  const checked=kind==="speed" || values.on[kind];
  return <div className="travelField">
    <div className="travelName">
      <i aria-hidden style={{borderColor:jumpColors[kind]}}/>
      <label htmlFor={id}>{label}</label><Help label={label}>{help}</Help>
      {kind!=="speed" && <span className="toggle"><input id={kind==="zone"?id:undefined}
        type="checkbox" aria-label={"启用"+label} checked={checked}
        onChange={()=>set(v=>({...v,on:{...v.on,[kind]:!v.on[kind]}}))}/></span>}
    </div>
    {kind==="zone"?<div className="travelCount">{zoneCount?"已标记 "+zoneCount+" 个传送区":"请在系统设置中标记传送区"}</div>:
      <div className="travelValue">
        <input id={id} type="number" step="any" min={min} max={max} value={draft??(value===Infinity?"":value)}
          placeholder={infinity?"∞":undefined} aria-invalid={draft!==undefined&&!valid}
          onChange={e=>setDraft(e.target.value)}
          onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur()}}
          onBlur={()=>{if(valid && next!==value)apply();setDraft(undefined)}}/>
        <span>{kind==="speed"?"米/秒":"米"}</span>
      </div>}
    {checked && kind!=="zone" && (infinity?!Number.isFinite(value):!value) && <small>输入{infinity?"有限位移":"大于 0 的距离"}后生效</small>}
  </div>;
}

export function TravelFilter({filter}:{filter:TravelFilterState}){
  const {warning,loading,retry,railWorlds}=filter;
  return <details className="travelDisclosure">
    <summary><ChevronRight aria-hidden/>传送过滤设置</summary>
    <div className="travelFilter">
      <Sensitivity filter={filter}/>
      {filter.active?<div className="lockedModel"><b>{modes[filter.active.mode]} · 已启用</b>
        <span>使用训练时的特征设置。可调整灵敏度，或在「传送识别」中恢复手动规则。</span>
      </div>:(Object.keys(checks) as JumpKind[]).map(kind=><Field key={kind} kind={kind} filter={filter}/>)}
      <div className="railAnalysis">铁路修正<Help label="铁路修正">自动读取已配置的铁路数据，与图层开关无关。启用时检查两端 12 米内轨道的距离、双向走向、连通性和所需速度，最多抵扣 36 分。数据缺失时该项为 0 分。</Help>
        <span>{railWorlds?.length?railWorlds.join(" · "):loading?"读取中":"未启用"}</span></div>
      {warning && <small role="status">{warning}{!loading && <button type="button" onClick={retry}>重试</button>}</small>}
    </div>
  </details>;
}
