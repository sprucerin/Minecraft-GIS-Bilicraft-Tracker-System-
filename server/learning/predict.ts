import {featureKeys,type Features,type Tree,type Tuning,type TrainingRun,type Active,type FeatureKey} from "../../src/learning.ts";
import type {ScoreDetail} from "../../src/travel.ts";

export type Deployed={mode:Active["mode"];run:TrainingRun};
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const ramp=(x:number,s:number,n=2)=>x>0?1/(1+(s/x)**n):0;

// Frozen manual evidence feeds both models. In particular, changing the model
// must never recursively change which old origins are candidates for /back.
export function tuned(f:Features,t:Tuning){
  const speed=t.speed*34*ramp(f.v,t.velocity,3);
  const displacement=t.distance===null?0:t.displacement*8*ramp(f.d,t.distance);
  const change=f.median<0?0:clamp((f.v/Math.max(4,f.median)-1)/5)*ramp(f.v,18);
  const extreme=48*ramp(f.v,3*t.velocity,4);
  const spike=t.spike*Math.max(32*change,extreme);
  const turn=f.turn*t.turn;
  const near=(d:number)=>d<0 || !t.radius?0:clamp(1-(d/t.radius)**2);
  const x=near(f.gateA),y=near(f.gateB);
  const gate=t.gate*ramp(f.d,15)*ramp(f.v,12)*(f.same && x*y>0?6*Math.max(x,y):22*Math.max(x,y)+20*Math.min(x,y));
  const zone=f.zone*t.zone;
  const back=f.backT<0?0:t.back*40*ramp(f.d,15)*ramp(f.v,12)*f.backFit*2**(-f.backT/t.halfLife);
  const rail=t.rail*f.rail,continuous=t.continuous*f.continuous;
  const strongest=Math.max(gate,zone,back);
  const mechanism=Math.min(44,strongest+.15*(gate+zone+back-strongest-Math.min(gate,zone,back)));
  const deduction=Math.max(continuous,rail)+.15*Math.min(continuous,rail);
  const score=Math.round(100*clamp((speed+displacement+spike+turn+mechanism-deduction)/100));
  const kind=strongest>=Math.max(6,displacement)?(gate===strongest?"gate":back===strongest?"back":"zone"):
    displacement>=4?"displacement":"speed";
  return {score,kind,speed,displacement,spike,extreme:extreme>32*change,turn,gate,zone,back,mechanism,rail,continuous,deduction} as const;
}

export function treeScore(trees:Tree[],f:Features){
  let sum=0;
  for(let node of trees){
    while(typeof node!=="number")node=f[featureKeys[node[0]]]<=node[1]?node[3]:node[4];
    sum+=node;
  }
  return Math.round(100/(1+Math.exp(-sum)));
}

// Exact path-dependent Shapley values for shallow trees, in raw log odds.
// For each leaf, integrate its marginal contribution over subsets of the
// distinct variables on that path. Repeated splits share the same variable.
export function explain(trees:Tree[],f:Features){
  const totals=new Map<FeatureKey,number>();
  let bias=0;
  const factorial=[1,1,2,6,24];
  const path=new Map<FeatureKey,[number,number]>();
  function visit(node:Tree){
    if(typeof node==="number"){
      const entries=[...path],n=entries.length;
      for(let mask=0;mask<1<<n;mask++){
        let value=node,k=0;
        for(let i=0;i<n;i++){
          const known=(mask>>i)&1;
          value*=entries[i][1][known];k+=known;
        }
        if(!mask)bias+=value;
        for(let i=0;i<n;i++){
          const key=entries[i][0],known=(mask>>i)&1,others=k-known;
          const weight=factorial[others]*factorial[n-others-1]/factorial[n];
          totals.set(key,(totals.get(key)??0)+(known?1:-1)*weight*value);
        }
      }
      return;
    }
    const [index,split,p,left,right]=node,key=featureKeys[index],saved=path.get(key);
    const [prior,known]=saved??[1,1],goLeft=f[key]<=split;
    path.set(key,[prior*p,goLeft?known:0]);visit(left);
    path.set(key,[prior*(1-p),goLeft?0:known]);visit(right);
    if(saved)path.set(key,saved);else path.delete(key);
  }
  for(const tree of trees)visit(tree);
  return {bias,contributions:[...totals].sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]))};
}

export function predict(model:Deployed,detail:ScoreDetail,f:Features,explanation?:"full"|((score:number)=>boolean)){
  const {mode,run}=model,base=detail.score;
  if(mode==="tuned")Object.assign(detail,tuned(f,run.tuning));
  else detail.score=treeScore(run.trees,f);
  if(explanation!=="full" && !explanation?.(detail.score))return;
  const {velocity,distance,radius,halfLife}=run.tuning;
  detail.prediction={base,mode};
  if(mode==="tuned")detail.prediction.references={velocity,distance,radius,halfLife};
  // Attribution is needed for the inspected segment only, not the entire replay.
  else if(explanation==="full")Object.assign(detail.prediction,explain(run.trees,f));
}
