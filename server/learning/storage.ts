import {existsSync} from "node:fs";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {featureKeys,modes,weights,type Active,type Summary,type TrainingRun,type Tree} from "../../src/learning.ts";
import type {Store} from "../store.ts";
import {number,time,object} from "../validation.ts";
import type {Mark} from "./samples.ts";
import {currentImportance,legacyWidth,type Deployed} from "./predict.ts";

function check(ok:unknown):asserts ok{
  if(!ok)throw Error("标注或模型数据无效，未应用更改");
}
const key=(x:unknown)=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x);
function tree(x:Tree,width:number,depth=0){
  if(typeof x==="number"){number(x,-1000,1000);return}
  check(depth<4 && Array.isArray(x) && x.length===5);
  number(x[0],0,width-1,true);number(x[1],-1e18,1e18);number(x[2],0,1);
  tree(x[3],width,depth+1);tree(x[4],width,depth+1);
}

// Only bounded, declarative numeric trees can be loaded. Never import pickle,
// executables, filenames, or shell arguments from a backup.
export function validateRun(input:unknown):TrainingRun{
  const r=object(input) as unknown as TrainingRun;
  check(typeof r.id==="string" && /^[a-f0-9-]{36}$/.test(r.id) && Object.hasOwn(modes,r.winner));
  time(r.date);
  for(const n of [r.train,r.count,r.groups,r.missing])number(n,0,1e8,true);
  check(Array.isArray(r.trees) && r.trees.length>0 && r.trees.length<=64);
  check(Array.isArray(r.importance) && [legacyWidth,featureKeys.length].includes(r.importance.length));
  for(const value of r.trees)tree(value,r.importance.length);
  for(const n of r.importance)number(n,0,1e20);
  const p=r.profile,t=r.tuning;
  number(p.speed,.01,3e7);number(p.back);number(p.threshold,30,80,true);
  number(p.radius,0,3e7);check(typeof p.zones==="boolean");
  if(p.displacement!==null)number(p.displacement);
  for(const v of Object.keys(weights) as (keyof typeof weights)[])number(t[v],0,3);
  number(t.velocity,.001,1e8);number(t.radius,0,p.radius);number(t.halfLife,1,1e6);
  if(t.distance!==null)number(t.distance,0,3e16);
  const cv=r.evaluation;
  if(cv!==undefined){
    check(cv && cv.speed);
    number(cv.folds,2,5,true);
    check(cv.speed.threshold===p.speed);
  }
  for(const mode of ["manual","tuned","tree","speed"] as const){
    if(mode==="speed" && !cv)continue;
    const res=mode==="speed"?cv!.speed:r.results[mode];
    if(mode!=="speed")number(res.threshold,30,80,true);
    const reports=[res.validation,res.test];
    if(cv){
      check(res.hard && res.challenge && Array.isArray(res.foldScores) && res.foldScores.length===cv.folds);
      for(const value of res.foldScores)number(value,0,1.000001);
      check(res.validation.count===r.train && res.hard.count<=r.train &&
        r.train+res.test.count+res.challenge.count===r.count);
      reports.push(res.hard,res.challenge);
    }
    for(const m of reports){
      for(const n of [m.count,m.tp,m.tn,m.fp,m.fn])number(n,0,1e8,true);
      check(m.count===m.tp+m.tn+m.fp+m.fn);
      for(const n of [m.accuracy,m.precision,m.recall,m.f1,m.distanceError,m.objective])number(n,0,1.000001);
      if(m.ap!==null)number(m.ap,0,1.000001);
      check(Array.isArray(m.errors) && m.errors.length<=100);
      for(const e of m.errors){check(key(e.key));number(e.score,0,100,true);number(e.label,0,1,true)}
    }
  }
  return r;
}

type Archive={version:1;marks:Mark[];runs:TrainingRun[];active?:{id:string;mode:Active["mode"]}};
export function validateArchive(raw:unknown){
  const archive=object(raw) as unknown as Archive;
  check(archive.version===1 && Array.isArray(archive.marks) && Array.isArray(archive.runs));
  const keys=new Set<string>();
  for(const m of archive.marks){
    check(key(m.key) && !keys.has(m.key) && ["move","jump","unsure"].includes(m.tag) && typeof m.test==="boolean");
    if(m.challenge!==undefined)check(typeof m.challenge==="boolean" && (!m.challenge || m.test));
    if(m.reviewOnly!==undefined)check(typeof m.reviewOnly==="boolean" && !(m.reviewOnly && m.test));
    time(m.time);time(m.updated);keys.add(m.key);
  }
  const ids=new Set<string>();
  for(const run of archive.runs){
    validateRun(run);
    check(!ids.has(run.id));ids.add(run.id);
  }
  if(archive.active)check(ids.has(archive.active.id) && ["tree","tuned"].includes(archive.active.mode));
  return archive;
}

