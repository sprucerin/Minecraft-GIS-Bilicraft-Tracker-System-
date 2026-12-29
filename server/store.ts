import { DatabaseSync, type StatementSync } from "node:sqlite";
import {confirmsRide} from "../src/ride.ts";
import { defaults, AFK_MS, normalizeUUID, distance } from "../src/shared.ts";
import type { PlayerStats, PlayerTrajectoryPoint as Point, ServerEventLog, MonitorSettings } from "../src/types.ts";
import { isValidCoordinate } from "../src/types.ts";
import { settings } from "./validation.ts";
import { randomUUID } from "node:crypto";
type Kind = ServerEventLog["type"];
export type Observation = {
  name: string;
  account?: string;
  uuid?: string;
  world: string;
  x: number;
  y: number;
  z: number;
  timestamp: number;
  endTime: number;
  repeatCount?: number;
  isBreak?: boolean;
  health?: number;
  armor?: number;
  sessionStart?: number;
  hidden?: boolean;
};
export type Player = PlayerStats & {
  onlineMs: number;
  idleMs: number;
  unlocated?: boolean;
};
export const fields = "id,x,y,z,world,timestamp,endTime,repeatCount,isBreak,sessionStart,id IN (SELECT pointId FROM clipped_idle) AS clippedIdle";
// Replay and backup keep the full samples. Scoring omits track polylines.
export const moveFixes = `(SELECT json_group_array(json_remove(sample,'$.via') ORDER BY at)
  FROM rail_fixes WHERE pointId=points.id) AS fixes`;
export const replayFields = fields + ",(SELECT json_group_array(json(sample) ORDER BY at) FROM rail_fixes WHERE pointId=points.id) AS fixes";

export function asPoint(r: Record<string, unknown>): Point {
  if("fixes" in r){
    if(r.fixes && r.fixes!=="[]")r.railFixes=JSON.parse(String(r.fixes));
    delete r.fixes;
  }
  const clipped=!!r.clippedIdle;
  delete r.clippedIdle;
  const p = r as unknown as Point;
  return {
    ...p,
    isBreak: !!p.isBreak,
    isAfk: clipped || p.endTime - p.timestamp >= AFK_MS
  };
}

export function inactive(p: Player) {
  p.isOnline = false;
  p.currentSessionStart = null;
  p.isAfk = false;
  p.afkSeconds = 0;
  return p;
}

