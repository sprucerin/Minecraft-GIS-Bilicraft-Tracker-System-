import {displayZone,exportData,selection,type Selection} from "./exportSelection.ts";
import {hasEntryArrival} from "./sessionEntries.ts";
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
import { AFK_MS, importLimitBytes, normalizeUUID } from "../src/shared.ts";
import { isValidCoordinate,type RailFix } from "../src/types.ts";
const coord = (v: unknown) => number(v, -30000000, 30000000);

function railFixes(input:unknown,start:number):RailFix[] {
  if(input===undefined)return [];
  if(!Array.isArray(input))throw Error("乘车记录格式错误");
  let prev=start-1;
  return input.map(value=>{
    const r=object(value),at=time(r.time),run=time(r.run);
    if(at<=prev || run>at || typeof r.matched!=="boolean" ||
      r.end!==undefined && r.end!=="left" && r.end!=="gone" && r.end!=="lost")throw Error("乘车时间或状态无效");
    prev=at;
    let via:RailFix["via"];
    if(r.via!==undefined){
      if(!Array.isArray(r.via) || r.via.length>2048)throw Error("乘车路径无效");
      via=r.via.map(pair=>{
        if(!Array.isArray(pair) || pair.length!==2)throw Error("乘车路径坐标无效");
        return [coord(pair[0]),coord(pair[1])];
      });
    }
    if(r.express!==undefined && typeof r.express!=="boolean")throw Error("列车类型无效");
    return {run,time:at,x:coord(r.x),z:coord(r.z),matched:r.matched,via,end:r.end,
      express:r.express,lineId:r.lineId===undefined?undefined:label(r.lineId),lineName:r.lineName===undefined?undefined:label(r.lineName),
      origin:r.origin===undefined?undefined:label(r.origin),destination:r.destination===undefined?undefined:label(r.destination),
      station:r.station===undefined?undefined:label(r.station),kph:r.kph===undefined?undefined:number(r.kph,0,2000)};
  });
}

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
      const prefix=object(metadata[n]).railPrefix;
      if(prefix!==undefined){
        const src=object(prefix),fixes=railFixes(src.railFixes,0),first=fixes[0];
        if(!first || src.railOnly!==true || first.time!==src.timestamp ||
           (rows.length && fixes.at(-1)!.time>=time(object(rows[0]).timestamp)))throw Error("乘车边界无效");
        const anchor={railOnly:true,x:first.x,z:first.z,y:coord(src.y),world:label(src.world),
          timestamp:first.time,endTime:first.time,sessionStart:number(src.sessionStart,0,first.time,true),repeatCount:0,isBreak:true,railFixes:fixes};
        store.sql("INSERT INTO rail_prefix VALUES(?,?)").run(n,JSON.stringify(anchor));
      }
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
        if(object(row).clippedAfk!==undefined){
          if(object(row).clippedAfk!==true || object(row).isAfk!==true || endTime-q.timestamp>=AFK_MS)
            throw Error("裁剪挂机标记无效");
          store.sql("INSERT INTO clipped_idle VALUES(?)").run(through);
        }
        for(const fix of railFixes(object(row).railFixes,q.timestamp)){
          store.sql("INSERT INTO rail_fixes(pointId,at,sample) VALUES(?,?,?)").run(through,fix.time,JSON.stringify(fix));
        }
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
    let addEntry;
    for (const row of sessions) {
      const s = object(row),
        name = label(s.playerName);
      const p = store.find(name),
        start = time(s.startTime),
        end = time(s.endTime ?? p?.lastSeen);
      if (!p || end < start || end > p.lastSeen || start < p.firstSeen) throw Error("会话时间无效");
      add.run(name + "-" + start, name, start, end, (end - start) / 1000, label(s.world), number(s.distance));
      if(s.entryMeters!==undefined || s.entryAt!==undefined){
        const arrival=number(s.entryAt,start,end,true);
        if(!addEntry){
          // Only a deliberate replacement import needs to upgrade an old table.
          // clear() has emptied it, and any failed restore rolls back the DDL too.
          if(!hasEntryArrival(store))store.db.exec("ALTER TABLE session_entries ADD COLUMN arrival INTEGER NOT NULL");
          addEntry=store.sql("INSERT INTO session_entries(sessionId,arrival,meters) VALUES(?,?,?)");
        }
        addEntry.run(name+"-"+start,arrival,number(s.entryMeters,0,number(s.distance)));
      }
      if(s.gaps!==undefined){
        if(!Array.isArray(s.gaps))throw Error("会话缺失区间无效");
        let last=start;
        for(const pair of s.gaps){
          if(!Array.isArray(pair)||pair.length!==2)throw Error("会话缺失区间无效");
          const a=time(pair[0]),b=time(pair[1]);
          if(a<last||a>=b||b>end)throw Error("会话缺失区间无效");
          store.sql("INSERT INTO session_gaps VALUES(?,?,?)").run(name+"-"+start,a,b);
          last=b;
        }
      }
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

class PublishedBackupError extends Error {}

export function requireRestorable(bytes:number) {
  if(bytes>importLimitBytes)throw Object.assign(Error(
    "操作已停止，保护备份超过 512 MiB，无法通过网页恢复。原记录已保留，请先停机归档整个数据目录并验证恢复。"
  ),{status:409});
}

export class Backups {
  warning?:string;
  private retryAt=0;
  async automatic(){
    try{
      const due=this.next;
      if(this.running || !due || Date.now()<Math.max(due,this.retryAt) || !this.store.counts().total)return;
      await this.save("auto");
      this.retryAt=0;
      this.warning=undefined;
    }catch(error){
      this.retryAt=Date.now()+60000;
      this.warning=error instanceof PublishedBackupError ? error.message :
        "自动备份失败，请检查数据目录权限及可用磁盘空间";
      console.error(this.warning);
      // The database itself can be the failing resource.
      try{this.store.tx(()=>this.store.log("system",this.warning!))}
      catch{console.error("无法写入备份失败日志，已保留内存告警")}
    }
  }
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
  private async autoFolder(create=true){
    const folder=join(this.folder,"auto");
    for(const dir of [this.folder,folder]){
      if(create)await mkdir(dir,{recursive:true});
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
  async automaticFiles(){
    let folder:string;
    try{folder=await this.autoFolder(false)}
    catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw e}
    // Only completed files generated in our dedicated directory participate.
    // Keep the new snapshot even after a clock adjustment.
    const pattern=/^auto-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{6}\.json$/;
    return (await readdir(folder,{withFileTypes:true}))
      .filter(f=>f.isFile() && pattern.test(f.name)).map(f=>f.name).sort();
  }
  private async rotate(latest?:string){
    const names=await this.automaticFiles();
    const folder=join(this.folder,"auto");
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
      // Only a protection snapshot gates a destructive change. Never apply
      // the browser limit to an ordinary manual or scheduled archive.
      if(reason.startsWith("before-"))requireRestorable(file.bytesWritten);
      await rename(path + ".tmp", path);
      created=false;
      const done = Date.now();
      // Even if metadata fails, don't fill the disk with another copy each minute.
      this.last = done;
      this.filename = filename;
      try{
        this.store.tx(() => {
          this.store.set("lastBackup", done);
          this.store.set("lastFile", filename);
          this.store.log(reason === "auto" ? "auto_backup" : "manual_backup", "备份已保存 · " + filename);
        });
      }catch{throw new PublishedBackupError("备份文件已写入，但备份信息未能保存，请检查数据库写入状态")}
      if(reason==="auto"){
        try{await this.rotate(filename)}
        catch{throw new PublishedBackupError("自动备份已保存，但旧备份清理失败，请检查目录权限")}
      }
      return filename;
    } finally {
      if(created)await unlink(path + ".tmp").catch(() => {});
      this.running = false;
    }
  }
}