export class Library{
  private store:Store;
  private path:string;
  private opened=false;
  private undo=new Map<string,{key:string;before?:Mark;after?:Mark}>();
  marks=new Map<string,Mark>();
  runs:TrainingRun[]=[];
  deployed?:Deployed;
  constructor(store:Store,dir:string){
    this.store=store;this.path=join(dir,"learning.sqlite");
    if(existsSync(this.path)){this.open();this.reload()}
  }
  open(){
    if(this.opened)return;
    const db=this.store.db;
    db.prepare("ATTACH DATABASE ? AS learning").run(this.path);
    db.exec(`CREATE TABLE IF NOT EXISTS learning.labels(k TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning.models(id TEXT PRIMARY KEY,json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning.choice(singleton INTEGER PRIMARY KEY, json TEXT)`);
    this.opened=true;
  }
  reload(){
    if(!this.opened)return;
    const rows=(table:string)=>this.store.db.prepare("SELECT json FROM learning."+table).all().map(row=>JSON.parse(String(row.json)));
    const data=validateArchive({version:1,marks:rows("labels"),runs:rows("models"),active:rows("choice")[0]});
    this.marks=new Map(data.marks.map(m=>[m.key,m]));
    this.runs=data.runs.sort((a,b)=>b.date-a.date);
    const run=this.runs.find(r=>r.id===data.active?.id);
    this.deployed=run && data.active?{run,mode:data.active.mode}:undefined;
    this.undo.clear();
  }
  get active():Active|undefined{
    if(!this.deployed)return;
    const {mode,run}=this.deployed;
    return {mode,id:run.id,threshold:run.results[mode].threshold,profile:run.profile};
  }
  summaries():Summary[]{return this.runs.map(({trees,importance,...rest})=>({...rest,importance:currentImportance(importance)}))}
  archive():Archive|undefined{
    if(!this.marks.size && !this.runs.length)return;
    return {version:1,marks:[...this.marks.values()],runs:this.runs.slice(),
      active:this.deployed?{id:this.deployed.run.id,mode:this.deployed.mode}:undefined};
  }
  // Called inside the existing restore transaction, including the sidecar.
  restore(data:Archive){
    const db=this.store.db;
    db.exec("DELETE FROM learning.labels; DELETE FROM learning.models; DELETE FROM learning.choice");
    const insert=db.prepare("INSERT INTO learning.labels VALUES(?,?)");
    for(const m of data.marks)insert.run(m.key,JSON.stringify(m));
    const add=db.prepare("INSERT INTO learning.models VALUES(?,?)");
    for(const run of data.runs)add.run(run.id,JSON.stringify(run));
    if(data.active)db.prepare("INSERT INTO learning.choice VALUES(1,?)").run(JSON.stringify(data.active));
  }
  private put(k:string,m?:Mark){
    this.open();
    if(m){
      this.store.sql("INSERT OR REPLACE INTO learning.labels VALUES(?,?)").run(k,JSON.stringify(m));
      this.marks.set(k,m);
    }else{
      this.store.sql("DELETE FROM learning.labels WHERE k=?").run(k);
      this.marks.delete(k);
    }
  }
  edit(k:string,m?:Mark){
    const before=this.marks.get(k),token=randomUUID();
    this.put(k,m);this.undo.set(token,{key:k,before,after:m});
    if(this.undo.size>200)this.undo.delete(this.undo.keys().next().value!);
    return token;
  }
  revert(token:string){
    const op=this.undo.get(token);
    if(!op || this.marks.get(op.key)!==op.after)throw Error("标注已更新，请从标注记录中重新选择");
    this.put(op.key,op.before);this.undo.delete(token);
    return {key:op.key,tag:op.before?.tag};
  }
  add(run:TrainingRun){
    this.open();validateRun(run);
    this.store.sql("INSERT INTO learning.models VALUES(?,?)").run(run.id,JSON.stringify(run));
    this.runs.unshift(run);
  }
  activate(id:string,mode:string){
    if(mode==="manual"){
      if(this.opened)this.store.sql("DELETE FROM learning.choice").run();
      this.deployed=undefined;return;
    }
    const run=this.runs.find(r=>r.id===id);
    if(!run || (mode!=="tuned" && mode!=="tree"))throw Error("无法找到该模型");
    this.store.sql("INSERT OR REPLACE INTO learning.choice VALUES(1,?)").run(JSON.stringify({id,mode}));
    this.deployed={run,mode};
  }
}
