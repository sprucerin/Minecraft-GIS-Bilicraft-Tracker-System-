import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {once} from "node:events";
import {statisticsQueue,type StatisticsJob} from "../server/statisticsQueue.ts";
import {createApp} from "../server/app.ts";
import {requireRestorable,snapshot,restore} from "../server/backup.ts";
import {selection} from "../server/exportSelection.ts";
import {positionAlerts,setRules,deleteAlert} from "../server/positionAlerts.ts";
import {serverActivity,personalActivity} from "../server/activity.ts";
import {weekly} from "../src/utils/weekly.ts";
import {statistics,trajectory,heatmap} from "../server/queries.ts";
import {railStats,teleportStats} from "../server/travelStats.ts";
import {heatFeed} from "../server/heatFeed.ts";
import {decodeFeed} from "../src/heatFeed.ts";
import {importLimitBytes} from "../src/shared.ts";
import {candidates} from "../server/learning/samples.ts";

const t=1700000000000,world="Paralon",rule={speed:60,threshold:60};
const point=(dt:number,x=100,name="A")=>({name,world,x,y:64,z:100,timestamp:t+dt,endTime:t+dt});
const train=(x:number,speedKph=72,trainId="T")=>[{trainId,world,head:{x,z:100},speedKph,passengers:[{name:"A"}]}];
const query=(a:number,b:number)=>({timeRange:"custom",customStartTime:String(t+a),customEndTime:String(t+b)});

function fixture(ctx:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"mgis-regression-"));
  const app=createApp(dir),file=join(dir,"tracker.sqlite");
  ctx.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})});
  async function archive(q={}){
    let text="";
    for await(const chunk of snapshot(file,false,selection(q)))text+=chunk;
    return JSON.parse(text);
  }
  async function serve(visitor=false){
    const server=(visitor?app.visitor():app.app).listen(0,"127.0.0.1");
    await once(server,"listening");
    ctx.after(()=>{server.close();server.closeAllConnections()});
    const addr=server.address();
    assert.ok(addr && typeof addr==="object");
    return (path:string,body?:unknown)=>fetch("http://127.0.0.1:"+addr.port+"/api/"+path,
      body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  }
  return {...app,dir,file,archive,serve,rides:app.poller.rides};
}

test("scheduled backup handles both directory failure and an unwritable error log",async ctx=>{
  for(const denySQL of [false,true]){
    const {dir,backups,store:s}=fixture(ctx);
    s.poll([point(0)]);
    backups.start=Date.now()-2*86400000;
    if(denySQL)s.db.exec("PRAGMA query_only=ON");
    else writeFileSync(join(dir,"backups"),"occupied");
    try{
      await backups.automatic();
      assert.equal(backups.running,false);
      assert.match(backups.warning!,denySQL?/备份信息未能保存/:/自动备份失败/);
      if(denySQL){
        const files=await backups.automaticFiles();
        assert.equal(files.length,1);
        assert.equal(JSON.parse(readFileSync(join(dir,"backups","auto",files[0]),"utf8")).trajectories.A.length,1);
        await backups.automatic();
        assert.deepEqual(await backups.automaticFiles(),files);
      }
    }finally{s.db.exec("PRAGMA query_only=OFF")}
    s.set("probe",1);
    assert.equal(s.get("probe",0),1);
  }
});

test("protection backups respect the exact JSON upload limit",()=>{
  assert.equal(importLimitBytes,512*1024*1024);
  requireRestorable(importLimitBytes-1);
  requireRestorable(importLimitBytes);
  assert.throws(()=>requireRestorable(importLimitBytes+1),{status:409,message:/原记录已保留/});
});

test("failed ride closure or backup metadata releases maintenance and restarts polling once",async ctx=>{
  for(const riding of [true,false]){
    const {store:s,serve,rides,poller}=fixture(ctx),request=await serve();
    s.poll([point(0)]);
    if(riding)rides.observe(train(120),t+1000);
    const start=ctx.mock.method(poller,"start");
    s.db.exec("PRAGMA query_only=ON");
    try{
      const response=await request("clear",{});
      assert.ok(!response.ok);
      assert.match(await response.text(),riding?/readonly/:/备份信息未能保存/);
    }finally{s.db.exec("PRAGMA query_only=OFF")}
    assert.equal(start.mock.callCount(),1);
    assert.equal(s.pointCount,1);
    assert.equal((await request("settings",{minMovementThreshold:3})).status,200);
    assert.equal(s.cfg.minMovementThreshold,3);
  }
});

