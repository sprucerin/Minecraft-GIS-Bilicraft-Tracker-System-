import type {Features} from "../src/learning.ts";
import {predict} from "./learning/predict.ts";
import {inside,minMoveMs,minThreshold,type AnalysisRule,type Gate,type JumpKind,type Position,type ScoreDetail} from "../src/travel.ts";

type Move={a:Position;b:Position;world:string;meters:number;ms:number;time:number};
type Leg=Move & {v:number};
type Origin={p:Position;time:number;score:number};
const clamp=(v:number)=>Math.min(1,Math.max(0,v));
const ramp=(x:number,ref:number,p=2)=>x>0?1/(1+(ref/x)**p):0;

function near(p:Gate,gates:Gate[],r:number){
  let lo=0,hi=gates.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(gates[mid].x<p.x-r)lo=mid+1;else hi=mid;
  }
  let best: {index:number;distance:number;fit:number}|undefined;
  for(let i=lo;i<gates.length && gates[i].x<=p.x+r;i++){
    const d=Math.hypot(p.x-gates[i].x,p.z-gates[i].z);
    if(d<=r && (!best || d<best.distance))best={index:i,distance:d,fit:1-(d/r)**2};
  }
  return best;
}

function heading(l:Leg,n:Leg){
  const u=l.a,v=l.b,p=n.a,q=n.b;
  return Math.min(1,Math.max(-1,((v.x-u.x)*(q.x-p.x)+(v.y-u.y)*(q.y-p.y)+(v.z-u.z)*(q.z-p.z))/(l.meters*n.meters)));
}

function context(l:Leg,before:Leg[],after:Leg[]){
  const speeds:number[]=[];
  let angle=0,aligned=0,count=0;
  // Only the nearest usable direction on each side. Do not compare across
  // long stops or gaps. Speed uses the median of up to six raw neighbours.
  for(const side of [before,after]){
    let used=false;
    for(const n of side){
      if(n.meters<.5 || n.ms<=0)continue;
      speeds.push(n.v);
      if(used || l.meters<.5)continue;
      const cos=heading(l,n);
      angle+=Math.acos(cos)*180/Math.PI;
      aligned+=Math.max(0,cos)**2*Math.min(l.v,n.v)/Math.max(l.v,n.v);
      used=true;count++;
    }
  }
  speeds.sort((a,b)=>a-b);
  const k=speeds.length>>1;
  const median=speeds.length?(speeds[k]+speeds[(speeds.length-1)>>1])/2:undefined;
  return {neighbors:speeds.length,median,angle:count?angle/count:undefined,coherence:aligned/2};
}

// Continuous evidence. Scores never depend on the viewer's threshold, or on
// previously classified/fitted paths. This makes sensitivity changes monotonic.
// Features are taken from the raw trajectory, never from a previous user's
// labels, fitted paths or a model decision. -1 denotes a missing observation.
function extract(l:Leg,before:Leg[],after:Leg[],d:ScoreDetail,rule:AnalysisRule):Features{
  const {a,b,ms,meters,v,time}=l;
  const prev=before[0],next=after[0];
  const turn=(n:Leg)=>n && n.meters>=.5 && meters>=.5?Math.acos(heading(l,n))*180/Math.PI:-1;
  const m=d.match;
  const backFit=m && rule.back?(1-(m.meters/rule.back)**2)*(.55+.45*m.score/100)*.90**(m.rank-1):0;
  return {v,d:meters,ms,horizontal:Math.hypot(a.x-b.x,a.z-b.z),vertical:Math.abs(a.y-b.y),
    median:d.median??-1,ratio:d.median===undefined?-1:v/Math.max(4,d.median),angle:d.angle??-1,
    coherence:d.coherence,neighbors:d.neighbors,before:prev?.v??-1,after:next?.v??-1,
    turnIn:turn(prev),turnOut:turn(next),waitIn:prev?time-ms-prev.time:-1,waitOut:next?next.time-next.ms-time:-1,
    gateA:d.gateFrom??-1,gateB:d.gateTo??-1,same:Number(!!d.sameGate),zoneA:Number(!!d.zoneFrom),zoneB:Number(!!d.zoneTo),
    backD:m?.meters??-1,backT:m?.seconds??-1,backRank:m?.rank??-1,backScore:m?.score??-1,backFit,
    linked:d.railAvailable?Number(!!d.railway):-1,alignment:d.railway?.alignment??-1,route:d.railway?.route??-1,
    trainSpeed:d.railway?.speed??-1,speed:d.speed,displacement:d.displacement,spike:d.spike,turn:d.turn,
    gate:d.gate,zone:d.zone,back:d.back,rail:d.rail,continuous:d.continuous};
}

