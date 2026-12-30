import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { calendar } from "../server/calendar.ts";
import { personalActivity, serverActivity } from "../server/activity.ts";
import {civilDate, dayBounds} from "../src/utils/timeZone.ts";
import {weekly} from "../src/utils/weekly.ts";
import {presenceAxis} from "../src/utils/presenceAxis.ts";
import {fixedPeriod} from "../src/utils/api.ts";
import { customRange,rangeTime,rangeInZone, atInstant, initialRange, instant, localTimes, query, viewerZone } from "../src/utils/api.ts";
import { playerColumns, sortPlayers } from "../src/utils/playerUtils.ts";
import type { PlayerSortOption } from "../src/types.ts";

test("local calendar follows DST, fractional offsets and viewer zone, independent of host zone", () => {
  for (const [at,hours] of [["2026-03-28T23:00Z",23],["2026-10-24T22:00Z",25]] as const) {
    const t = Date.parse(at), end = t+26*3600000;
    const c = calendar("Europe/Berlin",t,end);
    assert.equal(c.starts[1],t+hours*3600000);
    c.split(t,end,(day,ms)=>day.onlineMs+=ms);
    assert.deepEqual(c.days.map(d=>d.onlineMs/3600000),[hours,26-hours]);
  }
  const boundary = Date.parse("2026-06-01T18:15Z");
  const kathmandu = calendar("Asia/Kathmandu",boundary-1,boundary);
  assert.deepEqual(kathmandu.days.map(d=>d.day),["2026-06-01","2026-06-02"]);
  assert.equal(kathmandu.hour(boundary),0);
  assert.throws(()=>calendar("invalid/zone",0,1000));
});

test("presence ticks align to the viewer's clock and date at different scales",()=>{
  const zone="Asia/Kathmandu",midnight=Date.parse("2026-06-01T18:15Z");
  const start=midnight-321234;
  const hour=presenceAxis(start,start+3600000,[midnight],zone,420);
  assert.equal(hour[0].time,midnight);
  assert.deepEqual(hour.map(t=>t.text),["00:00","00:10","00:20","00:30","00:40","00:50"]);
  const end=start+30*86400000;
  const {starts}=calendar(zone,start,end);
  const days=presenceAxis(start,end,starts.slice(1),zone,680);
  assert.ok(days.length<=11 && days.length>4);
  assert.ok(days.every(t=>starts.includes(t.time) && /^\d\d-\d\d$/.test(t.text)));
  const berlin="Europe/Berlin",t=Date.parse("2026-03-29T00:00:00Z");
  assert.deepEqual(presenceAxis(t,t+3*3600000,[],berlin,210).map(t=>t.text),["01:00","03:00","04:00","05:00"]);
  assert.equal(presenceAxis(t,t,[],berlin,210).length,1);
});

test("custom picker keeps displayed query endpoints across clock changes and lifetime windows",()=>{
  const to=Date.parse("2026-10-25T01:15:13.522Z");
  const period={from:to-3600000,to};
  const rolling={...initialRange(),kind:"1h" as const};
  assert.deepEqual(fixedPeriod(rolling,[],period,to+11000),period);
  assert.deepEqual(fixedPeriod(rolling,[],undefined,to),period);
  const repeated=customRange(period.from,to,"Europe/Berlin");
  assert.equal(repeated.start,repeated.end);
  assert.deepEqual(fixedPeriod(repeated,[]),period);
  assert.deepEqual(fixedPeriod({...rolling,kind:"all"},[
    {firstSeen:period.from,lastSeen:to-1},{firstSeen:to-500,lastSeen:to}
  ],{from:0,to:Number.MAX_SAFE_INTEGER}),period);
});

test("repeated clock times keep both instants and spring-forward input cannot silently shift", () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = "Europe/Berlin";
    viewerZone();
    const t = Date.parse("2026-10-25T01:20:12.123Z");
    assert.deepEqual(localTimes("2026-10-25T02:20:12.123"),[t-3600000,t]);
    assert.deepEqual(localTimes("2026-03-29T02:30"),[]);
    const now=customRange(t);
    assert.equal(now.start,now.end);
    assert.equal(rangeTime(now,"start"),t);
    const earlier=atInstant(now,"start",t-3600000);
    assert.equal(earlier.start,earlier.end);
    assert.equal(rangeTime(earlier,"end")-rangeTime(earlier,"start"),3600000);
    const r = atInstant(atInstant({...initialRange(),kind:"custom"},"start",t-3600000),"end",t);
    const q = new URLSearchParams(query(r,"all"));
    assert.equal(q.get("customStartTime"),String(t-3600000));
    assert.equal(q.get("customEndTime"),String(t));
    const berlin = instant(t);
    process.env.TZ = "Asia/Shanghai";
    viewerZone();
    assert.notEqual(instant(t),berlin);
    assert.equal(new Date(t).toISOString(),"2026-10-25T01:20:12.123Z");
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
    viewerZone();
  }
});

