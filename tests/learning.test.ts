import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {createApp} from "../server/app.ts";
import {available} from "../server/learning/worker.ts";
import {validateArchive} from "../server/learning/storage.ts";
import {currentImportance,explain,modelTrees,treeScore} from "../server/learning/predict.ts";
import {featureKeys,type TrainingRun} from "../src/learning.ts";
import type {Features,LabStatus,Sample,Tree} from "../src/learning.ts";
import {metrics} from "../src/utils/track.ts";
import {type JumpEndpoints} from "../src/travel.ts";
import type {Point} from "../src/shared.ts";
import {accuracyInterval,bothClasses,guidance,stability} from "../src/utils/learningReport.ts";
import type {Report} from "../src/learning.ts";

test("perfect tiny samples carry uncertainty and a one-class test is unscorable",()=>{
  const report:Report={count:9,tp:6,tn:3,fp:0,fn:0,accuracy:1,precision:1,recall:1,
    f1:1,ap:1,objective:1,distanceError:0,errors:[]};
  const [lo,hi]=accuracyInterval(report)!;
  assert.ok(lo<.71 && hi>.999);
  assert.ok(bothClasses(report));
  assert.equal(bothClasses({...report,tp:0,tn:9}),false);
  assert.equal(bothClasses({...report,tp:9,tn:0}),false);
  assert.equal(accuracyInterval({...report,count:0}),undefined);
  assert.deepEqual(stability([.5,1]),{mean:.75,sd:.25});
});

test("legacy indices keep their meaning and retired tree features have no contribution",()=>{
  const run={importance:Array.from({length:39},(_,i)=>i),trees:[[26,0,.5,-2,[30,10,.5,2,4]],[37,0,.5,1,-1]]} as TrainingRun;
  const values=currentImportance(run.importance);
  assert.equal(values.length,featureKeys.length);
  assert.equal(values[featureKeys.indexOf("speed")],30);
  assert.equal(values[featureKeys.indexOf("continuous")],38);
  const trees=modelTrees(run),f={speed:0} as Features;
  assert.equal(treeScore(trees,f),50);
  const result=explain(trees,f);
  assert.deepEqual(result.contributions.map(x=>x[0]),["speed"]);
  assert.equal(result.bias+result.contributions[0][1],0);
  assert.equal(run.importance.length,39);
});

test("tree contributions sum to the local log odds with repeated splits",()=>{
  const trees:Tree[]=[[0,10,.4,1,[1,7,.3,2,[0,20,.7,-2,3]]]];
  const features={v:50,d:12} as Features;
  const {bias,contributions}=explain(trees,features);
  assert.ok(Math.abs(bias+contributions.reduce((a,b)=>a+b[1],0)-3)<1e-10);
  assert.equal(treeScore(trees,features),95);
  assert.throws(()=>validateArchive({version:1,marks:[],runs:[{trees}]}));
});

async function service(){
  const dir=mkdtempSync(join(tmpdir(),"gis-lab-"));
  const app=createApp(dir);
  const srv=app.app.listen(0,"127.0.0.1");
  await once(srv,"listening");
  const info=srv.address();
  if(!info || typeof info==="string")throw Error();
  const url="http://127.0.0.1:"+info.port+"/api/";
  async function request(path:string,body?:unknown){
    const res=await fetch(url+path,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data=await res.json();
    if(!res.ok)throw Error(data.error);
    return data;
  }
  const close=()=>{srv.close();srv.closeAllConnections();app.close();rmSync(dir,{recursive:true,force:true})};
  function seed(){
    for(let i=0;i<20;i++){
      const name="Test"+i;
      for(const [j,x] of [1,6,206,210,215,1000,1003].entries()){
        const timestamp=1700000000000+i*60000+j*1000;
        app.store.poll([{name,x,y:55,z:15,world:"Paralon",timestamp,endTime:timestamp}]);
      }
    }
  }
  return {app,dir,request,close,seed};
}

const q="?teleportSpeed=60&threshold=60&displacement=1000&back=10";
test("sample speeds use the arriving raw leg, exclude stationary time and never span a gap",async t=>{
  const {app,request,close}=await service();
  t.after(close);
  const start=1700000000000;
  const point=(sec:number,x:number,y:number,until=sec,isBreak=false)=>app.store.poll([{
    name:"Steps",x,y,z:430,world:"Paralon",timestamp:start+sec*1000,endTime:start+until*1000,isBreak
  }]);
  point(0,2000,60,8);
  point(10,2003,64);
  point(11,2603,64);
  point(14,2903,65,14,true);
  point(14,2909,65);
  point(20,2915,65);
  const before=await request("players/Steps");
  const target=before.trajectory[2];
  const sample=await request("learning/example"+q+"&name=Steps&id="+target.id+"&time="+target.timestamp);
  assert.deepEqual(sample.speeds,[null,2.5,600,null,null,1]);
  assert.equal(sample.rows[3].isBreak,true);
  assert.equal(sample.rows.length,before.trajectory.length);
  assert.deepEqual(await request("players/Steps"),before);
});

test("normal and jump labels, undo, isolated backups and relinking after restore",async t=>{
  const {app,request,dir,close,seed}=await service();
  t.after(close);seed();
  const original=await request("players/Test1");
  const batch=await request("learning/batch"+q);
  assert.equal(batch.length,50);
  assert.equal(new Set(batch.map((s:{key:string})=>s.key)).size,50);
  const point=original.trajectory[1];
  const event={id:point.id,time:point.timestamp,name:"Test1"};
  const mark=await request("learning/label",{...event,tag:"move"});
  const change=await request("learning/label",{...event,tag:"jump"});
  assert.equal((await request("learning/label",{undo:change.undo})).tag,"move");
  assert.deepEqual((await request("learning")).counts,{move:1,jump:0,unsure:0});
  assert.ok(!(await request("learning/batch"+q)).some((s:{key:string})=>s.key===mark.key));
  assert.deepEqual(await request("players/Test1"),original);
  const full=await request("export/json");
  assert.equal(full.learning.marks.length,1);
  assert.equal((await request("export/json?player=Test1")).learning,undefined);
  const backup=await app.backups.save("auto");
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"backups","auto",backup),"utf8")).learning,full.learning);
  await assert.rejects(request("database/import",{...full,learning:{...full.learning,runs:[{}]}}));
  assert.equal((await request("learning")).counts.move,1);
  await request("database/import",full);
  const found=await request("learning/example"+q+"&key="+mark.key);
  assert.equal(found.sample.tag,"move");
  assert.notEqual(found.sample.id,point.id);
  assert.equal(found.features.d,5);
  await assert.rejects(request("learning/label",{...event,tag:"move"}));
});

