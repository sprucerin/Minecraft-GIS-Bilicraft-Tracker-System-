import {useEffect,useRef,useState} from "react";
import {ArrowRight,ChartNoAxesCombined,Database} from "lucide-react";
import {featureKeys,featureLabels,modes,type ComparisonMode,type Distribution,type Report,type Sample,type Summary} from "../learning";
import {api,errorText,fmt} from "../utils/api";
import {accuracyInterval,bothClasses,classCounts,guidance,pct,stability} from "../utils/learningReport";
import {scanQuery} from "./learningQuery";
import type {State} from "./common";

type Props={run:Summary;app:State;inspect:(key:string)=>void;queue:(samples:Sample[])=>void;more:()=>void};
const names={...modes,speed:"仅按速度"};
const models:ComparisonMode[]=["manual","tuned","tree","speed"];
const splits={validation:"交叉验证",hard:"困难样本",challenge:"分层盲测",test:"自然盲测"};
type Split=keyof typeof splits;
const captions:Record<Split,string>={
  validation:"每条开发样本只验证一次，同一玩家会话始终一起保留或一起训练。",
  hard:"从交叉验证中单独查看速度规则判错、接近速度阈值或涉及铁路、星门、传送区、返回的记录。",
  challenge:"从保留会话按速度、突变和周边环境抽取。用于检查易混淆事件，不能推算全服准确率。",
  test:"从保留会话随机抽取，正常移动可能占绝大多数。两类盲测都不会参与训练或选型。"
};

function CorrectRate({report:r}:{report:Report}){
  const interval=accuracyInterval(r);
  if(!interval)return <>—</>;
  return <>{pct(r.accuracy)}<small>{pct(interval[0])} – {pct(interval[1])}</small></>;
}

function FullComparison({run,app,queue}:Pick<Props,"run"|"app"|"queue">){
  const [report,set]=useState<Distribution>();
  const [pending,busy]=useState(false);
  const [error,warn]=useState("");
  const ref=useRef<AbortController|null>(null);
  useEffect(()=>()=>ref.current?.abort(),[]);
  async function compare(){
    const controller=ref.current=new AbortController();
    const {signal}=controller;
    busy(true);warn("");set(undefined);
    try{
      const params=await scanQuery(app,run,signal);
      const data=await api<Distribution>("learning/compare?"+params,{signal});
      if(signal.aborted)return;
      set(data);
      if(run.profile.radius && !params.has("gateId") || app.settings.railwayUrl && !params.has("railId"))
        warn("部分星门或铁路数据不可用，缺少的线索未参与比较。");
    }catch(e){if(!signal.aborted)warn(errorText(e))}
    finally{if(controller===ref.current)busy(false)}
  }
  return <div className="panel labComparison">
    <div className="row between"><h3><Database/>全量轨迹识别对比</h3>
      {pending?<button onClick={()=>ref.current?.abort()}>取消分析</button>:
        <button disabled={app.travel.loading} onClick={compare}>{report?"重新分析":"分析全部轨迹"}</button>}</div>
    <small>按所选版本的参数和当前地图配置，比较全部保留的连续移动。结果只表示各方案的预测差异，不代表准确率。运行期间不会切换模型。</small>
    {pending && <small role="status">正在扫描全部轨迹，可随时取消。</small>}
    {error && <small className="warning">{error}</small>}
    {report && <>
      <div className="row between"><b>共 {fmt(report.total)} 段 · 三种可用方案有 {fmt(report.disagreements)} 段判断不同</b>
        {!!report.examples.length && <button onClick={()=>queue(report.examples)}>标注分歧样本 · {report.examples.length} 条 <ArrowRight/></button>}</div>
      <div className="scroll"><table><thead><tr>{["方案","判为传送","占比","扣除距离","保留里程"].map(s=><th key={s}>{s}</th>)}</tr></thead>
        <tbody>{models.map(key=>{
          const m=report.models[key];
          return <tr key={key}><td>{names[key]}</td><td>{fmt(m.jumps)} 次</td>
            <td>{report.total?pct(m.jumps/report.total):"—"}</td><td>{fmt(m.excluded)} 米</td>
            <td>{fmt(Math.max(0,report.meters-m.excluded))} 米</td></tr>;
        })}</tbody></table></div>
      {report.disagreements>0 && <small>优先复查距离较大的分歧，每个会话取一条，最多 50 条。已标注和盲测保留会话不会重复进入队列。</small>}
    </>}
  </div>;
}