test("concurrent drafts merge independent keys and reject stale edits before rotation",async ctx=>{
  const {store:s,serve,backups}=fixture(ctx),request=await serve();
  s.configure({...s.cfg,autoBackupSlots:1});
  s.poll([point(0)]);
  const old=s.cfg,base={generation:s.generation,revision:s.settingsRevision,values:old};
  assert.ok((await request("settings",{autoBackupSlots:3})).ok);
  for(let i=0;i<3;i++)await backups.save("auto");
  const files=await backups.automaticFiles();
  assert.equal(files.length,3);
  assert.ok((await request("settings",{base,pollIntervalSec:11})).ok);
  for(const body of [old,{base,autoBackupSlots:2},{base:{...base,generation:0},pollIntervalSec:12}]){
    assert.equal((await request("settings",body)).status,409);
  }
  assert.deepEqual([s.cfg.pollIntervalSec,s.cfg.autoBackupSlots],[11,3]);
  assert.deepEqual(await backups.automaticFiles(),files);
});

test("an alert cannot be deleted against superseded limits even with the same snapshot",async ctx=>{
  const {store:s}=fixture(ctx);
  s.poll([point(0,120)]);
  const w={minX:0,maxX:110,minZ:0,maxZ:200,enabled:true};
  const limits=setRules(s,{Paralon:w,HyperionVoid:{...w,enabled:false}});
  const req={snapshotId:s.snapshotId,point:(await positionAlerts(s,{limits})).rows[0],limits};
  const updated=setRules(s,{...limits,Paralon:{...w,maxX:130}});
  assert.equal((await positionAlerts(s,{limits:updated})).rows.length,0);
  assert.equal(s.snapshotId,req.snapshotId);
  assert.throws(()=>deleteAlert(s,req),{status:409});
  assert.equal(s.pointCount,1);
});

test("delete and case-insensitive block invalidate public events while preserving unrelated history",async ctx=>{
  for(const mode of ["delete","block"] as const){
    const {store:s,serve}=fixture(ctx),request=await serve(true);
    s.poll([point(0),point(0,130,"B")]);s.poll([]);
    const revision=s.publicEventsRevision;
    const before=await (await request("events")).json();
    assert.equal(before.events.length,4);
    s.remove(mode==="block"?"a":"A",mode);
    assert.ok(s.publicEventsRevision>revision);
    const {events}=await (await request("events")).json();
    assert.deepEqual(events.map((e:{playerName:string})=>e.playerName),["B","B"]);
    assert.ok(s.sql("SELECT 1 FROM events WHERE json_extract(json,'$.type')='system'").get());
  }
});

test("legacy two-column session entries work for admin, visitor, statistics worker and backups without changing the source",async ctx=>{
  const {store:s,serve,archive}=fixture(ctx);
  s.db.exec("ALTER TABLE session_entries DROP COLUMN arrival");
  s.poll([point(0)]);
  s.poll([point(10000,120)]);
  s.poll([]);
  const before=s.sql("SELECT total_changes() n").get();
  const columns=()=>s.sql("PRAGMA table_info(session_entries)").all().map(row=>row.name);
  const admin=await serve(),visitor=await serve(true);
  for(const [request,size] of [[admin,2],[visitor,25000]] as const){
    // Both the main connection and the independent read-only worker must work.
    s.pointCount=size;
    for(const path of ["players/A?sync=1","statistics/replay","statistics","statistics/activity?timeZone=Europe%2FBerlin","statistics/teleports"]){
      const response=await request(path);
      const data=await response.json();
      assert.equal(response.status,200,path+" "+data.error);
      if(path.startsWith("players/"))assert.equal(data.sessions[0].distance,20);
      if(path==="statistics")assert.equal(data.players[0].totalDistanceTraveled,20);
      if(path==="statistics/replay")assert.deepEqual(data.distances,[["A",20]]);
    }
  }
  s.pointCount=2;
  assert.equal((await archive()).sessions[0].distance,20);
  const clipped=await archive(query(2000,10000));
  assert.equal(clipped.sessions[0].entryAt,t+10000);
  assert.equal(clipped.sessions[0].entryMeters,20);
  assert.deepEqual(columns(),["sessionId","meters"]);
  assert.deepEqual(s.sql("SELECT total_changes() n").get(),before);
  // Schema changes for a new timestamped import must roll back with it.
  assert.throws(()=>restore(s,clipped,()=>{throw Error("cancel")}),/cancel/);
  assert.deepEqual(columns(),["sessionId","meters"]);
  assert.equal(trajectory(s,"A",{},rule).sessions[0].distance,20);
  restore(s,clipped);
  assert.equal(trajectory(s,"A",query(2000,9999),rule).sessions[0].distance,0);
  assert.equal(trajectory(s,"A",query(2000,10000),rule).sessions[0].distance,20);
  assert.equal((await archive()).sessions[0].entryAt,t+10000);
});

