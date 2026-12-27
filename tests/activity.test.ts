import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { calendar } from "../server/calendar.ts";
import { personalActivity, serverActivity } from "../server/activity.ts";
import {civilDate, dayBounds} from "../src/utils/timeZone.ts";
import {weekly} from "../src/utils/weekly.ts";
import { rangeInZone, atInstant, initialRange, instant, localTimes, query, viewerZone } from "../src/utils/api.ts";
import { playerColumns, sortPlayers } from "../src/utils/playerUtils.ts";
import type { PlayerSortOption } from "../src/types.ts";

test("local calendar follows DST, fractional offsets and viewer zone, independent of host zone", () => {
  for (const [at,hours] of [["2026-03-28T23:00Z",23],["2026-10-24T22:00Z",25]] as const) {
    const t = Date.parse(at), end = t+26*3600000;
    const c = calendar("Europe/Berlin",t,end);
    c.split(t,end,(day,ms)=>day.onlineMs+=ms);
    assert.deepEqual(c.days.map(d=>d.onlineMs/3600000),[hours,26-hours]);
  }
  const boundary = Date.parse("2026-06-01T18:15Z");
  const kathmandu = calendar("Asia/Kathmandu",boundary-1,boundary);
  assert.deepEqual(kathmandu.days.map(d=>d.day),["2026-06-01","2026-06-02"]);
  assert.equal(kathmandu.hour(boundary),0);
  assert.throws(()=>calendar("invalid/zone",0,1000));
});

test("repeated clock times keep both instants and spring-forward input cannot silently shift", () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = "Europe/Berlin";
    viewerZone();
    const t = Date.parse("2026-10-25T01:20:12.123Z");
    assert.deepEqual(localTimes("2026-10-25T02:20:12.123"),[t-3600000,t]);
    assert.deepEqual(localTimes("2026-03-29T02:30"),[]);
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