test("reserve whole sessions, exclude uncertain and directed test labels, and guard against stale undo",async t=>{
  const {request,close,seed}=await service();
  t.after(close);seed();
  const batch:Sample[]=await request("learning/batch"+q);
  const blind=batch.filter(s=>s.reason==="随机盲测");
  assert.equal(blind.length,5);
  const manual=batch.filter(s=>!s.blind);
  const challenge=batch.filter(s=>s.blind==="challenge");
  assert.ok(challenge.length>0);
  assert.ok([...blind,...challenge].every(s=>manual.every(n=>n.name!==s.name || n.session!==s.session)));
  await request("learning/label",{...blind[0],tag:"jump",blind:true});
  await request("learning/label",{...blind[1],tag:"move",blind:false});
  await request("learning/label",{...manual[0],tag:"unsure"});
  const old=await request("learning/label",{...manual[1],tag:"move"});
  const modified=await request("learning/label",{...manual[1],tag:"jump"});
  await assert.rejects(request("learning/label",{undo:old.undo}),/标注已更新/);
  const state:LabStatus=await request("learning");
  assert.equal(state.holdout,1);
  assert.deepEqual(state.counts,{move:1,jump:2,unsure:1});
  assert.deepEqual(state.development,{move:0,jump:1});
  await request("learning/label",{undo:modified.undo});
  await request("learning/label",{undo:old.undo});
  assert.deepEqual((await request("learning")).development,{move:0,jump:0});
  await assert.rejects(request("learning/activate",{mode:"tree",id:"missing"}));
  assert.equal((await request("learning")).active,undefined);
});

test("cancel a local training job without publishing a partial model",{skip:!available(),timeout:30000},async t=>{
  const {request,close,seed}=await service();
  t.after(close);seed();
  const batch=await request("learning/batch"+q);
  for(const s of batch)await request("learning/label",{...s,tag:s.meters>=100?"jump":"move",blind:true});
  await request("learning/train"+q,{});
  await request("learning/cancel",{});
  let state:LabStatus;
  do{await delay(60);state=await request("learning")}while(state.job?.running);
  assert.equal(state.job?.message,"已取消训练");
  assert.equal(state.runs.length,0);
  assert.equal(state.active,undefined);
});