test("old clipped entries retain their distance, including when exported and restored again",async ctx=>{
  const source=fixture(ctx),copy=fixture(ctx);
  source.store.poll([point(0)]);
  source.store.poll([point(10000,120)]);
  source.store.poll([]);
  restore(copy.store,await source.archive(query(2000,10000)));
  copy.store.db.exec("ALTER TABLE session_entries DROP COLUMN arrival");
  const legacy=await copy.archive();
  assert.equal(legacy.sessions[0].entryMeters,20);
  assert.equal(legacy.sessions[0].entryAt,t+10000);
  assert.equal(trajectory(copy.store,"A",query(2000,9999),rule).sessions[0].distance,0);
  restore(source.store,legacy);
  assert.equal(trajectory(source.store,"A",{},rule).sessions[0].distance,20);
  const bounds={minX:0,maxX:110,minZ:0,maxZ:200,enabled:true};
  const limits=setRules(copy.store,{Paralon:bounds,HyperionVoid:{...bounds,enabled:false}});
  const [alert]=(await positionAlerts(copy.store,{limits})).rows;
  deleteAlert(copy.store,{snapshotId:copy.store.snapshotId,point:alert,limits});
  assert.equal(copy.store.find("A")!.totalDistanceTraveled,0);
  assert.equal(copy.store.sql("SELECT count(*) n FROM session_entries").get()!.n,0);
});

test("clipped idle and arrival mileage survive a filtered restore and a second full restore",async ctx=>{
  const source=fixture(ctx),copy=fixture(ctx),again=fixture(ctx);
  for(let i=0;i<=12;i++)source.store.poll([point(i*10000),point(i*10000,100+20*i,"B")]);
  source.store.poll([]);
  for(const [a,b,meters] of [[29999,60000,80],[30000,60000,80],[30001,60000,60],[0,120000,240]]){
    const q=query(a,b);
    restore(copy.store,await source.archive(q));
    restore(again.store,await copy.archive());
    for(const {store:s,file} of [source,copy,again]){
      assert.equal(personalActivity(s,"A",t+a,t+b,"UTC").activity.days[0].activeMs,0);
      assert.equal(trajectory(s,"A",q).trajectory[0].isAfk,true);
      assert.equal(heatmap(s,{...q,players:"A"}).count,0);
      assert.equal(heatmap(s,{...q,players:"A",excludeAfk:"false"}).count,1);
      const packet=await heatFeed(file,s,{world,...q},new AbortController().signal);
      assert.deepEqual(decodeFeed(Uint8Array.from(packet).buffer).header.names,["B"]);
      assert.equal(trajectory(s,"B",q,rule).sessions[0].distance,meters);
      assert.equal(serverActivity(s,t+a,t+b,"UTC",rule).days[0].distance,meters);
      if(a===30000 || a===29999){
        assert.equal(trajectory(s,"B",query(30001,b),rule).sessions[0].distance,60);
        assert.equal(trajectory(s,"B",query(30000,50000),rule).sessions[0].distance,60);
      }
    }
  }
  const invalid=await source.archive(query(30000,60000));
  invalid.sessions[0].entryMeters=1e6;
  assert.throws(()=>restore(copy.store,invalid));
  assert.equal(copy.store.pointCount,source.store.pointCount);
});

