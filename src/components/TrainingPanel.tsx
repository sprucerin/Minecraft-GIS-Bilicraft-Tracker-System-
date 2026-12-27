import {useState} from "react";
import {ArrowRight,BrainCircuit,Check,History,Play,RotateCcw,Square} from "lucide-react";
import {modes,weights,type LabStatus,type Mode,type Summary,type Sample} from "../learning";
import {ModelReview} from "./ModelReview";
import {guidance} from "../utils/learningReport";
import {post,instant,errorText,fmt} from "../utils/api";
import {TravelFilter,profileValues,useTravelFilter} from "./TravelFilter";
import type {State} from "./common";

const kinds=["manual","tuned","tree"] as const;
type Props={state:LabStatus;app:State;report:boolean;refresh:()=>Promise<void>;fail:(msg:string)=>void;
  evaluate:()=>void;inspect:(key:string)=>void;queue:(samples:Sample[])=>void;more:()=>void};

function Parameters({run}:{run:Summary}){
  const t=run.tuning;
  return <details className="panel labParams">
    <summary>优化参数与权重</summary>
    <p>速度 {fmt(t.velocity)} 米/秒 · 位移 {t.distance===null?"关闭":fmt(t.distance)+" 米"} · 星门 {fmt(t.radius)} 米 · /back 半衰期 {fmt(t.halfLife)} 秒</p>
    <div>{(Object.keys(weights) as (keyof typeof weights)[]).map(k=><span key={k}>{weights[k]} <b>×{t[k].toFixed(3)}</b></span>)}</div>
    <small>初始参数为速度 {fmt(run.profile.speed)} 米/秒、位移 {run.profile.displacement??"∞"} 米、星门 {run.profile.radius} 米、/back {run.profile.back} 米，传送区{run.profile.zones?"开启":"关闭"}。权重为相对于原规则的倍率。</small>
  </details>;
}

export function TrainingPanel({state,app,report,refresh,fail,evaluate,inspect,queue,more}:Props){
  const [id,select]=useState("");
  const [busy,working]=useState(false);
  const {job,runs,active}=state;
  const run=runs.find(r=>r.id===id)??runs[0];
  const training=useTravelFilter(report?"":app.status.mapId+":"+app.status.serverStartTime,
    app.settings.teleportZones,!report && !!app.settings.railwayUrl,undefined,runs[0]?profileValues(runs[0].profile):app.travel.values);
  const {move,jump}=state.development;
  const valid=move+jump;
  const ready=valid>=20 && jump>=4 && move>=4 && state.available;
  async function action(path:string,data:object={}){
    working(true);fail("");
    try{
      await post("learning/"+path,data);
      if(path==="activate")await app.refresh();
      if(path.startsWith("train"))select("");
      await refresh();
    }catch(e){fail(errorText(e))}
    finally{working(false)}
  }
  function deploy(mode:Mode){
    if(mode!=="manual" && !confirm("将 "+instant(run.date)+" 训练的 "+modes[mode]+" 应用于此服务的轨迹回放与统计？所有打开的页面都会同步。可随时恢复手动规则或启用旧版本。"))return;
    void action("activate",{mode,id:run?.id});
  }
  return <div key={String(report)} className="labPage"><div className="labContent">
    {!report && <div className="panel labTrain">
      <div className="row between"><h2><BrainCircuit/>模型训练</h2>
        {job?.running?<button onClick={()=>action("cancel")}><Square/>取消训练</button>:
          <button className="primary" disabled={!ready || busy || training.loading} onClick={()=>action("train?"+training.query)}><Play/>开始训练</button>}
      </div>
      <div className="labCounters"><div>可用训练与验证样本<b>{valid}</b></div><div>正常移动<b>{move}</b></div>
        <div>传送<b>{jump}</b></div><div>独立盲测<b>{state.holdout}</b></div></div>
      <div className="row between">
        <small>自然盲测 · {state.blindCounts.natural.move} 移动 / {state.blindCounts.natural.jump} 传送　　分层盲测 · {state.blindCounts.challenge.move} 移动 / {state.blindCounts.challenge.jump} 传送</small>
        <button disabled={busy || job?.running} onClick={more}>继续标注 <ArrowRight/></button>
      </div>
      {!ready && <small>至少需要 20 条有效开发样本，正常移动和传送各至少 4 条，共至少 3 个会话，每类至少分布在两个会话中。</small>}
      <small>{!runs.length?"首次训练可以使用推荐初始参数。":"进入本页时沿用上次训练参数。"}点击「开始训练」会自动分组验证，完成后点「查看评估」。训练不会切换正在使用的方案。</small>
      {!state.available && <span className="warning">服务器未检测到 Python 环境。请在项目目录运行 npm run setup:training。</span>}
      {job && <div className="labProgress" role="status"><span>{job.message} {job.running?job.progress+"%":""}</span>
        {job.running && <progress max={100} value={job.progress}/>}{job.error && <small className="warning">{job.error}</small>}</div>}
      <TravelFilter filter={training}/>
      <div className="row"><button disabled={busy || job?.running} onClick={()=>training.set(app.travel.values)}>恢复当前使用的参数</button>
        <button disabled={busy || job?.running} onClick={()=>training.set(v=>({...v,
          speed:60,gate:20,displacement:2000,back:12,sensitivity:50,on:{gate:true,displacement:true,zone:true,back:true}}))}>使用推荐初始参数</button>
        <small>速度 60 米/秒 · 星门 20 米 · 位移 2000 米 · /back 12 米 · 开启传送区。</small></div>
    </div>}
    <div className="panel">
      <div className="row between"><h3><History/>训练历史 · {runs.length}</h3>
        <button onClick={()=>deploy("manual")} disabled={busy || !active}><RotateCcw/>恢复手动规则</button></div>
      {run?<><div className="row between"><select aria-label="历史模型" value={run.id} onChange={e=>select(e.target.value)}>
        {runs.map(r=><option key={r.id} value={r.id}>{instant(r.date)}　·　{r.count} 条{r.id===active?.id?"　·　使用中":""}</option>)}</select>
        {!report && <button disabled={job?.running} className="primary" onClick={evaluate}>查看评估 <ArrowRight/></button>}</div>
        {!report && <><div className="labAdvice">{guidance(run)}</div>
        <div className="labModels">{kinds.map(m=>{
          const result=run.results[m].validation;
          const enabled=m==="manual"?!active:active?.mode===m && active.id===run.id;
          return <div key={m} className={enabled?"enabled":""}>
            <div className="row between"><b>{modes[m]}</b><small>{run.evaluation?run.evaluation.folds+" 折验证":"旧版验证"}</small></div>
            <strong>判对 {result.tp+result.tn} / {result.count}</strong>
            <small>误判 {result.fp} · 漏判 {result.fn} · 最终阈值 {run.results[m].threshold}</small>
            <button disabled={busy || enabled} onClick={()=>deploy(m)}>{enabled?<><Check/>使用中</>:m==="manual"?"恢复手动规则":"启用此版本"}</button>
          </div>;
        })}</div>
        <small>手动规则的评估对应当时的训练起点。恢复手动后使用本标签页保留的参数，重新加载网页后为默认值。小样本结果仅供参考。</small></>}
      </>:<small>还没有完成的训练。当前继续使用手动规则。</small>}
    </div>
    {report && run && <ModelReview key={run.id} run={run} app={app} inspect={inspect} queue={queue} more={more}/>}
    {run && <Parameters run={run}/>}
  </div></div>;
}
