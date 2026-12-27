import type {Express,Request,RequestHandler,Response} from "express";
import type {AnalysisRule} from "../../src/travel.ts";
import type {LabStatus,Profile,Target,TrainingRun} from "../../src/learning.ts";
import type {Store} from "../store.ts";
import {label,number,time} from "../validation.ts";
import {Library} from "./storage.ts";
import {available,train} from "./worker.ts";
import {candidates,collect,distribution,example,identity,lookup} from "./samples.ts";

type Query=(q:Request["query"])=>AnalysisRule|undefined;
type Route=(fn:(req:Request,res:Response)=>unknown)=>RequestHandler;
function target(data:Request["query"]):Target|string{
  if(typeof data.key==="string" && !data.id)return data.key;
  return {id:number(Number(data.id),1,Number.MAX_SAFE_INTEGER,true),time:time(Number(data.time)),name:label(data.name)};
}

export function registerLearning(app:Express,route:Route,store:Store,file:string,library:Library,read:Query){
  let job:LabStatus["job"],worker:AbortController|undefined;
  const scans=new Set<AbortController>();
  const blind=new Map<string,"natural"|"challenge">();
  const analysis=(req:Request)=>{
    const rule=read(req.query);
    if(!rule)throw Error("请先设置判定参数");
    return rule;
  };
  // Use the fitted reference values for comparing a saved run, independently of
  // the current viewer's sensitivity and the model currently in service.
  const forRun=(req:Request,run:TrainingRun)=>{
    const p=run.profile;
    return read({teleportSpeed:String(p.speed),threshold:String(p.threshold),
      displacement:p.displacement===null?undefined:String(p.displacement),
      zones:p.zones?"1":undefined,back:String(p.back),railId:req.query.railId,
      gateRadius:req.query.gateId?String(p.radius):undefined,gateId:req.query.gateId})!;
  };
  app.get("/api/learning",route((_,res)=>{
    const counts={move:0,jump:0,unsure:0};
    const development={move:0,jump:0};
    const blindCounts={natural:{move:0,jump:0},challenge:{move:0,jump:0}};
    let holdout=0;
    for(const mark of library.marks.values()){
      counts[mark.tag]++;
      if(mark.tag==="unsure" || mark.reviewOnly)continue;
      if(mark.test){holdout++;blindCounts[mark.challenge?"challenge":"natural"][mark.tag]++}
      else development[mark.tag]++;
    }
    res.json({counts,development,holdout,blindCounts,active:library.active,job,runs:library.summaries(),available:available()} satisfies LabStatus);
  }));
  app.get("/api/learning/history",route((req,res)=>{
    const offset=number(Number(req.query.offset??0),0,1e9,true);
    const list=[...library.marks.values()].sort((a,b)=>b.updated-a.updated);
    res.json({total:list.length,items:list.slice(offset,offset+50)});
  }));
  app.get(["/api/learning/batch","/api/learning/compare"],route(async(req,res)=>{
    if(scans.size>=2)throw Error("正在筛选样本，请稍后重试");
    const ctrl=new AbortController();
    scans.add(ctrl);res.once("close",()=>ctrl.abort());
    try{
      const run=req.query.run?library.runs.find(r=>r.id===req.query.run):library.runs[0];
      if(req.query.run && !run)throw Error("找不到这次训练记录，请刷新后再试");
      if(req.path.endsWith("/compare")){
        if(!run)throw Error("请先完成训练");
        const report=await distribution(file,forRun(req,run),library.marks,ctrl.signal,run);
        if(!ctrl.signal.aborted)res.json(report);
        return;
      }
      const exclude=new Set(String(req.query.skip??"").split(","));
      const batch=await candidates(file,run?forRun(req,run):analysis(req),library.marks,ctrl.signal,run,exclude);
      for(const s of batch)if(s.blind)blind.set(s.key,s.blind);
      while(blind.size>1000)blind.delete(blind.keys().next().value!);
      if(!ctrl.signal.aborted)res.json(batch);
    }finally{scans.delete(ctrl)}
  }));
  app.get("/api/learning/example",route((req,res)=>{
    const pair=lookup(store,target(req.query),library.marks);
    res.json(example(store,pair,analysis(req),library.marks));
  }));
  app.post("/api/learning/label",route((req,res)=>{
    const body=req.body;
    if(body.undo)return res.json(library.revert(label(body.undo)));
    if(!["jump","move","unsure",null].includes(body.tag))throw Error("请选择标注结果");
    if(body.tag===null && typeof body.key==="string" && library.marks.has(body.key)){
      return res.json({undo:library.edit(body.key),key:body.key});
    }
    const pair=lookup(store,target(body),library.marks);
    const {key,time,reserved}=identity(pair);
    if(body.key && body.key!==key)throw Error("轨迹已改变，请重新选择");
    const prev=library.marks.get(key);
    const test=prev?.test??(reserved && blind.has(key) && body.blind===true);
    const challenge=test && (prev?!!prev.challenge:blind.get(key)==="challenge");
    const reviewOnly=reserved && !test;
    const undo=library.edit(key,body.tag===null?undefined:{key,time,tag:body.tag,test,challenge,reviewOnly,updated:Date.now()});
    res.json({undo,key,test,reviewOnly});
  }));
  app.post("/api/learning/train",route((req,res)=>{
    if(worker)throw Error("已有训练任务");
    if(!available())throw Error("服务器未安装训练环境");
    const rule=analysis(req);
    const profile:Profile={speed:rule.speed,threshold:rule.threshold,radius:rule.radius??0,back:rule.back??0,
      displacement:Number.isFinite(rule.displacement)?rule.displacement!:null,zones:!!rule.zones};
    const marks=new Map(library.marks);
    const ctrl=worker=new AbortController();
    const update=(progress:number,message:string)=>{job={progress,message,running:true}};
    update(4,"正在读取连续轨迹与人工标注");
    res.json(job);
    void (async()=>{
      try{
        const {rows,missing}=await collect(file,rule,marks,ctrl.signal);
        update(14,"正在校验样本并按会话划分");
        const result=await train(rows,profile,missing,ctrl.signal,update);
        ctrl.signal.throwIfAborted();
        if(library.marks.size!==marks.size || [...marks].some(([k,m])=>library.marks.get(k)!==m))
          throw Error("标注在训练过程中发生变化，请重新训练。");
        library.add(result);
        job={progress:100,message:"训练完成，等待你选择是否启用。",running:false};
      }catch(e){
        job={progress:0,running:false,message:ctrl.signal.aborted?"已取消训练":"训练未完成",
          error:ctrl.signal.aborted?undefined:e instanceof Error?e.message:"未知错误"};
      }finally{worker=undefined}
    })();
  }));
  app.post("/api/learning/cancel",route((_,res)=>{worker?.abort();res.json({ok:true})}));
  app.post("/api/learning/activate",route((req,res)=>{
    library.activate(String(req.body.id),String(req.body.mode));
    res.json({active:library.active});
  }));
  return ()=>{worker?.abort();for(const ctrl of scans)ctrl.abort();blind.clear()};
}
