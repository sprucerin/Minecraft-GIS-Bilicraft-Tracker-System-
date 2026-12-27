import { type JumpSummary,type ScoreDetail,type TravelRule } from "../src/travel.ts";
import type { Request } from "express";
import { Store, fields, asPoint } from "./store.ts";
import { timeWindow, AFK_MS, rankKeys, titles, metric, ranking } from "../src/shared.ts";
import { cell } from "./backup.ts";
import type { HeatmapPoint,PlayerStats } from "../src/types.ts";
import { playersIn, sessionsIn } from "./statistics.ts";
import { personalActivity, serverActivity } from "./activity.ts";

export function range(q: Request["query"]) {
  return timeWindow(String(q.timeRange ?? "all"), q.customStartTime == null ? undefined : Number(q.customStartTime), q.customEndTime == null ? undefined : Number(q.customEndTime));
}

export function statistics(s: Store, q: Request["query"], rule?: TravelRule) {
  const [from, to] = range(q);
  return { from, to, players: playersIn(s, from, to, false, rule) };
}

export function activity(s: Store, q: Request["query"], rule?: TravelRule) {
  const [from,to] = range(q);
  const zone = String(q.timeZone ?? "UTC");
  return q.player == null ? serverActivity(s,from,to,zone,rule) : personalActivity(s,String(q.player),from,to,zone,rule);
}

export function heatmap(s: Store, q: Request["query"]) {
  const [from, to] = range(q);
  const world = String(q.world || "all"),
    players = q.players ? new Set(String(q.players).split(",")) : null;
  const minY = Number(q.minY ?? -3e7),
    maxY = Number(q.maxY ?? 3e7);
  if (!Number.isFinite(minY) || !Number.isFinite(maxY) || minY > maxY) throw Error("高度范围无效");
  const cursor = Number(q.since ?? -1);
  const delta = Number(q.generation) === s.generation && Number.isSafeInteger(cursor) && cursor >= Math.max(0, s.heatRevision - 120) && cursor <= s.heatRevision;
  const removed = delta ? s.sql("SELECT id FROM removed WHERE ver>?").all(cursor).map(r => Number(r.id)) : [];
  let sql = "SELECT id,x,y,z,name AS playerName,world,timestamp,endTime FROM points WHERE ";
  const args: (number | string)[] = [];
  if (world !== "all") {
    sql += "world=? AND ";
    args.push(world);
  }
  if (delta) {
    sql += "ver>? AND ";
    args.push(cursor);
  }
  sql += "endTime>=? AND timestamp<=? AND y BETWEEN ? AND ?";
  args.push(from, to, minY, maxY);
  const points: HeatmapPoint[] = [];
  for (const p of s.sql(sql).iterate(...args)) {
    if (players && !players.has(String(p.playerName))) continue;
    if (q.excludeAfk !== "false" && Number(p.endTime) - Number(p.timestamp) >= AFK_MS) {
      if (delta) removed.push(Number(p.id));
      continue;
    }
    points.push({
      id: Number(p.id),
      x: Number(p.x),
      y: Number(p.y),
      z: Number(p.z),
      playerName: String(p.playerName),
      timestamp: Number(p.timestamp),
      endTime: Number(p.endTime),
      world: String(p.world),
      weight: 1
    });
  }
  return {
    points,
    count: points.length,
    removed,
    delta,
    from,
    to,
    revision: s.heatRevision,
    generation: s.generation
  };
}

export function trajectory(s: Store, name: string, q: Request["query"], rule?:TravelRule, audience: "admin" | "visitor" = "admin", patchFrom?:number) {
  const [from, to] = range(q);
  // Visitors reuse cached scores without constructing, copying or serializing explanations.
  const replay = rule && q.view !== "sessions";
  const evidence = replay && audience === "admin" ? new Map<number,ScoreDetail>() : undefined;
  const candidates = replay && audience === "visitor" ? new Map<number,JumpSummary>() : undefined;
  const sessions = q.view === "points" && !rule ? [] : sessionsIn(s,name,from,to,{rule,evidence,candidates,patchFrom});
  const trajectory = [];
  if (q.view !== "sessions") {
    const rows = patchFrom===undefined
      ? s.sql("SELECT " + fields + " FROM points WHERE name=? AND endTime>=? AND timestamp<=? ORDER BY timestamp,id").iterate(name,from,to)
      : s.sql("SELECT " + fields + " FROM points WHERE name=? AND timestamp BETWEEN ? AND ? ORDER BY timestamp,id").iterate(name,patchFrom,to);
    let broken = patchFrom===undefined;
    for (const row of rows) {
      const p = asPoint(row);
      if (q.world && q.world !== "all" && p.world !== q.world) {
        broken = true;
        continue;
      }
      const analysis=!broken && p.id!=null?evidence?.get(p.id):undefined;
      const jump=!broken && p.id!=null?candidates?.get(p.id):undefined;
      trajectory.push({
        ...p,
        ...(analysis?{analysis}:{}),
        ...(jump?{jump}:{}),
        ...(jump && jump.score>=(typeof rule==="object"?rule.threshold:100)?{isTeleport:true}:{}),
        timestamp: Math.max(p.timestamp, from),
        endTime: Math.min(p.endTime, to),
        isBreak: broken || p.isBreak
      });
      broken = false;
    }
  }
  return {
    stats: s.find(name),
    trajectory,
    sessions:q.view==="points"?[]:sessions
  };
}

export function leaderCSV(players:PlayerStats[]) {
  const maps = rankKeys.map(k => new Map(ranking(players, k).map((p, i) => [p.name, i + 1])));
  const header = ["玩家昵称", "UUID", "状态", ...rankKeys.flatMap(k => [titles[k] + "排名", titles[k] + (k === "distance" ? "(米)" : k.endsWith("Ratio") ? "(%)" : "(秒)")]), "最后世界", "X", "Y", "Z", "记录点", "首次出现", "最后出现"];
  const rows = ranking(players, "online").map(p => [cell(p.name), cell(p.uuid), p.isOnline ? p.isAfk ? "挂机" : "在线" : "离线", ...rankKeys.flatMap((k, i) => [maps[i].get(p.name), +metric(p, k).toFixed(2)]), cell(p.currentWorld), p.lastX, p.lastY, p.lastZ, p.pointsCount, new Date(p.firstSeen).toISOString(), new Date(p.lastSeen).toISOString()].join(","));
  return "\uFEFF" + [header.join(","), ...rows].join("\r\n");
}