export class Store {
  db: DatabaseSync;
  cfg: MonitorSettings;
  cache = new Map<string, StatementSync>();
  revision = 1;
  playersRevision = 1;
  eventsRevision = 1;
  publicEventsRevision = 1;
  settingsRevision = 1;
  // Only committed player names enter the delta log. Destructive edits also
  // replace the snapshot, so a client can never merge past a deletion.
  private readonly changes: {version:number; names:Set<string>}[] = [];
  private changeCount = 0;
  private dirty = new Set<string>();
  changedPlayers(since:number, generation:number) {
    if (generation!==this.generation || !Number.isSafeInteger(since) || since>this.playersRevision ||
        since<(this.changes[0]?.version ?? this.playersRevision+1)-1) return;
    const names=new Set<string>();
    for (const delta of this.changes) if(delta.version>since) for(const name of delta.names)names.add(name);
    return names;
  }
  private publishPlayers(reset:boolean) {
    if(reset || this.dirty.size>4096){
      this.changes.length=0;
      this.changeCount=0;
      this.playersRevision++;
    }else if(this.dirty.size){
      this.changes.push({version:++this.playersRevision,names:this.dirty});
      this.changeCount+=this.dirty.size;
      while(this.changes.length>120 || this.changeCount>4096)this.changeCount-=this.changes.shift()!.names.size;
    }
    this.dirty=new Set();
  }
  heatRevision = 1;
  generation = Date.now();
  pointCount = 0;
  sourceStale = false;
  // Stable across service restarts, invalidated transactionally with destructive data changes.
  get snapshotId() {
    return this.get("snapshotId", "");
  }
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      if (this.db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw Error("数据库校验未通过，请保留原文件并从备份恢复");
      const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
      if (version > 1) throw Error("数据库版本高于当前程序");
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS players(name TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS online_players ON players(json_extract(json,'$.isOnline'));
      CREATE TABLE IF NOT EXISTS points(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL REFERENCES players(name) ON DELETE CASCADE,
        world TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,z REAL NOT NULL,
        timestamp INTEGER NOT NULL,endTime INTEGER NOT NULL,repeatCount INTEGER NOT NULL,
        isBreak INTEGER NOT NULL,sessionStart INTEGER NOT NULL,ver INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS player_time ON points(name,timestamp,id);
      CREATE INDEX IF NOT EXISTS map_time ON points(world,endTime);
      CREATE INDEX IF NOT EXISTS map_xz ON points(world,x,z);
      CREATE INDEX IF NOT EXISTS changed ON points(world,ver);
      CREATE TABLE IF NOT EXISTS rail_fixes(
        pointId INTEGER NOT NULL REFERENCES points(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, sample TEXT NOT NULL, PRIMARY KEY(pointId,at)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS alert_points(pointId INTEGER PRIMARY KEY REFERENCES points(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS removed(id INTEGER PRIMARY KEY,ver INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS removed_rev ON removed(ver);
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY,playerName TEXT NOT NULL REFERENCES players(name) ON DELETE CASCADE,
        startTime INTEGER NOT NULL,endTime INTEGER, durationSeconds REAL NOT NULL,world TEXT NOT NULL,distance REAL NOT NULL);
      CREATE INDEX IF NOT EXISTS session_time ON sessions(playerName,startTime);
      CREATE TABLE IF NOT EXISTS session_gaps(
        sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        since INTEGER NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(sessionId,since));
      -- Supplemental facts for clipped exports only. Ordinary observations
      -- retain the same schema and ordering, including on legacy databases.
      CREATE TABLE IF NOT EXISTS clipped_idle(pointId INTEGER PRIMARY KEY REFERENCES points(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS session_entries(
        sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, arrival INTEGER NOT NULL, meters REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS rail_prefix(
        name TEXT PRIMARY KEY REFERENCES players(name) ON DELETE CASCADE, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,json TEXT NOT NULL);
      PRAGMA user_version=1;
    `);
      this.cfg = settings(this.get("settings", defaults));
      this.pointCount = Number(this.sql("SELECT count(*) n FROM points").get()!.n);
      this.heatRevision = Number(this.sql("SELECT coalesce(max(ver),0)+1 n FROM points").get()!.n);
      this.tx(() => {
        if (!this.snapshotId) this.set("snapshotId", randomUUID());
        this.stopAll(false);
        this.db.exec("DELETE FROM removed");
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  sql(q: string) {
    let s = this.cache.get(q);
    if (!s) {
      s = this.db.prepare(q);
      this.cache.set(q, s);
    }
    return s;
  }
  get<T>(key: string, fallback: T): T {
    const row = this.sql("SELECT value FROM metadata WHERE key=?").get(key);
    return row ? JSON.parse(String(row.value)) : fallback;
  }
  set(key: string, value: unknown) {
    this.sql("INSERT OR REPLACE INTO metadata VALUES(?,?)").run(key, JSON.stringify(value));
  }
  tx<T>(fn: () => T) {
    const state = {
      cfg: this.cfg,
      revision: this.revision,
      eventsRevision:this.eventsRevision,
      publicEventsRevision:this.publicEventsRevision,
      heatRevision: this.heatRevision,
      generation: this.generation,
      pointCount: this.pointCount
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      this.publishPlayers(state.generation!==this.generation);
      if(state.cfg!==this.cfg)this.settingsRevision++;
      this.revision++;
      return value;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      this.dirty.clear();
      Object.assign(this, state);
      throw e;
    }
  }
  log(type: Kind, message: string, playerName?: string, world?: string) {
    const json = JSON.stringify({
      id: randomUUID(),
      timestamp: Date.now(),
      type,
      message,
      playerName,
      world
    });
    this.sql("INSERT INTO events(json) VALUES(?)").run(json);
    this.eventsRevision++;
    if(type.startsWith("player_"))this.publicEventsRevision++;
    this.sql("DELETE FROM events WHERE seq <= (SELECT max(seq)-500 FROM events)").run();
  }
  all() {
    return this.sql("SELECT json FROM players").all().map(row => JSON.parse(String(row.json)) as Player);
  }
  online() {
    return this.sql("SELECT json FROM players WHERE json_extract(json,'$.isOnline')=1").all().map(row => JSON.parse(String(row.json)) as Player);
  }
  private counted?:{revision:number;total:number;online:number};
  counts() {
    if(!this.db.isTransaction && this.counted?.revision===this.playersRevision){
      const {total,online}=this.counted;
      return {total,online};
    }
    const result={
      total: Number(this.sql("SELECT count(*) n FROM players").get()!.n),
      online: Number(this.sql("SELECT count(*) n FROM players WHERE json_extract(json,'$.isOnline')=1").get()!.n)
    };
    if(!this.db.isTransaction)this.counted={revision:this.playersRevision,...result};
    return result;
  }
  find(name: string): Player | undefined {
    const row = this.sql("SELECT json FROM players WHERE name=?").get(name);
    if (row) return JSON.parse(String(row.json));
  }
  // A passenger observation may revise the classification of recent moves.
  markPlayerChanged(name:string){
    this.dirty.add(name);
    if(!this.db.isTransaction)this.publishPlayers(false);
  }
  put(p: Player) {
    this.sql("INSERT INTO players VALUES(?,?) ON CONFLICT(name) DO UPDATE SET json=excluded.json").run(p.name, JSON.stringify(p));
    this.markPlayerChanged(p.name);
  }
  last(name: string) {
    const row = this.sql("SELECT " + fields + " FROM points WHERE name=? ORDER BY timestamp DESC,id DESC LIMIT 1").get(name);
    return row ? asPoint(row) : undefined;
  }
  insert(name: string, p: Point) {
    const r = this.sql("INSERT INTO points(name,world,x,y,z,timestamp,endTime,repeatCount,isBreak,sessionStart,ver) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(name, p.world, p.x, p.y, p.z, p.timestamp, p.endTime, p.repeatCount, +!!p.isBreak, p.sessionStart, this.heatRevision);
    this.pointCount++;
    return Number(r.lastInsertRowid);
  }
  trim(p: Player, cap: number) {
    const excess = p.pointsCount - cap;
    if (excess <= 0) return;
    const ids = "SELECT id FROM points WHERE name=? ORDER BY timestamp,id LIMIT ?";
    this.sql("INSERT OR REPLACE INTO removed(ver,id) SELECT ?,id FROM (" + ids + ")").run(this.heatRevision, p.name, excess);
    this.sql("DELETE FROM points WHERE id IN (" + ids + ")").run(p.name, excess);
    this.pointCount -= excess;
    p.pointsCount = cap;
  }
  closeSession(p: Player, log = true) {
    if (!p.isOnline) return;
    this.sql("UPDATE sessions SET endTime=? WHERE playerName=? AND endTime IS NULL").run(p.lastSeen, p.name);
    this.put(inactive(p));
    if (log) this.log("player_offline", p.name + " 离线", p.name, p.currentWorld);
  }
  stopAll(log = false) {
    for (const p of this.online()) this.closeSession(p, log);
  }
  resetVersion() {
    this.eventsRevision++;
    this.publicEventsRevision++;
    this.set("snapshotId", randomUUID());
    this.generation = Math.max(Date.now(), this.generation + 1);
    this.heatRevision++;
    this.db.exec("DELETE FROM removed");
  }
  clear() {
    this.db.exec("DELETE FROM players; DELETE FROM events;");
    this.set("alertThrough",0);
    this.pointCount = 0;
    this.resetVersion();
  }
  configure(next: MonitorSettings) {
    this.tx(() => {
      if (!next.autoTrack || next.targetUrl !== this.cfg.targetUrl) this.stopAll();
      if (this.cfg.autoTrack !== next.autoTrack) this.log(next.autoTrack ? "record_start" : "record_stop", next.autoTrack ? "已开始采集" : "已暂停采集");
      if (next.maxHistoryPointsPerPlayer !== this.cfg.maxHistoryPointsPerPlayer) {
        this.heatRevision++;
        for (const p of this.all()) if (p.pointsCount > next.maxHistoryPointsPerPlayer) {
          this.trim(p, next.maxHistoryPointsPerPlayer);
          this.put(p);
        }
        this.resetVersion();
      }
      this.cfg = next;
      this.set("settings", next);
    });
  }
  remove(name: string, mode: "delete" | "block" | "unblock") {
    this.tx(() => {
      const lower = name.toLowerCase();
      const list = this.cfg.blacklist.filter(n => n.toLowerCase() !== lower);
      if (mode === "block") list.push(name);
      if (mode !== "delete") {
        this.cfg = {
          ...this.cfg,
          blacklist: list
        };
        this.set("settings", this.cfg);
      }
      if (mode !== "unblock") {
        for (const p of this.all()) if (mode === "block" ? p.name.toLowerCase() === lower : p.name === name) {
          this.pointCount -= p.pointsCount;
          this.sql("DELETE FROM players WHERE name=?").run(p.name);
        }
        // Events have no FK. Remove matching activity even if the player
        // has already been deleted. Keep internal audit events separate.
        for(const row of this.sql("SELECT seq,json FROM events").all()){
          const event=JSON.parse(String(row.json));
          const n=event.playerName;
          if(event.type?.startsWith("player_") && typeof n==="string" &&
              (mode==="block"?n.toLowerCase()===lower:n===name))
            this.sql("DELETE FROM events WHERE seq=?").run(row.seq);
        }
        this.resetVersion();
      }
      this.log("system", name + {
        delete: " 的记录已删除",
        block: " 已屏蔽并清除记录",
        unblock: " 已解除屏蔽"
      }[mode]);
    });
  }

  // Elapsed time is always the observed interval, never callback count × current setting.
  observe(o: Observation, cfg: MonitorSettings, recovered=false) {
    const t = o.timestamp,
      end = o.endTime,
      n = o.name;
    let p = this.find(n);
    if (!p) {
      p = {
        name: n,
        account: o.account || n,
        firstSeen: t,
        lastSeen: t,
        currentSessionStart: null,
        totalOnlineSeconds: 0,
        totalDistanceTraveled: 0,
        totalAfkSeconds: 0,
        onlineMs: 0,
        idleMs: 0,
        sessionCount: 0,
        pointsCount: 0,
        currentWorld: o.world,
        isOnline: false,
        lastX: 0,
        lastY: 0,
        lastZ: 0,
        health: 20,
        armor: 0
      };
      this.put(p);
    }
    if (t < p.lastSeen) throw Error("时间戳顺序异常");
    const maxGap = Math.max(45000, cfg.pollIntervalSec * 2500);
    const gap = t-p.lastSeen;
    const identity = (!p.uuid || !o.uuid || p.uuid===o.uuid) &&
      (!p.account || !o.account || p.account.toLowerCase()===o.account.toLowerCase());
    const plausible = p.currentWorld===o.world && (p.unlocated || o.hidden ||
      Math.hypot(o.x-p.lastX,o.y-p.lastY,o.z-p.lastZ)<=cfg.teleportSpeedThreshold*gap/1000);
    const resume = recovered && identity && plausible && gap<=Math.max(180000,maxGap);
    if (p.isOnline && ((recovered ? !resume : gap>maxGap) ||
        o.sessionStart != null && o.sessionStart !== p.currentSessionStart)) this.closeSession(p, false);
    const fresh = !p.isOnline;
    if (fresh) {
      p.isOnline = true;
      p.currentSessionStart = t;
      p.sessionCount++;
      this.sql("INSERT INTO sessions VALUES(?,?,?,NULL,0,?,0)").run(n + "-" + t, n, t, o.world);
      this.log("player_online", n + " 上线", n, o.world);
    }
    const start = p.currentSessionStart!;
    const interrupted = !fresh && resume && gap>0;
    if(interrupted)this.sql("INSERT INTO session_gaps VALUES(?,?,?)").run(n+"-"+start,p.lastSeen,t);
    // Keep the original wall clock bounds for range queries and replay.
    const dt = end - (fresh || interrupted ? t : p.lastSeen);
    p.onlineMs += dt;
    const wasIdle = p.isAfk;
    const visible = !o.hidden && isValidCoordinate(o.x, o.z, o.world);
    let moved = 0,
      stationary = 0;
    if (visible) {
      const last = fresh ? undefined : this.last(n);
      const q: Point = {
        x: o.x,
        y: o.y,
        z: o.z,
        world: o.world,
        timestamp: t,
        endTime: end,
        repeatCount: o.repeatCount ?? 0,
        sessionStart: start,
        isBreak: fresh || interrupted || o.isBreak || p.unlocated || p.currentWorld !== o.world
      };
      const d = last ? distance(last, q) : 0;
      // Keep structural breaks separate from the adjustable playback speed filter.
      const teleport = last && d > cfg.teleportSpeedThreshold * (t - last.endTime) / 1000 &&
        !confirmsRide(last,q,last.endTime,t,this.sql("SELECT sample FROM rail_fixes WHERE pointId=? AND at BETWEEN ? AND ? ORDER BY at")
          .all(last.id!,last.endTime,t).map(row=>JSON.parse(String(row.sample))));
      if (last && !q.isBreak && !teleport && (d === 0 || d < cfg.minMovementThreshold)) {
        const before = last.endTime - last.timestamp;
        stationary = end - last.timestamp;
        const repeats = last.repeatCount + 1 + q.repeatCount;
        if (stationary >= AFK_MS) p.idleMs += stationary - (before >= AFK_MS ? before : 0);
        this.sql("UPDATE points SET endTime=?,repeatCount=?,ver=? WHERE id=?").run(end, repeats, this.heatRevision, last.id!);
      } else {
        this.insert(n, q);
        p.pointsCount++;
        moved = q.isBreak || teleport ? 0 : d;
        stationary = end - t;
        if (stationary >= AFK_MS) p.idleMs += stationary;
      }
      p.lastX = o.x;
      p.lastY = o.y;
      p.lastZ = o.z;
    } else {
      p.lastX = 0;
      p.lastZ = 0;
      p.lastY = o.y;
    }
    p.unlocated = !visible;
    p.isAfk = stationary >= AFK_MS;
    p.afkSeconds = p.isAfk ? Math.floor(stationary / 1000) : 0;
    if (!!wasIdle !== p.isAfk) this.log(p.isAfk ? "player_afk_start" : "player_afk_end", n + (p.isAfk ? " 开始挂机" : " 恢复活动"), n, o.world);
    p.totalOnlineSeconds = Math.floor(p.onlineMs / 1000);
    p.totalAfkSeconds = Math.floor(p.idleMs / 1000);
    p.totalDistanceTraveled += moved;
    this.sql("UPDATE sessions SET durationSeconds=?,distance=distance+? WHERE id=?").run((end - start) / 1000, moved, n + "-" + start);
    p.currentWorld = o.world;
    p.lastSeen = end;
    p.health = o.health ?? p.health;
    p.armor = o.armor ?? p.armor;
    p.account = o.account || p.account;
    p.uuid = normalizeUUID(o.uuid) || normalizeUUID(p.account) || p.uuid;
    this.trim(p, cfg.maxHistoryPointsPerPlayer);
    this.put(p);
  }
  poll(samples: Observation[], recovered=false) {
    this.tx(() => {
      const blocked = new Set(this.cfg.blacklist.map(n => n.toLowerCase()));
      const seen = new Set<string>();
      let heatChanged=false;
      for (const row of samples) {
        if (blocked.has(row.name.toLowerCase()) || seen.has(row.name)) continue;
        if(!heatChanged && !row.hidden && isValidCoordinate(row.x,row.z,row.world)){
          this.heatRevision++;
          heatChanged=true;
        }
        seen.add(row.name);
        this.observe(row, this.cfg, recovered);
      }
      for (const p of this.online()) if (!seen.has(p.name)) this.closeSession(p);
      if(heatChanged)this.sql("DELETE FROM removed WHERE ver<?").run(this.heatRevision - 120);
    });
  }
}