export function ModelReview({run,app,inspect,queue,more}:Props){
  const [split,change]=useState<Split>("validation");
  const [mode,choose]=useState<ComparisonMode>(run.winner);
  const cv=run.evaluation;
  const reports={...run.results,speed:cv?.speed};
  const result=reports[mode]![split]!;
  const counts=classCounts(result);
  const both=bothClasses(result);
  const features=featureKeys.map((key,i)=>({name:featureLabels[key],gain:run.importance[i]}))
    .filter(x=>x.gain>0).sort((a,b)=>b.gain-a.gain);
  const total=features.reduce((v,r)=>v+r.gain,0);
  return <>
    <div className="panel labComparison">
      <div className="row between"><h3><ChartNoAxesCombined/>模型比较</h3>
        <small>{cv?cv.folds+" 折 · 最终训练":"旧版单次验证 · 训练"} {run.train} 条 · {run.groups} 个开发会话</small></div>
      <div className="labAdvice row between"><span>{guidance(run)}</span>
        {cv && <button onClick={more}>继续标注 <ArrowRight/></button>}</div>
      <div className="row">{(Object.keys(splits) as Split[]).map(k=>{
        const m=run.results.manual[k];
        return m && <button key={k} aria-pressed={split===k} onClick={()=>change(k)}>
          {k==="validation" && !cv?"旧版验证":splits[k]} · {m.count}</button>;
      })}</div>
      <small>{!cv && split==="validation"?"此报告只使用一小部分会话做过一次验证。":captions[split]}</small>
      {run.missing>0 && <small>另有 {run.missing} 条缺少原始轨迹，已排除。</small>}
      <div className="row"><b>正常移动 {counts.move} 条</b><b>传送 {counts.jump} 条</b>
        <small className="warning">{!result.count?"还没有这类样本，请继续标注后重新训练。":
          !both?"缺少"+(!counts.jump?"传送":"正常移动")+"样本，只显示已观察到的错误，暂不评分。":
          Math.min(counts.move,counts.jump)<5?"其中一类不足 5 条，结果容易波动。":""}</small></div>
      {!!result.count && <><div className="scroll"><table>
        <thead><tr>{["方案","误判 / 漏判",...(both?["准确率 · 95% 区间","精确率","召回率","F1","AP","里程误差","综合得分"]:[])].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{models.map(key=>{
          const m=reports[key]?.[split];
          if(!m)return null;
          return <tr key={key}><td><button aria-pressed={mode===key} onClick={()=>choose(key)}>{names[key]}</button></td>
            <td>{m.fp} / {m.fn}</td>{both && <>
              <td><CorrectRate report={m}/></td><td>{m.tp+m.fp?pct(m.precision):"—"}</td>
              <td>{pct(m.recall)}</td><td>{pct(m.f1)}</td><td>{m.ap==null?"—":pct(m.ap)}</td>
              <td>{pct(m.distanceError)}</td><td>{pct(m.objective)}</td></>}</tr>;
        })}</tbody></table></div>
        {cv && split==="validation" && <div className="labStability">
          <small>各折综合得分 · 平均值 ± 标准差</small>
          {models.map(k=>{
            const {mean,sd}=stability(reports[k]!.foldScores!);
            return <span key={k}>{names[k]} <b>{pct(mean)} ± {pct(sd)}</b></span>;
          })}</div>}
        <details className="labParams"><summary>怎么看这些数字</summary>
          <p>误判指把正常移动判为传送，漏判指没认出的传送。点击方案名称查看具体片段。综合得分按 F1 的 50%、里程正确率的 30%、精确率的 20% 计算。</p>
          <p>区间越宽，不确定性越大。这里使用逐条样本的 Wilson 近似区间，同一会话的样本可能相关。标准差越小，各组的表现越稳定。</p>
          {cv && <p>仅按速度用于对照，超过 {fmt(run.profile.speed)} 米/秒就判为传送。各折分别调参和定阈值，最终版本用所有开发样本重新训练。</p>}
        </details></>}
    </div>
    <FullComparison run={run} app={app} queue={queue}/>
    {!!result.count && <div className="labCols">
      <div className="panel"><h3>{names[mode]} · 混淆矩阵</h3>
        <table><thead><tr><th>人工标注</th><th>判为移动</th><th>判为传送</th></tr></thead>
          <tbody><tr><td>正常移动</td><td className="correct">{result.tn}</td><td className="incorrect">{result.fp}</td></tr>
          <tr><td>传送</td><td className="incorrect">{result.fn}</td><td className="correct">{result.tp}</td></tr></tbody></table>
        <h3>误判复查 · {result.fp+result.fn}</h3>
        <small>按位移从大到小，最多列出 100 条。点击查看当前轨迹与标注。</small>
        <div className="mistakes">{result.errors.map((e,i)=><button key={e.key} onClick={()=>inspect(e.key)}>
          {i+1}　{e.label?"漏判传送":"误判传送"}{mode!=="speed" && " · "+e.score+" 分"} <ArrowRight/></button>)}</div>
      </div>
      <div className="panel"><h3>LightGBM · 特征重要性</h3>
        <small>按最终模型的分裂增益占比排序，显示前 12 项。</small>
        {features.slice(0,12).map(f=><div key={f.name} className="featureBar"><span>{f.name}</span>
          <div><i style={{width:pct(f.gain/features[0].gain)}}/></div><b>{pct(f.gain/total)}</b></div>)}
        {!total && <small>本轮未形成有效分裂。</small>}
      </div>
    </div>}
  </>;
}
