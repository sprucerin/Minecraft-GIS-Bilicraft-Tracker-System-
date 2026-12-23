import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {Store} from "../server/store.ts";
import {statistics,trajectory} from "../server/queries.ts";
import {serverActivity,personalActivity} from "../server/activity.ts";
import {railMatcher} from "../server/railEvidence.ts";
import {AnalysisRegistry} from "../server/travel.ts";
import {readRailway} from "../src/map/railway.ts";
import {type AnalysisRule} from "../src/travel.ts";
import {metrics} from "../src/utils/track.ts";

const world="Paralon",start=Date.UTC(2026,1,1);
const rule:AnalysisRule={speed:60,threshold:60};
const line=(coords:number[][],layer=0)=>({properties:{world,layer},geometry:{type:"LineString",coordinates:coords}});
const point=(x:number,z=-15)=>({x,y:64,z});
const match=(...features:ReturnType<typeof line>[])=>railMatcher(readRailway(features,world))!;
const two=[line([[0,-15],[60,-15]]),line([[60,-15],[200,-15]])];
function record(s:Store,xs:number[],name="One"){
  for(const [i,x] of xs.entries())s.poll([{...point(x),world,name,timestamp:start+i*1000,endTime:start+i*1000}]);
}

test("rail evidence needs a connected path with matching bidirectional bearings and plausible speed",()=>{
  const a=point(14),b=point(124),connected=match(...two);
  const forward=connected(a,b,1000)!;
  assert.equal(forward.route,110);
  assert.equal(forward.alignment,1);
  assert.equal(forward.fit,.5);
  assert.deepEqual(connected(b,a,1000),forward);
  assert.ok(connected(a,b,100)!.fit<.001);
  assert.equal(connected(a,b,0),undefined);
  assert.equal(connected(point(14,15),point(124,15),1000),undefined);
  assert.equal(match(two[0],line([[61,-15],[200,-15]]))(a,b,1000),undefined);
  assert.equal(match(two[0],line([[60,-15],[200,-15]],1))(a,b,1000),undefined);
  assert.equal(match(line([[14,-15],[14,15],[124,15],[124,-15]]))(a,b,1000),undefined);
  const detour=match(line([[0,-15],[60,-15],[60,5],[90,5],[90,-15],[200,-15]]))(a,b,1000)!;
  assert.equal(detour.route,150);
  assert.ok(detour.fit<forward.fit);
  assert.equal(railMatcher(readRailway(two,"HyperionVoid")),undefined);
});

test("shared rail snapshot, scores and sensitivity agree across replay, statistics and personal deductions",async t=>{
  const provider=createServer((_req,res)=>res.end(JSON.stringify({features:two}))).listen(0,"127.0.0.1");
  const s=new Store(":memory:");
  t.after(()=>{provider.close();s.db.close()});
  await once(provider,"listening");
  const address=provider.address();
  if(!address || typeof address==="string")throw Error();
  const url="http://127.0.0.1:"+address.port+"/";
  const registry=new AnalysisRegistry();
  const snap=await registry.loadRail(url);
  assert.deepEqual(snap.worlds,["Paralon"]);
  const q={teleportSpeed:"60",railId:snap.id};
  assert.throws(()=>registry.rule(q,"",[],""),/铁路/);
  const railRule=registry.rule(q,"",[],url)!;
  record(s,[10,14,124,128]);
  const raw=JSON.stringify(trajectory(s,"One",{}));
  const noRail=trajectory(s,"One",{},rule).trajectory[2].analysis!;
  const withRail=trajectory(s,"One",{},railRule).trajectory[2].analysis!;
  assert.equal(noRail.score,60);
  assert.equal(withRail.score,42);
  assert.equal(withRail.rail,18);
  assert.equal(withRail.railway?.route,110);
  assert.ok(withRail.continuous>0);
  for(const [r,meters] of [[rule,8],[railRule,118],[{...railRule,threshold:42},8],
    [{...railRule,threshold:43},118],[{...rule,threshold:61},118]] as const){
    const player=statistics(s,{},r).players[0];
    const end=start+3000;
    const personal=personalActivity(s,"One",start,end,"UTC",r);
    const replay=trajectory(s,"One",{},r);
    assert.equal(player.totalDistanceTraveled,meters);
    assert.equal(metrics(replay.trajectory,r).dist,meters);
    assert.equal(personal.sessions[0].distance,meters);
    assert.deepEqual(personal.totals,{retained:118,archived:0,excluded:118-meters,count:meters===8?1:0,uncertain:meters===8?0:110});
    assert.equal(serverActivity(s,start,end,"UTC",r).days[0].distance,meters);
  }
  assert.equal(JSON.stringify(trajectory(s,"One",{})),raw);
});

test("isolated spike vs continuous travel, future context at right edge and real structural breaks",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  record(s,[10,14,124,128]);
  record(s,[10,120,230,340],"Fast");
  const full=trajectory(s,"One",{},rule).trajectory;
  const clip=trajectory(s,"One",{timeRange:"custom",customStartTime:String(start+1000),customEndTime:String(start+2000)},rule).trajectory;
  assert.equal(full[2].analysis!.neighbors,2);
  assert.equal(full[2].analysis!.median,4);
  assert.deepEqual(clip[1].analysis,full[2].analysis);
  assert.equal(trajectory(s,"Fast",{},rule).sessions[0].distance,330);
  for(const [i,x] of [10,1010,10].entries())s.poll([{...point(x),world,name:"Break",timestamp:start+i*1000,endTime:start+i*1000,isBreak:i===2}]);
  const gaps=trajectory(s,"Break",{},{...rule,back:5}).trajectory;
  assert.equal(gaps[1].analysis!.neighbors,0);
  assert.ok(gaps[2].isBreak && !gaps[2].analysis);
});

test("context and typed scores survive 4096-leg blocks, threshold changes and an open session append",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.tx(()=>{
    for(let i=0;i<=4100;i++)s.observe({...point(10+i*4+(i>=4096?106:0)),world,name:"One",timestamp:start+i*1000,endTime:start+i*1000},s.cfg);
  });
  const a=statistics(s,{},rule).players[0].totalDistanceTraveled;
  const b=statistics(s,{},{...rule,threshold:80}).players[0].totalDistanceTraveled;
  const rows=trajectory(s,"One",{},rule).trajectory;
  assert.equal(rows[4096].analysis?.neighbors,6);
  assert.equal(a,4099*4);
  assert.equal(b,a+110);
  assert.equal(metrics(rows,rule).dist,a);
  s.poll([{...point(10+4101*4+106),world,name:"One",timestamp:start+4101000,endTime:start+4101000}]);
  assert.equal(statistics(s,{},rule).players[0].totalDistanceTraveled,a+4);
});
