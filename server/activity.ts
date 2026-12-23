import type { TravelRule } from "../src/travel.ts";
import type { PersonalActivity, ServerActivity } from "../src/activity.ts";
import type { Store } from "./store.ts";
import { AFK_MS } from "../src/shared.ts";
import { calendar } from "./calendar.ts";
import { sessionsIn } from "./statistics.ts";

function windowFor(players: {firstSeen: number; lastSeen: number}[], from: number, to: number) {
  if (to !== Number.MAX_SAFE_INTEGER) return {from, to};
  let first = Infinity, last = 0;
  for (const p of players) {
    first = Math.min(first,p.firstSeen);
    last = Math.max(last,p.lastSeen);
  }
  return {from:players.length ? first : 0, to:last};
}

export function personalActivity(s: Store, name: string, from: number, to: number, zone: string, rule?: TravelRule) {
  const player = s.find(name);
  if (!player) throw Error("玩家不存在");
  const window = windowFor([player],from,to);
  const c = calendar(zone,window.from,window.to);
  const arrivals = Array<number>(24).fill(0);
  const starts:number[]=[];
  const totals=typeof rule==="object"?{retained:0,archived:0,excluded:0,uncertain:0,count:0}:undefined;
  const sessions = sessionsIn(s,name,from,to,{rule,totals,arrive: t => {starts.push(t);arrivals[c.hour(t)]++}});
  for (const session of sessions) {
    const end = session.startTime + Math.round(session.durationSeconds*1000);
    c.split(session.startTime,end,(day,ms) => { day.onlineMs += ms; });
  }
  for (const day of c.days) day.activeMs = day.onlineMs;
  // Decide AFK against the whole compressed observation before splitting it.
  const idle = s.sql("SELECT timestamp,endTime FROM points WHERE name=? AND timestamp<=? AND endTime>=? AND endTime-timestamp>=?");
  for (const row of idle.iterate(name,to,from,AFK_MS)) {
    c.split(Math.max(from,Number(row.timestamp)),Math.min(to,Number(row.endTime)),(day,ms) => {
      day.activeMs = Math.max(0, day.activeMs-ms);
    });
  }
  const unallocatedMs = to === Number.MAX_SAFE_INTEGER
    ? Math.max(0,player.onlineMs-c.days.reduce((total,d)=>total+d.onlineMs,0)) : 0;
  const activity: PersonalActivity = {...window,days:c.days,arrivals,starts,unallocatedMs};
  return {sessions,activity,...(totals?{totals}:{})};
}

export function serverActivity(s: Store, from: number, to: number, zone: string, rule?: TravelRule): ServerActivity {
  const blocked = new Set(s.cfg.blacklist.map(n => n.toLowerCase()));
  const players = s.all().filter(p => !blocked.has(p.name.toLowerCase()) && p.firstSeen <= to && p.lastSeen >= from);
  const window = windowFor(players,from,to);
  const c = calendar(zone,window.from,window.to);
  const changes = new Map<number,number>();
  const change = (t: number, n: number) => changes.set(t,(changes.get(t) ?? 0)+n);
  for (const p of players) {
    const sessions = sessionsIn(s,p.name,from,to,{rule,days:c});
    // A player's presence counts once even if two imported intervals overlap.
    let left = Infinity, right = -Infinity;
    function flush() {
      if (left > right) return;
      change(left,1);
      if (right < window.to) change(right+1,-1);
    }
    for (let i=sessions.length-1;i>=0;i--) {
      const session = sessions[i], a = session.startTime;
      const b = a + Math.round(session.durationSeconds*1000);
      c.split(a,b,(day,ms) => {day.onlineMs += ms;});
      // Count through the last observed millisecond. An open session remains
      // present at the live edge without adding unobserved time to daily totals.
      if (a > right+1) {
        flush();
        left = a;
      }
      right = Math.max(right,session.endTime == null ? window.to : b);
    }
    flush();
  }
  const timeline: ServerActivity["timeline"] = [];
  let count = 0;
  for (const [t,delta] of [...changes].sort(([a],[b]) => a-b)) {
    if (delta) timeline.push([t,count+=delta]);
  }
  if (timeline[0]?.[0] !== window.from) timeline.unshift([window.from,0]);
  if (timeline.at(-1)![0] < window.to) timeline.push([window.to,count]);
  // Some older imports have lifetime totals but no timestamps for those hours.
  // Report the difference without fabricating a time of day or login.
  const unallocatedMs = to === Number.MAX_SAFE_INTEGER
    ? Math.max(0,players.reduce((total,p)=>total+p.onlineMs,0)-c.days.reduce((total,d)=>total+d.onlineMs,0)) : 0;
  return {...window,days:c.days,timeline,unallocatedMs};
}