function evaluate(l:Leg,before:Leg[],after:Leg[],history:Origin[],rule:AnalysisRule):ScoreDetail{
  const {a,b,world,v,meters,ms,time}=l;
  const {neighbors,median,angle,coherence}=context(l,before,after);
  const speed=34*ramp(v,rule.speed,3);
  const displacement=8*ramp(meters,rule.displacement??Infinity);
  const change=median===undefined?0:clamp((v/Math.max(4,median)-1)/5)*ramp(v,18);
  const extremeSpeed=48*ramp(v,3*rule.speed,4);
  const spike=Math.max(32*change,extremeSpeed);
  const turn=8*clamp((angle??0)/90)*change;
  const continuous=26*coherence/(1+(v/140)**4);
  const motion=ramp(meters,15)*ramp(v,12);
  const radius=rule.radius??0;
  const gates=radius && (world==="Paralon" || world==="HyperionVoid")?rule.catalog?.worlds[world]:undefined;
  const first=gates && near(a,gates,radius),last=gates && near(b,gates,radius);
  const sameGate=first && last && first.index===last.index;
  const x=first?.fit??0,y=last?.fit??0;
  const gate=motion*(sameGate?6*Math.max(x,y):22*Math.max(x,y)+20*Math.min(x,y));
  const startZone=rule.zones?.find(z=>z.world===world && inside(a,z));
  const endZone=rule.zones?.find(z=>z.world===world && inside(b,z));
  const zoneFrom=startZone?.name,zoneTo=endZone?.name;
  const zone=motion*(startZone && endZone?(startZone.id===endZone.id?6:26):startZone || endZone?18:0);
  let back=0,match:ScoreDetail["match"];
  if(rule.back)for(const [i,h] of history.entries()){
    const d=Math.hypot(h.p.x-b.x,h.p.y-b.y,h.p.z-b.z);
    if(d>=rule.back)continue;
    const seconds=Math.max(0,time-h.time)/1000;
    const weight=(1-(d/rule.back)**2)*(.55+.45*h.score/100)*.90**i*2**(-seconds/1800);
    const points=40*motion*weight;
    if(points>back){back=points;match={meters:d,seconds,rank:i+1,score:h.score}}
  }
  const strongest=Math.max(gate,zone,back);
  const second=gate+zone+back-strongest-Math.min(gate,zone,back);
  const mechanism=Math.min(44,strongest+.15*second);
  const positive=speed+displacement+spike+turn+mechanism;
  const matchRail=rule.rail?.networks.get(world);
  // Railway evidence can only lower a score. Below the minimum display and
  // history cutoffs, skip spatial queries without changing any decision.
  const railway=matchRail && (positive>=minThreshold-.5 || v>rule.speed)?matchRail(a,b,ms):undefined;
  const rail=36*(railway?.fit??0);
  const deduction=Math.max(continuous,rail)+.15*Math.min(continuous,rail);
  const score=Math.round(100*clamp((positive-deduction)/100));
  const kind:JumpKind=strongest>=Math.max(6,displacement)?(gate===strongest?"gate":back===strongest?"back":"zone"):
    displacement>=4?"displacement":"speed";
  return {score,kind,speed,displacement,spike,turn,gate,zone,back,mechanism,continuous,rail,deduction,
    neighbors,median,angle,coherence,extreme:extremeSpeed>32*change,zoneFrom,zoneTo,match,railway,railAvailable:!!matchRail,
    gateFrom:first?.distance,gateTo:last?.distance,sameGate,gateMissing:radius>0&&!gates};
}

// Delay at most three moves, including across SQLite/cache block boundaries.
// A stop cuts motion context, but /back can still return after a pause.
export function scoreStream<T extends Move>(rule:AnalysisRule,emit:(leg:T,result:ScoreDetail,features?:Features)=>void,
  options:{features?:boolean;include?:(leg:T)=>boolean;explain?:"full"|((leg:T,score:number)=>boolean)}={}){
  const before:Leg[]=[],pending:(T & Leg)[]=[],history:Origin[]=[];
  function take(){
    const l=pending.shift()!;
    const result=evaluate(l,before,pending,history,rule);
    if(rule.back && l.meters>0 && (l.v>rule.speed || result.score>=minThreshold)){
      history.unshift({p:l.a,time:l.time,score:result.score});
      if(history.length>8)history.pop();
    }
    // Keep origin history intact even when only one labelled event needs a prediction.
    if(!options.include || options.include(l)){
      const features=rule.model || options.features?extract(l,before,pending,result,rule):undefined;
      const explain=options.explain;
      if(rule.model && features)predict(rule.model,result,features,typeof explain==="function"?score=>explain(l,score):explain);
      emit(l,result,features);
    }
    before.unshift(l);
    if(before.length>3)before.pop();
  }
  function flush(){
    while(pending.length)take();
    before.length=0;
  }
  return {
    add(move:T,reset:boolean){
      const last=pending.at(-1);
      if(reset || last && (last.world!==move.world || move.time-move.ms-last.time>30000)){
        flush();
        if(reset || last?.world!==move.world)history.length=0;
      }
      // Bound the apparent speed of sub-tick jitter, without altering recorded times.
      pending.push({...move,v:move.meters*1000/Math.max(minMoveMs,move.ms)});
      if(pending.length>3)take();
    },
    finish:flush
  };
}
