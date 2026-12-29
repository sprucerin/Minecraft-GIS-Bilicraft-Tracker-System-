import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setImmediate as pause} from "node:timers/promises";
import type {ComparisonMode,Distribution,Example,Features,Sample,Tag,Target} from "../../src/learning.ts";
import type {AnalysisRule,ScoreDetail} from "../../src/travel.ts";
import {distance,type Point} from "../../src/shared.ts";
import {metersPerSecond} from "../../src/utils/track.ts";
import {rideEvidence} from "../rideEvidence.ts";
import {asPoint,fields,replayFields,type Store} from "../store.ts";
import {scoreStream} from "../travelScore.ts";
import {modelTrees,treeScore,tuned} from "./predict.ts";
import type {TrainingRun} from "../../src/learning.ts";

export type Mark={key:string;tag:Tag;test:boolean;challenge?:boolean;reviewOnly?:boolean;updated:number;time:number};
type Pair={name:string;a:Point;b:Point};
type Event=Pair & {sample:Sample;detail:ScoreDetail;features:Features;reserved:boolean;targeted:boolean};
export type TrainingRow={key:string;group:string;test:boolean;challenge?:boolean;y:number;score:number;features:Features};
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
// IDs are reassigned during JSON restore. Use the actual observed endpoints.
function keyFor({name,a,b}:Pair){
  return digest(JSON.stringify([name,b.world,a.endTime,a.x,a.y,a.z,b.timestamp,b.x,b.y,b.z]));
}
function groupFor(name:string,session:number){return digest(JSON.stringify([name,session]))}
const reserved=(group:string)=>parseInt(group.slice(0,8),16)%5===0;
function linked(a:Point|undefined,b:Point):a is Point{
  return !!a && !b.isBreak && a.sessionStart===b.sessionStart && a.world===b.world;
}

function readPair(store:Store,id:number){
  const row=store.sql("SELECT name,"+fields+" FROM points WHERE id=?").get(id);
  if(!row)return;
  const b=asPoint(row),name=String(row.name);
  const prev=store.sql("SELECT "+fields+" FROM points WHERE name=? AND (timestamp,id)<(?,?) ORDER BY timestamp DESC,id DESC LIMIT 1").get(name,b.timestamp,id);
  const a=prev && asPoint(prev);
  if(linked(a,b))return {a,b,name};
}
export function lookup(store:Store,target:Target|string,marks:Map<string,Mark>){
  if(typeof target==="string"){
    const mark=marks.get(target);
    if(mark){
      for(const row of store.sql("SELECT id FROM points WHERE timestamp=?").iterate(mark.time)){
        const pair=readPair(store,Number(row.id));
        if(pair && keyFor(pair)===target)return pair;
      }
    }
  }else{
    const pair=readPair(store,target.id);
    if(pair && pair.name===target.name && pair.b.timestamp===target.time)return pair;
  }
  throw Error("该移动已无连续轨迹明细，请重新选择。");
}
export function identity(pair:Pair){
  return {key:keyFor(pair),time:pair.b.timestamp,reserved:reserved(groupFor(pair.name,pair.b.sessionStart))};
}
type Move=Pair & {confirmedRide:boolean;time:number;ms:number;meters:number;world:string};
function move(pair:Pair,riding:ReturnType<typeof rideEvidence>,reset:boolean):Move{
  const {a,b}=pair;
  return {...pair,confirmedRide:riding(pair.name,b.sessionStart,b.world,b.id!,a,b,a.endTime,b.timestamp,a.railFixes,b.railFixes,reset),
    time:b.timestamp,ms:b.timestamp-a.endTime,meters:distance(a,b),world:b.world};
}
function sample(m:Move,score:number,key:string,reason:string,tag?:Tag):Sample{
  return {id:m.b.id!,name:m.name,time:m.time,session:m.b.sessionStart,world:m.world,
    ms:m.ms,meters:m.meters,score,key,reason,tag};
}