test("in-window rail fixes retain their own anchor without a fabricated position or game session",async ctx=>{
  for(const nextPoll of [true,false]){
    const source=fixture(ctx),copy=fixture(ctx),again=fixture(ctx);
    source.store.poll([point(0)]);
    source.rides.observe(train(120),t+1000);
    source.rides.observe(train(160),t+3000);
    source.rides.observe([],t+4000);
    if(nextPoll)source.store.poll([{...point(10000,300),y:94}]);
    source.store.poll([]);
    const q=query(1000,3000),data=await source.archive(q);
    assert.deepEqual(data.trajectories.A,[]);
    assert.equal(data.stats.A.pointsCount,0);
    if(!nextPoll)assert.deepEqual(data.sessions,[]);
    restore(copy.store,data);
    restore(again.store,await copy.archive());
    const expected={count:1,meters:40,ms:2000};
    for(const {store:s} of [source,copy,again]){
      assert.deepEqual(railStats(s,t+1000,t+3000).total,expected);
      const path=trajectory(s,"A",{...q,sync:"1"}).trajectory;
      assert.equal(path.length,1);
      assert.equal(path[0].railOnly,true);
      assert.deepEqual(path[0].railFixes!.map(f=>f.x),[120,160]);
      assert.equal(heatmap(s,q).count,0);
    }
    restore(again.store,await copy.archive(q));
    assert.deepEqual(railStats(again.store,t,t+10000).total,expected);
    if(nextPoll){
      restore(copy.store,await source.archive(query(1000,10000)));
      assert.deepEqual(railStats(copy.store,t+1000,t+10000).total,railStats(source.store,t+1000,t+10000).total);
    }
  }
});

test("between-sample passenger legs are reclassified on a warm cache and omitted from training",async ctx=>{
  for(const mode of ["same","extra","switch","left"]){
    const {store:s,rides,file}=fixture(ctx);
    s.configure({...s.cfg,pollIntervalSec:1});
    for(let i=0;i<=4;i++){
      s.poll([point(i*1000,100+250*i)]);
      if(i===0)rides.observe(train(325,900),t+900);
      if(i===1 && mode==="left")rides.observe([],t+1100);
      if(i===2 && mode==="extra")rides.observe(train(625,900),t+2100);
      if(i===3){
        if(mode==="same")assert.ok(teleportStats(s,t,t+3000,rule).total.count>0);
        const version=s.playersRevision;
        rides.observe(train(875,900,mode==="switch"?"U":"T"),t+3100);
        if(mode==="same"){
          assert.ok(s.playersRevision>version);
          assert.equal(teleportStats(s,t,t+3000,rule).total.count,0);
        }
      }
    }
    if(mode==="switch" || mode==="left"){
      assert.ok(teleportStats(s,t,t+4000,rule).total.count>0);
    }else{
      assert.deepEqual(railStats(s,t,t+4000).total,{count:1,meters:550,ms:2200});
      assert.equal(teleportStats(s,t,t+4000,rule).total.count,0);
      assert.equal(trajectory(s,"A",{},rule).sessions[0].distance,1000);
      assert.deepEqual(await candidates(file,rule,new Map(),new AbortController().signal,undefined,new Set()),[]);
    }
  }
});

test("activity clamps live presence to now even in a future-ended custom window",ctx=>{
  const {store:s}=fixture(ctx);
  const now=Date.now();
  for(let i=6;i>=0;i--)s.poll([point(now-t-i*10000)]);
  for(const stale of [false,true]){
    s.sourceStale=stale;
    const q=serverActivity(s,now-60000,now+6*3600000,"UTC");
    assert.ok(q.to<=Date.now());
    assert.ok(q.presence.every(p=>p[0]<=q.to));
    assert.ok(weekly(q.timeline,q.from,q.to,"UTC").filter(x=>x!=null).length<=2);
    assert.equal(q.days.reduce((n,d)=>n+d.onlineMs,0),60000);
    const future=serverActivity(s,now+3600000,now+7200000,"UTC");
    assert.deepEqual(future.presence,[]);
    assert.deepEqual(future.timeline,[]);
    assert.deepEqual(future.days,[]);
  }
});

