import { setImmediate } from "node:timers/promises";
import type { AnalysisRule,JumpEndpoints,TravelRule } from "../src/travel.ts";
import { mileage,type MileageOptions } from "./mileage.ts";
import type { OnlineSession } from "../src/types.ts";
import { AFK_MS, disconnected, distance } from "../src/shared.ts";
import { asPoint, fields, type Store,type Player } from "./store.ts";
import type { calendar } from "./calendar.ts";

type Reader=Pick<Store,"cfg"|"sql"|"all">;
type Days = ReturnType<typeof calendar>;

// A recorded move is credited when its destination is observed, as in Store.observe.
// Only sessions crossing the requested boundaries require reconstruction.
function partialDistance(s: Reader, name: string, sessionStart: number, from: number, to: number, days?: Days) {
  const before = s.sql("SELECT " + fields + " FROM points WHERE name=? AND timestamp<? ORDER BY timestamp DESC,id DESC LIMIT 1").get(name, from);
  let prev = before ? asPoint(before) : undefined;
  let sum = 0;
  const rows = s.sql("SELECT " + fields + " FROM points WHERE name=? AND timestamp BETWEEN ? AND ? AND sessionStart=? ORDER BY timestamp,id");
  for (const row of rows.iterate(name, from, to, sessionStart)) {
    const p = asPoint(row);
    if (prev && !disconnected(prev, p, s.cfg.teleportSpeedThreshold)) {
      const meters = distance(prev, p);
      sum += meters;
      if (days) days.days[days.index(p.timestamp)].distance += meters;
    }
    prev = p;
  }
  return sum;
}

export function sessionsIn(s: Reader, name: string, from: number, to: number,
  options?: MileageOptions & { rule?: TravelRule; arrive?: (timestamp: number) => void }): OnlineSession[] {
  const measure=options?.rule===undefined?undefined:mileage(s,name,options.rule,options);
  const cut=options?.patchFrom;
  // An advancing left edge may shorten a session even when its last move
  // predates the updated suffix. Recompute that boundary session as well.
  const base="SELECT * FROM sessions WHERE playerName=? AND coalesce(endTime,startTime+round(durationSeconds*1000))>=? AND startTime<=?";
  const order=" ORDER BY startTime DESC";
  const rows=cut===undefined?s.sql(base+order).all(name,from,to):
    s.sql(base+" AND (endTime IS NULL OR endTime>=? OR startTime<?)"+order).all(name,from,to,cut,from);
  return rows.map(row => {
    const start = Number(row.startTime);
    const end = Number(row.endTime ?? start + Math.round(Number(row.durationSeconds) * 1000));
    const a = Math.max(start, from), b = Math.min(end, to);
    if (start >= from) options?.arrive?.(start);
    const days = options?.days;
    const full = a === start && b === end;
    const crosses = days && days.index(a) !== days.index(b);
    // The raw export path keeps the original recorded totals and semantics.
    const stored=Number(row.distance);
    let distance=stored;
    if(measure)distance=measure(start,end,a,b,stored);
    else if(!full || crosses){
      const partial=partialDistance(s,name,start,a,b,days);
      if(!full)distance=partial;
    }else if(days)days.days[days.index(a)].distance+=stored;
    return {
      id: String(row.id), world: String(row.world), playerName: name,
      startTime: a, endTime: row.endTime == null && end <= to ? null : b,
      durationSeconds: (b - a) / 1000,
      distance
    };
  });
}

// Read the same retained sessions and cached scores as replay/statistics. Only
// accepted endpoints leave the server. No straight-line points or archived estimates.
export async function jumpEndpoints(s:Store,rule:AnalysisRule,signal:AbortSignal){
  const groups:JumpEndpoints[]=[];
  const generation=s.generation;
  const blocked=new Set(s.cfg.blacklist.map(n=>n.toLowerCase()));
  let tick=performance.now();
  for(const {name} of s.all()){
    if(blocked.has(name.toLowerCase()))continue;
    if(performance.now()-tick>10){
      await setImmediate();
      tick=performance.now();
    }
    signal.throwIfAborted();
    if(s.generation!==generation)throw Error("历史记录已更改，请刷新传送热力图");
    const points=new Map<string,number[]>();
    sessionsIn(s,name,0,Number.MAX_SAFE_INTEGER,{rule,onJump(world,x,z,toX,toZ){
      if(!world)return;
      let list=points.get(world);
      if(!list){
        list=[];
        points.set(world,list);
        groups.push({name,world,points:list});
      }
      list.push(x,z,toX,toZ);
    }});
  }
  return groups;
}

// Read-only. Keep live status and lifetime counters separate from interval totals.
export function playersIn(s: Reader, from: number, to: number, includeUnlinked=false, rule?: TravelRule): Player[] {
  const players: Player[] = [];
  const counts = s.sql(`SELECT count(*) n, ${includeUnlinked?"min(sessionStart) earliest,max(endTime) latest,":""}
    sum(CASE WHEN endTime-timestamp>=? THEN min(endTime,?)-max(timestamp,?) ELSE 0 END) idle
    FROM points WHERE name=? AND endTime>=? AND timestamp<=?`);
  const last = s.sql("SELECT world,x,y,z FROM points WHERE name=? AND endTime>=? AND timestamp<=? ORDER BY timestamp DESC,id DESC LIMIT 1");
  for (const p of s.all()) {
    if (p.lastSeen < from || p.firstSeen > to) continue;
    if (p.firstSeen >= from && p.lastSeen <= to) {
      const sessions=rule===undefined?undefined:sessionsIn(s,p.name,from,to,{rule});
      players.push(sessions?.length?{...p,totalDistanceTraveled:sessions.reduce((sum,r)=>sum+r.distance,0)}:p);
      continue;
    }
    const sessions = sessionsIn(s, p.name, from, to, {rule});
    if (!sessions.length && !includeUnlinked) continue;
    const first = sessions.at(-1), latest = sessions[0];
    const total = sessions.reduce((ms, r) => ms + Math.round(r.durationSeconds * 1000), 0);
    const summary = counts.get(AFK_MS, to, from, p.name, from, to)!;
    // Older imports may retain points for which the source had no session.
    // Keep them in filtered backups without inventing a session or online time.
    if(!sessions.length && !summary.n)continue;
    const firstSeen=Math.min(first?.startTime??Infinity,summary.earliest==null?Infinity:Math.max(from,Number(summary.earliest)));
    const lastSeen=Math.max(latest?(latest.endTime??p.lastSeen):0,Math.min(to,Number(summary.latest??0)));
    const pos = last.get(p.name, from, to);
    players.push({
      ...p, onlineMs:total,idleMs:Math.min(total,Number(summary.idle)), firstSeen,lastSeen,
      currentWorld: String(pos?.world ?? latest?.world ?? p.currentWorld),
      lastX: Number(pos?.x ?? 0), lastY: Number(pos?.y ?? 0), lastZ: Number(pos?.z ?? 0),
      sessionCount: sessions.length, pointsCount: Number(summary.n),
      totalOnlineSeconds: Math.floor(total / 1000),
      totalAfkSeconds: Math.floor(Math.min(total, Number(summary.idle)) / 1000),
      totalDistanceTraveled: sessions.reduce((d, r) => d + r.distance, 0)
    });
  }
  return players;
}