test("local training, comparison, explicit deployment, replay/statistics agreement and rollback", {skip:!available(),timeout:90000},async t=>{
  const {app,request,close,seed}=await service();
  t.after(close);seed();
  const visitor=app.visitor().listen(0,"127.0.0.1");
  await once(visitor,"listening");
  t.after(()=>{visitor.close();visitor.closeAllConnections()});
  const address=visitor.address();
  assert.ok(address && typeof address!=="string");
  const view=async(path:string)=>{
    const response=await fetch("http://127.0.0.1:"+address.port+"/api/"+path);
    assert.ok(response.ok);
    return response.json();
  };
  let version=(await view("public/status")).viewRevision;
  const before=await request("statistics"+q);
  for(let i=0;i<3;i++){
    const batch=await request("learning/batch"+q);
    for(const s of batch)await request("learning/label",{...s,tag:s.meters>=100?"jump":"move",blind:true});
  }
  await request("learning/train"+q,{});
  let state:LabStatus;
  do{await delay(200);state=await request("learning")}while(state.job?.running);
  assert.ok(!state.job?.error,state.job?.error);
  assert.equal(state.runs.length,1);
  const run=state.runs[0];
  assert.ok(run.results.tree.test.count>0);
  assert.equal(run.evaluation?.folds,5);
  assert.equal(run.train,run.results.tree.validation.count);
  assert.equal(run.train+run.results.tree.test.count+run.results.tree.challenge!.count,run.count);
  assert.ok(run.results.tree.challenge!.count>0);
  assert.equal(run.evaluation!.speed.threshold,60);
  for(const result of [...Object.values(run.results),run.evaluation!.speed]){
    assert.equal(result.foldScores!.length,5);
    assert.equal(result.validation.count,run.train);
    assert.equal(result.challenge!.count,state.blindCounts.challenge.move+state.blindCounts.challenge.jump);
    assert.equal(result.test.count,state.blindCounts.natural.move+state.blindCounts.natural.jump);
  }
  const distribution=await request("learning/compare?run="+run.id);
  assert.equal(distribution.total,120);
  assert.equal(distribution.models.speed.jumps,40);
  assert.equal(distribution.models.speed.excluded,(200+785)*20);
  assert.equal(distribution.meters,1002*20);
  await assert.rejects(request("learning/compare?run=absent"));
  assert.equal(state.active,undefined);
  for(const mode of ["tree","tuned"] as const){
    const id=run.id;
    await request("learning/activate",{id,mode});
    const active=(await request("status")).status.analysisModel;
    assert.equal(active.mode,mode);
    const filter=q.replace("threshold=60","threshold="+active.threshold)+"&model="+id+"."+mode;
    const records=await request("players/Test1"+filter);
    const stats=await request("statistics"+filter);
    const replay=metrics(records.trajectory,{threshold:active.threshold,speed:60});
    assert.equal(replay.dist,stats.players.find((p:{name:string})=>p.name==="Test1").totalDistanceTraveled);
    const status=await view("public/status");
    assert.notEqual(status.viewRevision,version);
    version=status.viewRevision;
    assert.ok(!JSON.stringify(status).includes(id));
    assert.equal(status.jumpThreshold,active.threshold);
    const shared=await view("players/Test1");
    assert.ok(shared.trajectory.every((p:Point)=>!p.analysis));
    assert.deepEqual(shared.trajectory.map((p:Point)=>p.jump),
      records.trajectory.map(({analysis:d}:Point)=>d && d.score>=active.threshold?{kind:d.kind,score:d.score,...(d.route?{route:d.route}:{})}:undefined));
    assert.deepEqual(shared.trajectory.map((p:Point)=>!!p.isTeleport),
      records.trajectory.map((p:Point)=>!!p.analysis && p.analysis.score>=active.threshold));
    assert.deepEqual(shared.sessions,records.sessions);
    assert.deepEqual(await view("statistics"),stats);
    assert.equal(records.trajectory[2].analysis.prediction.mode,mode);
    const groups:JumpEndpoints[]=await request("heatmap/teleports"+filter);
    const rows:Point[]=records.trajectory;
    const points=rows.flatMap((p,i)=>p.analysis && p.analysis.score>=active.threshold?
      [rows[i-1].x,rows[i-1].z,p.x,p.z]:[]);
    assert.deepEqual(groups.find(g=>g.name==="Test1")?.points??[],points);
    const ordinary=records.trajectory[1];
    const sample=await request("learning/example"+filter+"&name=Test1&id="+ordinary.id+"&time="+ordinary.timestamp);
    assert.equal(sample.detail.prediction.mode,mode);
    if(mode==="tree"){
      assert.equal(records.trajectory[2].analysis.prediction.contributions,undefined);
      const jump=records.trajectory[2];
      const details=await request("learning/example"+filter+"&name=Test1&id="+jump.id+"&time="+jump.timestamp);
      assert.ok(details.detail.prediction.contributions.length);
      assert.equal(details.detail.score,jump.analysis.score);
      const {bias,contributions}=sample.detail.prediction;
      const sum=contributions.reduce((a:number,b:[string,number])=>a+b[1],bias);
      assert.equal(Math.round(100/(1+Math.exp(-sum))),sample.detail.score);
    }else assert.equal(sample.detail.prediction.references.velocity,run.tuning.velocity);
  }
  const saved=await request("export/json");
  const invalid=structuredClone(saved.learning);
  invalid.runs[0].results.manual.foldScores.pop();
  assert.throws(()=>validateArchive(invalid));
  const legacy=structuredClone(saved.learning);
  delete legacy.runs[0].evaluation;
  for(const key of ["manual","tree","tuned"]){
    for(const field of ["foldScores","hard","challenge"])delete legacy.runs[0].results[key][field];
  }
  assert.match(guidance(validateArchive(legacy).runs[0]),/旧版/);
  await request("learning/activate",{mode:"manual"});
  assert.deepEqual(await request("statistics"+q),before);
  await request("database/import",saved);
  assert.equal((await request("learning")).active.id,run.id);
  const older={...saved};
  delete older.learning;
  await request("database/import",older);
  const historical=await request("learning");
  assert.equal(historical.active,undefined);
  assert.equal(historical.runs[0].id,run.id);
  await request("learning/activate",{id:run.id,mode:"tree"});
  assert.equal((await request("learning")).active.mode,"tree");
});