// Read a separate SQLite snapshot in small batches. Never keep a writable
// transaction open across an await or build a list of the whole world's points.
async function scan(file:string,rule:AnalysisRule,marks:Map<string,Mark>,onlyMarked:boolean|"all",
  signal:AbortSignal,visit:(event:Event)=>void){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec("BEGIN");
    let previous:Point|undefined,name="",reset=true,n=0;
    const markedTimes=onlyMarked===true?new Set([...marks.values()].map(m=>m.time)):undefined;
    let group="",isTest=false,targeted=false;
    const stream=scoreStream<Move>(rule,(m,detail,features)=>{
      if(m.confirmedRide)return;
      const key=keyFor(m),mark=marks.get(key);
      if(onlyMarked!=="all" && !!mark!==onlyMarked)return;
      visit({...m,sample:sample(m,detail.score,key,"",mark?.tag),detail,features:features!,reserved:isTest,targeted});
    },{features:true,include:markedTimes?m=>markedTimes.has(m.time):undefined});
    // Narrow training reads to sessions containing labelled arrival times.
    // New IDs and a changed session boundary after restore require resolving
    // against the same snapshot. The endpoint hash is still checked below.
    const scope=markedTimes?
      " WHERE sessionStart IN (SELECT sessionStart FROM points WHERE timestamp IN (SELECT value FROM json_each(?)))":"";
    const rows=db.prepare("SELECT name,"+replayFields+" FROM points"+scope+" ORDER BY name,timestamp,id");
    const riding=rideEvidence(q=>db.prepare(q));
    const params=markedTimes?[JSON.stringify([...markedTimes])]:[];
    for(const row of rows.iterate(...params)){
      if(++n%1500===0){await pause();signal.throwIfAborted()}
      const b=asPoint(row);
      if(name!==row.name || previous?.sessionStart!==b.sessionStart){
        stream.finish();
        name=String(row.name);group=groupFor(name,b.sessionStart);isTest=reserved(group);
        targeted=parseInt(group.slice(8,10),16)%2===1;
        previous=undefined;reset=true;
      }
      if(linked(previous,b)){
        stream.add(move({name,a:previous,b},riding,reset),reset);
        reset=false;
      }else reset=true;
      previous=b;
    }
    stream.finish();
  }finally{db.close()}
}

export async function collect(file:string,rule:AnalysisRule,marks:Map<string,Mark>,signal:AbortSignal){
  const rows:TrainingRow[]=[];
  if(!marks.size)return {rows,missing:0};
  const seen=new Set<string>();
  await scan(file,{...rule,model:undefined},marks,true,signal,e=>{
    const {key,session}=e.sample,mark=marks.get(key)!;
    if(seen.has(key))return;
    seen.add(key);
    // Directed labels from a reserved session may never influence a fit.
    if(mark.tag==="unsure" || mark.reviewOnly || e.reserved!==mark.test)return;
    rows.push({key,features:e.features,group:groupFor(e.name,session),test:mark.test,challenge:mark.challenge,
      y:Number(mark.tag==="jump"),score:e.detail.score});
  });
  return {rows,missing:marks.size-seen.size};
}

function judgments(s:Sample,f:Features,run:TrainingRun){
  const tree=treeScore(modelTrees(run),f),opt=tuned(f,run.tuning).score;
  const votes:Record<ComparisonMode,boolean>={
    speed:f.v>run.profile.speed,manual:s.score>=run.results.manual.threshold,
    tuned:opt>=run.results.tuned.threshold,tree:tree>=run.results.tree.threshold
  };
  return {tree,opt,votes,disagreement:votes.manual!==votes.tuned || votes.manual!==votes.tree};
}

// One bounded, read-only scan. Only unlabelled development examples may leave
// the aggregate report for review. Keep held-out sessions out of active sampling.
export async function distribution(file:string,rule:AnalysisRule,marks:Map<string,Mark>,signal:AbortSignal,run:TrainingRun){
  const counts=()=>({jumps:0,excluded:0});
  const result:Distribution={total:0,meters:0,disagreements:0,examples:[],
    models:{manual:counts(),tuned:counts(),tree:counts(),speed:counts()}};
  const modes=Object.keys(result.models) as ComparisonMode[];
  const bySession=new Map<string,Sample>();
  await scan(file,{...rule,model:undefined},marks,"all",signal,e=>{
    const {sample:s}=e;
    const {votes,disagreement}=judgments(s,e.features,run);
    result.total++;result.meters+=s.meters;
    for(const mode of modes)if(votes[mode]){
      const row=result.models[mode];
      row.jumps++;row.excluded+=s.meters;
    }
    if(!disagreement)return;
    result.disagreements++;
    if(e.reserved || s.tag)return;
    const group=groupFor(s.name,s.session);
    if((bySession.get(group)?.meters??-1)>=s.meters)return;
    bySession.set(group,s);
    if(bySession.size>50){
      let min=Infinity,remove="";
      for(const [key,item] of bySession)if(item.meters<min){min=item.meters;remove=key}
      bySession.delete(remove);
    }
  });
  result.examples=[...bySession.values()].sort((a,b)=>b.meters-a.meters).map(s=>({...s,reason:"模型分歧"}));
  return result;
}