test("restored blacklist filters rankings, CSV and server totals without deleting historical details",async ctx=>{
  const {store:s,archive,serve}=fixture(ctx);
  s.poll([point(0),point(0,200,"B")]);s.poll([point(10000),point(10000,210,"B")]);s.poll([]);
  const data=await archive();data.settings.blacklist=["a"];restore(s,data);
  assert.deepEqual(statistics(s,{},rule).players.map(p=>p.name),["B"]);
  assert.equal(serverActivity(s,0,Number.MAX_SAFE_INTEGER,"UTC",rule).days[0].onlineMs,10000);
  const visitor=await serve(true),admin=await serve();
  assert.equal((await (await visitor("statistics?roster=1")).json()).players.length,2);
  assert.equal((await (await visitor("statistics")).json()).players.length,1);
  const csv=await (await admin("export/leaderboards/csv")).text();
  assert.ok(csv.includes('"B"') && !csv.includes('"A"'));
});

test("large-store read worker serves consistent, audience-specific results and remains usable after a bad query",async ctx=>{
  const {store:s,serve}=fixture(ctx);
  s.configure({...s.cfg,maxHistoryPointsPerPlayer:50000});
  s.poll([point(0)]);
  s.tx(()=>{
    s.sql(`INSERT INTO points(name,world,x,y,z,timestamp,endTime,repeatCount,isBreak,sessionStart,ver)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<24999)
      SELECT 'A','Paralon',100+i,64,100,?+1000*i,?+1000*i,0,0,?,1 FROM n`).run(t,t,t);
    s.pointCount=25000;
    s.sql("UPDATE sessions SET durationSeconds=24999,distance=24999").run();
    const p=s.find("A")!;
    s.put({...p,pointsCount:25000,lastSeen:t+24999000,onlineMs:24999000,
      totalOnlineSeconds:24999,lastX:25099,totalDistanceTraveled:24999});
    s.stopAll(false);
  });
  const visitor=await serve(true),admin=await serve();
  const response=await Promise.all([visitor("statistics"),visitor("statistics")]);
  assert.ok(response.every(r=>r.ok));
  const rows=await Promise.all(response.map(r=>r.json()));
  assert.deepEqual(rows[0],rows[1]);
  assert.equal(rows[0].players[0].totalDistanceTraveled,24999);
  const a=await (await admin("statistics/activity?player=A&teleportSpeed=60")).json();
  const b=await (await visitor("statistics/activity?player=A")).json();
  assert.ok(a.totals);
  assert.ok(!("totals" in b));
  assert.deepEqual(a.sessions,b.sessions);
  assert.equal((await admin("statistics?timeRange=bad")).status,400);
  const rank=await (await visitor("statistics/replay")).json();
  assert.deepEqual(rank.distances,[["A",24999]]);
  const delta=await (await visitor("statistics/replay?cursor="+rank.cursor+"&since="+rank.revision)).json();
  assert.equal(delta.partial,true);
  assert.deepEqual(delta.distances,[]);
  assert.equal((await (await visitor("statistics/teleports")).json()).total.count,0);
  assert.equal((await (await visitor("statistics/rail")).json()).total.count,0);
});

test("statistics queue shares active reads, drops cancelled backlog and rejects an obsolete snapshot",async ctx=>{
  const {store:s,file}=fixture(ctx);
  const worker=statisticsQueue(file);
  const job:StatisticsJob={kind:"/api/statistics",role:"visitor",q:{},cfg:s.cfg,
    snapshotId:s.snapshotId,generation:s.generation,settingsRevision:s.settingsRevision,
    sourceStale:false,revision:s.playersRevision,profile:"fixture"};
  try{
    const active=worker.run("active",job);
    const repeated=worker.run("active",job);
    const ctrl=new AbortController();
    const waiting=worker.run("waiting",job,ctrl.signal);
    const others=Array.from({length:6},(_,i)=>worker.run(String(i),job));
    const overflow=assert.rejects(worker.run("overflow",job),{status:429});
    ctrl.abort();
    const stale=worker.run("stale",{...job,snapshotId:"obsolete"});
    await Promise.all([overflow,assert.rejects(waiting,/取消/),assert.rejects(stale,/历史记录已更改/),
      Promise.all(others),Promise.all([active,repeated]).then(([a,b])=>assert.equal(a,b))]);
  }finally{worker.close()}
});
