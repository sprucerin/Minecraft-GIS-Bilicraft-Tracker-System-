import test from "node:test";
import assert from "node:assert/strict";
import {Store} from "../server/store.ts";
import {statistics,trajectory} from "../server/queries.ts";
import {serverActivity,personalActivity} from "../server/activity.ts";
import {type AnalysisRule} from "../src/travel.ts";
import {metrics} from "../src/utils/track.ts";

const world="Paralon",start=Date.UTC(2026,1,1);
const rule:AnalysisRule={speed:60,threshold:60};
const point=(x:number,z=-15)=>({x,y:64,z});
function record(s:Store,xs:number[],name="One"){
  for(const [i,x] of xs.entries())s.poll([{...point(x),world,name,timestamp:start+i*1000,endTime:start+i*1000}]);
}

test("scores and sensitivity agree across replay, statistics and personal deductions",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  record(s,[10,14,124,128]);
  const raw=JSON.stringify(trajectory(s,"One",{}));
  const detail=trajectory(s,"One",{},rule).trajectory[2].analysis!;
  assert.equal(detail.score,60);
  assert.equal(detail.deduction,detail.continuous);
  for(const [r,meters] of [[rule,8],[{...rule,threshold:61},118]] as const){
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