export async function candidates(file:string,rule:AnalysisRule,marks:Map<string,Mark>,signal:AbortSignal,
  latest:TrainingRun|undefined,exclude:Set<string>){
  const pools=new Map<string,{s:Sample;priority:number}[]>();
  function offer(s:Sample,reason:string,priority:number){
    let pool=pools.get(reason);
    if(!pool){pool=[];pools.set(reason,pool)}
    if(pool.length>=50 && priority<=pool.at(-1)!.priority)return;
    pool.push({s,priority});
    pool.sort((a,b)=>b.priority-a.priority);
    if(pool.length>50)pool.pop();
  }
  const challenge=[...marks.values()].filter(m=>m.challenge && m.tag!=="unsure");
  const needJump=challenge.filter(m=>m.tag==="jump").length<=challenge.length/2;
  await scan(file,{...rule,model:undefined},marks,false,signal,e=>{
    const {sample:s,features:f}=e;
    if(exclude.has(s.key))return;
    if(e.reserved){
      // Blind strata use only observations, never fitted scores or predicted labels.
      if(!e.targeted)offer(s,"随机盲测",Math.random());
      else {
        const special=f.back>0 || f.gate>0 || f.zone>6;
        if(special)offer(s,"环境",Math.random());
        if(f.v>60)offer(s,"高速",Math.random());
        else if(f.v>=25 || f.ratio>=4 && f.d>=25)offer(s,"低速突变",Math.random());
        else offer(s,"常速",Math.random());
        offer(s,"候补",Math.random());
      }
      return;
    }
    const prediction=latest?judgments(s,f,latest):undefined;
    const ml=prediction?.tree??s.score;
    const boundary=latest?.results.tree.threshold??rule.threshold;
    offer(s,"随机抽取",Math.random());
    offer(s,"接近阈值",Math.random()*5-Math.abs(ml-boundary));
    if(prediction?.disagreement)offer(s,"模型分歧",Math.abs(ml-prediction.opt)+Math.random()*10);
    if(f.v>=25 && f.v<=95 || f.v<60 && f.ratio>=4 && f.d>=25)offer(s,"速度边界",Math.random());
    if(f.back>0 || f.gate>0 || f.vertical>60 || f.zone>6 || (f.angle>120 && f.v>20))
      offer(s,"特殊运动",Math.random());
  });
  const result:Sample[]=[],seen=new Set<string>();
  function take(reason:string,limit:number,blind?:Sample["blind"]){
    if(limit<=0 || result.length>=50)return;
    for(const {s} of pools.get(reason)??[]){
      if(seen.has(s.key))continue;
      result.push({...s,reason:blind==="challenge"?"分层盲测":reason,blind});seen.add(s.key);
      if(!--limit || result.length===50)break;
    }
  }
  take("随机盲测",5,"natural");
  const target=result.length+10;
  take("环境",2,"challenge");take("高速",needJump?5:2,"challenge");
  take("低速突变",2,"challenge");take("常速",needJump?1:4,"challenge");
  take("候补",target-result.length,"challenge");
  take("模型分歧",8);take("特殊运动",6);take("速度边界",6);take("随机抽取",5);
  take("接近阈值",50-result.length);
  if(result.length<50)take("随机抽取",50-result.length);
  for(let i=result.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}

export function example(store:Store,pair:Pair,rule:AnalysisRule,marks:Map<string,Mark>):Example{
  const riding=rideEvidence(q=>store.sql(q));
  const {name,a,b}=pair,key=keyFor(pair);
  const rows:Point[]=[],speeds:Example["speeds"]=[];
  let index=-1,previous:Point|undefined,reset=true,found:Omit<Example,"rows"|"speeds"|"index">|undefined;
  const stream=scoreStream<Move>(rule,(m,detail,features)=>{
    found={sample:sample(m,detail.score,key,"",marks.get(key)?.tag),detail,features:features!};
  },{features:true,include:m=>m.b.id===b.id,explain:"full"});
  for(const row of store.sql("SELECT "+replayFields+" FROM points WHERE name=? AND sessionStart=? AND timestamp>=? ORDER BY timestamp,id").iterate(name,b.sessionStart,b.sessionStart)){
    const p=asPoint(row);
    if(linked(previous,p)){
      stream.add(move({name,a:previous,b:p},riding,reset),reset);
      reset=false;
    }else reset=true;
    if(p.world===b.world && p.endTime>=a.endTime-30000 && p.timestamp<=b.timestamp+30000){
      if(p.id===b.id)index=rows.length;
      // The first visible point may have a real predecessor outside the clip.
      // No observed duration (or a structural break) means no speed estimate.
      speeds.push(!reset && previous && p.timestamp>previous.endTime?metersPerSecond(previous,p):null);
      rows.push({...p,railFixes:undefined,isBreak:reset || !rows.length});
    }
    previous=p;
    if(found && p.timestamp>b.timestamp+30000)break;
  }
  stream.finish();
  if(!found || index<=0 || rows[index-1].id!==a.id)throw Error("无法还原所选事件");
  return {...found,rows,speeds,index};
}