test("changing the host zone mid-session does not shift observations or split a login", t => {
  const s = new Store(":memory:");
  t.after(()=>s.db.close());
  const prior = process.env.TZ;
  const at = Date.parse("2026-03-29T00:59:55Z");
  try {
    for (const [i,zone] of ["America/New_York","Asia/Shanghai","Europe/Berlin"].entries()) {
      process.env.TZ = zone;
      const timestamp = at + i*5000;
      s.poll([{name:"a",world:"Paralon",x:10+i,y:20,z:30,timestamp,endTime:timestamp}]);
    }
    assert.equal(s.find("a")?.sessionCount,1);
    assert.equal(s.find("a")?.totalOnlineSeconds,10);
    assert.equal(s.find("a")?.lastSeen,at+10000);
    const east = personalActivity(s,"a",0,Number.MAX_SAFE_INTEGER,"Asia/Shanghai");
    const west = personalActivity(s,"a",0,Number.MAX_SAFE_INTEGER,"America/New_York");
    assert.equal(east.activity.days[0].day,"2026-03-29");
    assert.equal(west.activity.days[0].day,"2026-03-28");
    assert.deepEqual(east.sessions,west.sessions);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test("online timeline, daily work and arrival mileage exclude blocked names and count only observed time", t => {
  const s = new Store(":memory:");
  t.after(()=>s.db.close());
  const midnight = Date.parse("2026-04-04T16:00:00Z");
  function sample(name:string, sec:number, x:number) {
    const timestamp = midnight+sec*1000;
    return {name,timestamp,endTime:timestamp,x,y:5,z:20,world:"Paralon"};
  }
  for (const sec of [-40,-20,0,20]) s.poll([sample("A",sec,10),sample("Blocked",sec,5),sample("B",sec,5)]);
  s.poll([sample("A",30,15),sample("B",30,12)]);
  s.poll([sample("A",31,9000)]);
  s.poll([]);
  s.configure({...s.cfg,blacklist:["BLOCKED"]});
  const all = Number.MAX_SAFE_INTEGER;
  const server = serverActivity(s,0,all,"Asia/Shanghai");
  assert.deepEqual(server.days.map(d=>[d.day,d.onlineMs,d.distance]),[["2026-04-04",80000,0],["2026-04-05",61000,12]]);
  assert.deepEqual(server.timeline,[[midnight-40000,2],[midnight+30001,1],[midnight+31000,1]]);
  assert.deepEqual(server.presence,[[midnight-40000,2,2],[midnight+20001,2,0],[midnight+30001,1,0],[midnight+31000,1,0]]);
  assert.deepEqual(serverActivity(s,midnight,midnight+6000,"UTC").presence,[[midnight,2,2],[midnight+6000,2,2]]);
  assert.equal(serverActivity(s,0,all,"UTC").days.length,1);
  const a = personalActivity(s,"A",0,all,"Asia/Shanghai");
  assert.equal(a.activity.arrivals[23],1);
  assert.deepEqual(a.activity.days.map(d=>[d.onlineMs,d.activeMs]),[[40000,0],[31000,11000]]);
  const part = personalActivity(s,"A",midnight,midnight+26000,"Asia/Shanghai");
  assert.equal(part.activity.arrivals.reduce((a,b)=>a+b),0);
  assert.equal(part.activity.days[0].activeMs,6000);
  assert.equal(part.sessions[0].durationSeconds,26);
  assert.equal(serverActivity(s,midnight,midnight+30000,"UTC").days[0].distance,12);
  assert.equal(server.unallocatedMs,0);
  // An older cumulative record can exist without any session dates.
  const p = s.find("A")!;
  s.put({...p,onlineMs:p.onlineMs+5000,totalOnlineSeconds:p.totalOnlineSeconds+5});
  const incomplete = serverActivity(s,0,all,"Asia/Shanghai");
  assert.equal(incomplete.unallocatedMs,5000);
  assert.deepEqual(incomplete.days,server.days);
  assert.equal(personalActivity(s,"A",0,all,"UTC").activity.unallocatedMs,5000);
});

test("only the display bridges a short synchronized loss of the same players", t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const sample=(name:string,at:number)=>({name,x:name==="A"?1:at/1000,y:5,z:0,world:"Paralon",timestamp:at,endTime:at});
  const both=(at:number)=>["A","B"].map(name=>sample(name,at));
  for(const at of [10000,40000,70000])s.poll(both(at));
  s.poll([]);
  for(const at of [120000,150000,180000])s.poll(both(at));
  const before=s.db.prepare("SELECT total_changes() n").get()!.n;
  const data=serverActivity(s,10000,185000,"UTC");
  assert.deepEqual(data.presence,[[10000,2,1],[185000,2,1]]);
  assert.deepEqual(data.timeline,[[10000,2],[70001,0],[120000,2],[185000,2]]);
  assert.equal(data.days[0].onlineMs,240000);
  assert.equal(s.db.prepare("SELECT total_changes() n").get()!.n,before);
  s.poll([]);
  s.poll(both(370000));
  s.poll([]);
  s.poll(["C","D"].map(name=>sample(name,395000)));
  const history=serverActivity(s,10000,395000,"UTC").presence;
  assert.deepEqual(history.filter(([,online])=>!online),[[180001,0,0],[370001,0,0]]);
});

test("a confirmed feed gap can be bridged for one person, but a relogin or partial loss cannot",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  const a=(at:number,name="A")=>({name,x:1,y:5,z:0,world:"Paralon",timestamp:at,endTime:at});
  s.poll([a(1000)]);
  s.poll([a(30000)],true);
  s.poll([]);
  s.poll([a(40000),a(40000,"B")]);
  s.poll([a(50000)]);
  s.poll([a(60000),a(60000,"B")]);
  const data=serverActivity(s,1000,60000,"UTC");
  assert.deepEqual(data.presence,[[1000,1,0],[30001,0,0],[40000,2,0],[40001,1,0],[60000,2,0]]);
  assert.equal(data.timeline[1][1],0);
});

test("all player columns order both ways without moving pinned players out of their group", t => {
  const s = new Store(":memory:");
  t.after(()=>s.db.close());
  s.poll([{name:"a",world:"Paralon",x:10,y:20,z:30,timestamp:1000,endTime:1000}]);
  const first = {...s.find("a")!,isOnline:false,totalOnlineSeconds:100,totalAfkSeconds:80};
  const last = {...first,name:"z",isOnline:true,totalOnlineSeconds:500,totalAfkSeconds:100,
    totalDistanceTraveled:30,sessionCount:2,lastSeen:5000,pointsCount:2};
  assert.deepEqual(Object.values(playerColumns),["玩家","状态","在线时长","活跃时长","挂机时长","活跃占比","移动里程","轨迹点数","游戏会话数","最后记录"]);
  for (const key of Object.keys(playerColumns) as PlayerSortOption[]) {
    assert.equal(sortPlayers([last,first],key,"asc")[0],first);
    assert.equal(sortPlayers([first,last],key,"desc")[0],last);
    assert.equal(sortPlayers([first,last],key,"desc",["a"])[0],first);
  }
});

test("manual display zones preserve custom instants and drive the weekday, hour and DST-day boundaries",()=>{
  const prior=process.env.TZ;
  try {
    process.env.TZ="America/New_York";
    const t=Date.parse("2026-10-25T01:20:12.123Z");
    viewerZone("Europe/Berlin");
    const r=atInstant(atInstant({...initialRange(),kind:"custom"},"start",t-3600000),"end",t);
    assert.deepEqual(localTimes(r.start),[t-3600000,t]);
    assert.match(instant(t),/02:20:12 UTC\+01:00/);
    const original=query(r,"all");
    assert.equal(dayBounds("2026-10-25")[1]-dayBounds("2026-10-25")[0]+1,25*3600000);
    assert.equal(dayBounds("2026-03-29")[1]-dayBounds("2026-03-29")[0]+1,23*3600000);
    assert.deepEqual(localTimes("2026-03-29T02:05"),[]);
    viewerZone("Asia/Kathmandu");
    assert.equal(civilDate(t).getUTCHours(),7);
    assert.match(instant(t),/07:05:12 UTC\+05:45/);
    assert.equal(rangeInZone(r).end,"2026-10-25T07:05:12.123");
    assert.equal(query(r,"all"),original);
    assert.equal(query(rangeInZone(r),"all"),original);
    assert.equal(rangeInZone(rangeInZone(r),"Europe/Berlin").endLater,true);
    const a=Date.parse("2026-10-25T00:00Z");
    assert.equal(weekly([[a,2],[a+3600000,4]],a,a+7200000,"Europe/Berlin")[6*24+2],3);
    assert.equal(weekly([[a,2]],a,a+3600000,"Asia/Shanghai")[6*24+8],2);
    assert.equal(weekly([[a,2]],a,a+3600000,"America/New_York")[5*24+20],2);
    process.env.TZ="Asia/Tokyo";
    assert.equal(viewerZone(),"Asia/Kathmandu");
    assert.equal(viewerZone(""),"Asia/Tokyo");
    assert.equal(query(r,"all"),original);
  } finally {
    if(prior===undefined)delete process.env.TZ;else process.env.TZ=prior;
    viewerZone("");
  }
});
