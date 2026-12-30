import type { TravelRule } from "../src/travel.ts";
import type { PersonalActivity, ServerActivity } from "../src/activity.ts";
import type { StatisticsReader } from "./statistics.ts";
import { AFK_MS } from "../src/shared.ts";
import { calendar } from "./calendar.ts";
import { sessionsIn } from "./statistics.ts";
import {observedParts,sessionEnd} from "../src/sessionTime.ts";
import {presenceSeries} from "./presence.ts";

function windowFor(players: {firstSeen: number; lastSeen: number}[], from: number, to: number) {
  if (to !== Number.MAX_SAFE_INTEGER){
    const upper=Math.min(to,Date.now());
    return {from:Math.min(from,upper),to:upper};
  }
  let first = Infinity, last = 0;
  for (const p of players) {
    first = Math.min(first,p.firstSeen);
    last = Math.max(last,p.lastSeen);
  }
  return {from:players.length ? first : 0, to:last};
}

export function personalActivity(s: StatisticsReader, name: string, from: number, to: number, zone: string, rule?: TravelRule) {
  const player = s.find(name);
  if (!player) throw Error("玩家不存在");
  const window = windowFor([player],from,to);
  if(to!==Number.MAX_SAFE_INTEGER)to=window.to;
  const c = calendar(zone,window.from,window.to);
  const arrivals = Array<number>(24).fill(0);
  const starts:number[]=[];
  const totals=typeof rule==="object"?{retained:0,archived:0,excluded:0,uncertain:0,count:0}:undefined;
  const sessions = sessionsIn(s,name,from,to,{rule,totals,arrive: t => {starts.push(t);arrivals[c.hour(t)]++}});
  for (const session of sessions) {
    for(const [a,b] of observedParts(session))c.split(a,b,(day,ms) => { day.onlineMs += ms; });
  }
  for (const day of c.days) day.activeMs = day.onlineMs;
  // Decide AFK against the whole compressed observation before splitting it.
  const idle = s.sql("SELECT timestamp,endTime FROM points WHERE name=? AND timestamp<=? AND endTime>=? AND (endTime-timestamp>=? OR id IN (SELECT pointId FROM clipped_idle))");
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

export function serverActivity(s: StatisticsReader, from: number, to: number, zone: string, rule?: TravelRule): ServerActivity {
  const blocked = new Set(s.cfg.blacklist.map(n => n.toLowerCase()));
  const players = s.all().filter(p => !blocked.has(p.name.toLowerCase()) && p.firstSeen <= to && p.lastSeen >= from);
  const window = windowFor(players,from,to);
  if(to!==Number.MAX_SAFE_INTEGER)to=window.to;
  if(from>to)return {...window,days:[],midnights:[],timeline:[],presence:[],unallocatedMs:0};
  const c = calendar(zone,window.from,window.to);
  const counts=presenceSeries(s,window.from,window.to);
  for (const p of players) {
    const sessions = sessionsIn(s,p.name,from,to,{rule,days:c});
    const parts=[];
    for (const session of sessions) {
      const end=sessionEnd(session);
      for(const [a,b] of observedParts(session)){
        c.split(a,b,(day,ms) => {day.onlineMs += ms;});
        const live=session.endTime==null && b===end && !s.sourceStale;
        parts.push({start:a,end:live?window.to:b,interrupted:b<end});
      }
    }
    counts.add(p.name,parts,p.lastSeen,!!p.isAfk && p.isOnline && !s.sourceStale);
  }
  // Some older imports have lifetime totals but no timestamps for those hours.
  // Report the difference without fabricating a time of day or login.
  const unallocatedMs = to === Number.MAX_SAFE_INTEGER
    ? Math.max(0,players.reduce((total,p)=>total+p.onlineMs,0)-c.days.reduce((total,d)=>total+d.onlineMs,0)) : 0;
  // The first day starts at the filter boundary, all others at local midnight.
  return {...window,days:c.days,midnights:c.starts.slice(1),...counts.finish(),unallocatedMs};
}
