import {modes,type Summary,type Report} from "../learning.ts";

export const pct=(x:number)=>(x*100).toFixed(1)+"%";
export function classCounts(r:Report){
  return {move:r.tn+r.fp,jump:r.tp+r.fn};
}
export function bothClasses(r:Report){
  const c=classCounts(r);
  return c.move>0 && c.jump>0;
}

// Point-level Wilson interval. Unlike a normal approximation it does not
// collapse to zero width when a small evaluation set has no errors.
export function accuracyInterval(r:Report){
  const n=r.count;
  if(!n)return;
  const z=1.959963984540054,p=(r.tp+r.tn)/n;
  const center=p+z*z/(2*n),margin=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n);
  return [Math.max(0,(center-margin)/(1+z*z/n)),Math.min(1,(center+margin)/(1+z*z/n))];
}
export function stability(values:number[]){
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  const sd=Math.sqrt(values.reduce((sum,n)=>sum+(n-mean)**2,0)/values.length);
  return {mean,sd};
}

export function guidance(run:Summary){
  if(!run.evaluation)return "这是旧版的单次验证。已有标注都能继续用，请到「模型训练」再训练一次。";
  const {validation:v,test,challenge}=run.results.manual;
  const dev=classCounts(v);
  if(Math.min(dev.jump,dev.move)<10)return "两类样本还不够多。建议再标注一批，暂时保留当前方案。";
  const adequate=[test,challenge].some(r=>r && r.tp+r.fn>=5 && r.tn+r.fp>=5);
  if(!adequate)return "盲测里的正常移动或传送还太少。建议再标注一批，暂时保留当前方案。";
  const best=run.results[run.winner];
  const baseline=run.evaluation.speed.validation;
  if(run.winner==="manual" || best.validation.objective<=v.objective+.02)
    return "交叉验证中，学习方案没有明显超过手动规则。建议继续使用手动规则。";
  if(best.validation.objective<=baseline.objective+.02)
    return "只看速度也有接近的表现。建议多标注高速移动和短距离传送，暂时保留当前方案。";
  const gap=best.validation.objective-v.objective;
  if(stability(best.foldScores!).sd>gap)
    return "不同会话的得分波动较大。建议继续标注，暂时保留当前方案。";
  return modes[run.winner]+" 在交叉验证中领先。请先核对盲测中的漏判和误判，再决定是否启用。";
}
