import {displayZone,exportData,selection,type Selection} from "./exportSelection.ts";
import {normalizedLimits,outOfBounds,type Limits} from "../src/positionAlerts.ts";
import { DatabaseSync } from "node:sqlite";
import { createWriteStream } from "node:fs";
import { mkdir, rename, unlink, readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { Store, inactive, type Player } from "./store.ts";
import { label, number, time, object, settings } from "./validation.ts";
import { normalizeUUID } from "../src/shared.ts";
import { isValidCoordinate } from "../src/types.ts";
const coord = (v: unknown) => number(v, -30000000, 30000000);

function point(value: unknown) {
  const q = object(value);
  return {
    x: coord(q.x),
    y: coord(q.y ?? 64),
    z: coord(q.z),
    world: label(q.world),
    timestamp: time(q.timestamp),
    repeatCount: number(q.repeatCount ?? 0, 0, 1e9, true),
    isBreak: !!q.isBreak,
    endTime: q.endTime == null ? undefined : time(q.endTime),
    sessionStart: q.sessionStart == null ? undefined : time(q.sessionStart)
  };
}

function readPlayer(name: string, x: unknown): Player {
  const p = object(x),
    onlineMs = time(p.onlineMs),
    idleMs = time(p.idleMs);
  const firstSeen = time(p.firstSeen),
    lastSeen = time(p.lastSeen);
  if (idleMs > onlineMs || firstSeen > lastSeen || onlineMs > lastSeen - firstSeen || p.name !== name) throw Error("累计时长或玩家身份异常");
  return inactive({
    name,
    account: label(p.account),
    unlocated: !isValidCoordinate(coord(p.lastX), coord(p.lastZ), label(p.currentWorld)),
    uuid: normalizeUUID(p.uuid),
    firstSeen,
    lastSeen,
    onlineMs,
    idleMs,
    totalOnlineSeconds: Math.floor(onlineMs / 1000),
    totalAfkSeconds: Math.floor(idleMs / 1000),
    totalDistanceTraveled: number(p.totalDistanceTraveled),
    sessionCount: number(p.sessionCount, 0, 1e9, true),
    currentSessionStart: null,
    isOnline: false,
    currentWorld: label(p.currentWorld),
    lastX: coord(p.lastX),
    lastY: coord(p.lastY),
    lastZ: coord(p.lastZ),
    health: number(p.health),
    armor: number(p.armor),
    pointsCount: number(p.pointsCount, 0, 1e8, true)
  });
}

// Explicit replacement. No input is merged into a live player, even on an exception.


export function restore(store: Store, data: unknown, restoreLearning?:()=>void) {
  const root = object(data);
  if (root.schemaVersion !== 2) throw Error("只支持第 2 版 JSON 备份，请选择已转换的数据文件");
  const paths = object(root.trajectories),
    metadata = object(root.stats);
  const sessions = root.sessions;
  if (!Array.isArray(sessions) || Object.keys(metadata).length !== Object.keys(paths).length) throw Error("备份缺少会话或玩家");
  const source=object(root.settings);
  if(root.configurationVersion!==undefined && root.configurationVersion!==1)throw Error("不支持此备份配置版本");
  const extended=root.configurationVersion===1;
  const zone=extended?displayZone(root.displayZone):undefined;
  const limits=extended ? (root.positionLimits==null?null:normalizedLimits(root.positionLimits))
    : store.get<Limits|null>("positionLimits",null);
  const cfg=settings({
    ...source,
    teleportZones:source.teleportZones===undefined?store.cfg.teleportZones:source.teleportZones,
    ...(extended && source.mapBlocksPerPixel!==undefined?{}:{
      targetUrl:store.cfg.targetUrl,railwayUrl:store.cfg.railwayUrl,mapBlocksPerPixel:store.cfg.mapBlocksPerPixel
    }),
    autoTrack:false
  });
  let count = 0,
    maxLength = cfg.maxHistoryPointsPerPlayer;
  return store.tx(() => {
    store.clear();
    if(limits)store.set("positionLimits",limits);
    else store.sql("DELETE FROM metadata WHERE key='positionLimits'").run();
    const addAlert=store.sql("INSERT INTO alert_points(pointId) VALUES(?)");
    let through=0,alerts=0;
    const counts = new Map<string, number>();
    for (const [key, rows] of Object.entries(paths)) {
      const n = label(key);
      if (!Array.isArray(rows) || n !== key || !Object.hasOwn(metadata, n)) throw Error("无效的轨迹列表");
      // An existing blacklist suppresses future collection. Preserve every player
      // explicitly included in the snapshot, including players with no positions.
      const p = readPlayer(n, metadata[n]);
      if (p.pointsCount !== rows.length) throw Error("轨迹点数与统计不符");
      store.put(p);
      let last = p.firstSeen;
      for (const row of rows) {
        const q = point(row);
        const endTime = time(q.endTime),
          sessionStart = time(q.sessionStart);
        if (q.timestamp < last || q.timestamp > endTime || endTime > p.lastSeen || sessionStart > q.timestamp || sessionStart < p.firstSeen || !isValidCoordinate(q.x, q.z, q.world)) throw Error("无效坐标或时间段");
        through=store.insert(n, {
          ...q,
          endTime,
          sessionStart
        });
        // IDs change on restore. Check every flag against the imported rule
        // while the point is already in hand, without scanning the table again.
        const match=outOfBounds(limits,q);
        if(extended && (object(row).positionAlert??false)!==match)throw Error("异常位置与告警范围不符");
        if(match){addAlert.run(through);alerts++}
        last = endTime;
      }
      count++;
      maxLength = Math.max(maxLength, p.pointsCount);
    }
    if(extended && root.positionAlertCount!==alerts)throw Error("异常位置数量不符");
    store.set("alertThrough",through);
    const add = store.sql("INSERT INTO sessions VALUES(?,?,?,?,?,?,?)");
    for (const row of sessions) {
      const s = object(row),
        name = label(s.playerName);
      const p = store.find(name),
        start = time(s.startTime),
        end = time(s.endTime ?? p?.lastSeen);
      if (!p || end < start || end > p.lastSeen || start < p.firstSeen) throw Error("会话时间无效");
      add.run(name + "-" + start, name, start, end, (end - start) / 1000, label(s.world), number(s.distance));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    for (const p of store.all()) if (p.sessionCount !== (counts.get(p.name) ?? 0)) throw Error("玩家会话数量不匹配");
    store.cfg = settings({
      ...cfg,
      maxHistoryPointsPerPlayer: maxLength
    });
    store.set("settings", store.cfg);
    restoreLearning?.();
    store.log("data_import", `已恢复 ${count} 名玩家、${store.pointCount} 个点`);
    return {
      displayZone:zone,
      playersCount: count,
      totalPoints: store.pointCount
    };
  });
}
function* parts(data: ReturnType<typeof exportData>,learning?:unknown) {
  const {cfg,limits,zone}=data;
  const header={schemaVersion:2,learning,configurationVersion:1,exportedAt:Date.now(),settings:cfg,positionLimits:limits,displayZone:zone};
  yield JSON.stringify(header).slice(0,-1)+',"stats":{';
  let sep = "";
  for (const p of data.stats()) {
    yield sep + JSON.stringify(p.name) + ":" + JSON.stringify(p);
    sep = ",";
  }
  yield '},"trajectories":{';
  sep = "";
  let alerts=0;
  for (const name of data.selected) {
    yield sep + JSON.stringify(name) + ":[";
    sep = ",";
    let delim = "";
    for (const p of data.points(name)) {
      const match=outOfBounds(limits,p);
      if(match)alerts++;
      yield delim + JSON.stringify(match?{...p,positionAlert:true}:p);
      delim = ",";
    }
    yield "]";
  }
  yield '},"positionAlertCount":'+alerts+',"sessions":[';
  sep = "";
  for (const s of data.sessions()) {
    yield sep + JSON.stringify(s);
    sep = ",";
  }
  yield "]}";
}
export async function* snapshot(file: string, csv = false, filter:Selection=selection(),learning?:unknown) {
  const db = new DatabaseSync(file, {
    readOnly: true
  });
  try {
    db.exec("BEGIN");
    let buffer = "";
    const data=exportData(db,filter);
    for (const piece of csv ? csvRows(data) : parts(data,learning)) {
      buffer += piece;
      if (buffer.length >= 65536) {
        yield buffer;
        buffer = "";
        await new Promise<void>(r => setImmediate(r));
      }
    }
    if (buffer) yield buffer;
  } finally {
    db.close();
  }
}
export const cell = (s: unknown) => '"' + String(s ?? "").replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"';
function* csvRows(data:ReturnType<typeof exportData>) {
  yield "\uFEFFplayerName,world,x,y,z,timestamp,endTime,repeatCount,isBreak\r\n";
  for (const name of data.selected)for(const r of data.points(name)) {
    yield [cell(name), cell(r.world), r.x, r.y, r.z, new Date(Number(r.timestamp)).toISOString(), new Date(Number(r.endTime)).toISOString(), r.repeatCount, +!!r.isBreak].join(",") + "\r\n";
  }
}

export class Backups {
  store: Store;
  file: string;
  folder: string;
  last: number;
  filename: string | null;
  start: number;
  running = false;
  learning?:()=>unknown;
  constructor(store: Store, file: string, dir: string) {
    this.store = store;
    this.file = file;
    this.folder = join(dir, "backups");
    this.last = store.get("lastBackup", 0);
    this.filename = store.get<string | null>("lastFile", null);
    this.start = store.get("backupStart", Date.now());
    store.set("backupStart", this.start);
  }
  get next() {
    return this.store.cfg.autoBackupEnabled ? (this.last || this.start) + this.store.cfg.autoBackupIntervalHours * 3600000 : null;
  }
  private async autoFolder(){
    const folder=join(this.folder,"auto");
    for(const dir of [this.folder,folder]){
      await mkdir(dir,{recursive:true});
      const info=await lstat(dir);
      if(!info.isDirectory() || info.isSymbolicLink())throw Error("自动备份目录必须是本地普通文件夹");
    }
    return folder;
  }
  async resize(){
    if(this.running)throw Error("正在备份，请稍后调整自动备份保留份数");
    this.running=true;
    try{await this.rotate()}finally{this.running=false}
  }
  private async rotate(latest?:string){
    const folder=await this.autoFolder();
    // Only completed files generated in our dedicated directory participate.
    // Keep the new snapshot even after a clock adjustment.
    const pattern=/^auto-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{6}\.json$/;
    const names=(await readdir(folder,{withFileTypes:true}))
      .filter(f=>f.isFile() && pattern.test(f.name)).map(f=>f.name).sort();
    const keep=this.store.cfg.autoBackupSlots;
    let excess=names.length-keep;
    for(const name of names){
      if(excess<=0)break;
      if(name===latest)continue;
      await unlink(join(folder,name));
      excess--;
    }
  }
  async save(reason: "manual" | "auto" | "before-restore" | "before-clear" | "before-trim", zone?:string) {
    if (this.running) throw Error("正在备份，请稍后重试");
    this.running = true;
    const filename = reason + "-" + new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID().slice(0, 6) + ".json";
    const path = reason==="auto"?join(this.folder,"auto",filename):join(this.folder,filename);
    let created=false;
    try {
      if(reason==="auto")await this.autoFolder();
      else await mkdir(this.folder,{recursive:true});
      const file=createWriteStream(path+".tmp",{flags:"wx",flush:true});
      file.once("open",()=>{created=true});
      await pipeline(Readable.from(snapshot(this.file,false,{...selection(),zone},this.learning?.())),file);
      await rename(path + ".tmp", path);
      created=false;
      const done = Date.now();
      this.store.tx(() => {
        this.store.set("lastBackup", done);
        this.store.set("lastFile", filename);
        this.store.log(reason === "auto" ? "auto_backup" : "manual_backup", "备份已保存 · " + filename);
      });
      this.last = done;
      this.filename = filename;
      if(reason==="auto")await this.rotate(filename);
      return filename;
    } finally {
      if(created)await unlink(path + ".tmp").catch(() => {});
      this.running = false;
    }
  }
}
