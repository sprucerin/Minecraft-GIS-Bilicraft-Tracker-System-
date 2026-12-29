import {importLimitBytes} from "../src/shared.ts";
import {Library,validateArchive} from "./learning/storage.ts";
import {registerLearning} from "./learning/api.ts";
import {selection,candidates,exportData,displayZone} from "./exportSelection.ts";
import express, { type Request, type ErrorRequestHandler } from "express";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { AnalysisRegistry } from "./travel.ts";
import { jumpEndpoints, playersIn } from "./statistics.ts";
import { Store } from "./store.ts";
import { Backups, snapshot, restore } from "./backup.ts";
import { monitor } from "./performance.ts";
import { Poller } from "./poll.ts";
import { settings, label, object, teleportZones } from "./validation.ts";
import { heatmap, leaderCSV, rankingPlayers } from "./queries.ts";
import {eventPage,readStats,replayPacket} from "./readViews.ts";
import { Maps } from "./tiles.ts";
import {MapStorage} from "./mapStorage.ts";
import { createHash, randomUUID } from "node:crypto";
import { deleteAlert, positionAlerts, setRules } from "./positionAlerts.ts";
import { officialUUID } from "./remote.ts";
import { registerMapRoutes, route } from "./mapRoutes.ts";
import { createVisitorApp } from "./web/visitor.ts";
import { localOnly } from "./localOnly.ts";

export function createApp(dir: string) {
  mkdirSync(dir, {
    recursive: true
  });
  const file = join(dir, "tracker.sqlite");
  const store = new Store(file);
  const disk=new MapStorage(dir);
  const maps = new Maps(disk);
  const poller = new Poller(store,maps.remote),
    backups = new Backups(store, file, dir);
  const library=new Library(store,dir);
  backups.learning=()=>library.archive();
  const stats=monitor(store,poller,file);
  poller.metrics.attach(disk);
  const analysis = new AnalysisRegistry(maps.remote);
  const travelRule=(q:Request["query"])=>{
    const rule=analysis.rule(q,store.cfg.targetUrl,store.cfg.teleportZones);
    if(rule && q.model){
      const deployed=library.deployed;
      if(!deployed || q.model!==deployed.run.id+"."+deployed.mode)throw Error("模型已切换，请刷新状态");
      const p=deployed.run.profile;
      if(rule.speed!==p.speed || rule.displacement!==(p.displacement??Infinity) || rule.back!==p.back ||
        (rule.radius!==p.radius && rule.radius!==0) || !!rule.zones!==p.zones)throw Error("模型参数已变化，请刷新状态");
      rule.model=deployed;
    }
    return rule;
  };
  const app = express(),
    startTime = Date.now();
  let maintenance = false,
    stopping = false;
  app.disable("x-powered-by");
  app.use(stats.http.observe("admin"));
  const writable:express.RequestHandler=(req,res,next)=>{
    if (maintenance && req.method !== "GET") return void res.status(409).json({
      error: "数据库维护中，请稍后重试"
    });
    next();
  };
  app.use("/api",localOnly,writable);
  async function change(reason: "before-restore" | "before-clear" | "before-trim", fn: () => unknown) {
    if (maintenance || backups.running) throw Error("数据库正忙，请稍后重试");
    maintenance = true;
    try {
      poller.cancel(true);
      if (store.sql("SELECT 1 FROM players LIMIT 1").get() || library.marks.size || library.runs.length) await backups.save(reason);
      return fn();
    } finally {
      maintenance = false;
      if (!stopping) poller.start();
    }
  }
  app.post("/api/database/import", express.json({
    limit: importLimitBytes
  }), route(async (req, res) => {
    if (req.body?.schemaVersion !== 2) throw Error("只支持第 2 版 JSON 备份，请选择已转换的数据文件");
    const archive=req.body.learning===undefined?undefined:validateArchive(req.body.learning);
    const stats = await change("before-restore", () => {
      stopLearning();
      if(archive)library.open();
      const restored=restore(store,req.body,archive?()=>library.restore(archive):undefined);
      if(archive)library.reload();
      else library.activate("","manual");
      return restored;
    });
    res.json({
      stats
    });
  }));
  app.use(express.json({
    limit: "1mb"
  }));
  // A slow request body may have started before maintenance was acquired.
  app.use("/api",writable);
  const stopLearning=registerLearning(app,route,store,file,library,travelRule);
  app.get("/api/performance",(_req,res)=>{res.json({...stats.report(), tiles:maps.cache.report()})});
  let observedModel=library.deployed,modelRevision=1;
  app.get("/api/status", (req, res) => {
    const {
      autoTrack,
      autoBackupEnabled,
      autoBackupIntervalHours
    } = store.cfg;
    const counts = store.counts();
    const sameGeneration=Number(req.query.generation)===store.generation;
    if(observedModel!==library.deployed){observedModel=library.deployed;modelRevision++}
    res.json({
      settings: sameGeneration && Number(req.query.settingsRevision)===store.settingsRevision ? undefined : store.cfg,
      status: {
        snapshotId: store.snapshotId,
        modelRevision,
        analysisModel:sameGeneration && Number(req.query.modelRevision)===modelRevision?undefined:library.active,
        positionLimits:store.get("positionLimits",null),
        mapId: createHash("sha256").update(JSON.stringify([store.cfg.targetUrl, store.cfg.railwayUrl])).digest("hex"),
        isMonitoring: autoTrack && !maintenance,
        feed:poller.feed(),
        railMonitor:store.cfg.railwayUrl?poller.rides.status:undefined,
        lastPollTime: poller.lastPollTime,
        lastPollStatus: poller.lastPollStatus,
        errorMessage: poller.errorMessage,
        pollCount: poller.pollCount,
        totalTrackedPlayers: counts.total,
        totalDataPoints: store.pointCount,
        currentOnlineCount: counts.online,
        serverStartTime: startTime,
        autoBackupEnabled,
        autoBackupIntervalHours,
        nextAutoBackupTime: backups.next,
        lastAutoBackupTime: backups.last || null,
        lastAutoBackupFilename: backups.filename,
        backupWarning: backups.warning,
        revision: store.revision,
        playersRevision:store.playersRevision, eventsRevision:store.eventsRevision, settingsRevision:store.settingsRevision,
        heatRevision: store.heatRevision,
        generation: store.generation
      }
    });
  });
  app.get("/api/analysis/gates",route(async (_,res)=>res.json(await analysis.load(store.cfg.targetUrl))));
  for(const path of ["/api/statistics","/api/statistics/activity","/api/statistics/replay","/api/statistics/rail","/api/statistics/teleports"])app.get(path,route((req,res)=>
    readStats(store,stats,"admin",req,res,travelRule(req.query))));
  app.post("/api/position-alerts/rules",route((req,res)=>{
    res.json(setRules(store,req.body?.limits,req.body?.initial===true));
  }));
  app.post("/api/position-alerts", route(async (req,res) => {
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const page=await positionAlerts(store,req.body,controller.signal);
    if (!res.destroyed) res.json(page);
  }));
  app.delete("/api/position-alerts/:id",route((req,res)=>{
    if(String(req.body?.point?.id)!==req.params.id)throw Error("记录编号不匹配");
    res.json({deleted:deleteAlert(store,req.body)});
  }));
  app.get("/api/live", (_req, res) => {
    const players = store.online();
    res.json({
      players,
      count: players.length,
      timestamp: Date.now()
    });
  });
  app.get("/api/players/:name", (req, res) => {
    if (!store.find(req.params.name)) return void res.status(404).json({
      error: "找不到该玩家"
    });
    stats.sendJSON(res,stats.read("玩家轨迹",()=>replayPacket(store,req.params.name,req.query,travelRule(req.query),"admin")));
  });
  app.get("/api/player/:name/uuid", route(async (req, res) => {
    const name = label(req.params.name),
      p = store.find(name);
    if (!p) throw Error("找不到该玩家");
    const uuid = p.uuid || (await officialUUID(p.account));
    if (uuid && !p.uuid) {
      const current = store.find(name);
      if (current && !maintenance && current.account === p.account) store.tx(() => store.put({
        ...current,
        uuid
      }));
    }
    res.json({
      name,
      uuid: uuid ?? null
    });
  }));
  app.get("/api/heatmap/teleports",route(async (req,res)=>{
    const rule=travelRule(req.query);
    if(!rule)throw Error("缺少传送识别设置");
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const groups=await stats.readAsync("传送起终点",()=>jumpEndpoints(store,rule,controller.signal));
    if(!res.destroyed)res.json(groups);
  }));
  registerMapRoutes(app, { store, file, maps, stats }, "admin");
  app.get("/api/heatmap", (req, res) => {
    res.json(heatmap(store, req.query));
  });
  app.get("/api/events", (req, res) => {
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(req.query.limit) || 80)));
    const events = store.sql("SELECT json FROM events ORDER BY seq DESC LIMIT ?").all(limit).map(x => JSON.parse(String(x.json)));
    res.json(eventPage(events,req.query.after));
  });
  app.delete("/api/players/:name", (req, res) => {
    store.remove(label(req.params.name), "delete");
    res.json({
      success: true
    });
  });
  app.get("/api/blacklist", (_req, res) => {
    res.json({
      blacklist: store.cfg.blacklist
    });
  });
  for (const kind of ["add", "remove"]) app.post("/api/blacklist/" + kind, (req, res) => {
    store.remove(label(req.body?.playerName), kind === "add" ? "block" : "unblock");
    res.json({
      blacklist: store.cfg.blacklist
    });
  });
  app.post("/api/teleport-zones",route((req,res)=>{
    const current=store.cfg.teleportZones;
    const input=object(req.body);
    let next:typeof current;
    if(input.action==="add"){
      const [zone]=teleportZones([{...object(input.zone),id:randomUUID()}]);
      next=[...current,zone];
    }else if(input.action==="rename"){
      const id=label(input.id),name=label(input.name);
      const zone=current.find(z=>z.id===id);
      if(!zone || (input.previousName!==undefined && input.previousName!==zone.name))
        throw Error("传送区已变更，请刷新后重试");
      next=current.map(z=>z===zone?{...z,name}:z);
    }else if(input.action==="remove"){
      const id=label(input.id);
      next=current.filter(z=>z.id!==id);
      if(next.length===current.length)throw Error("传送区已变更，请刷新后重试");
    }else throw Error("无效的传送区操作");
    store.tx(()=>{
      store.cfg={...store.cfg,teleportZones:next};
      store.set("settings",store.cfg);
    });
    res.json({zones:next});
  }));
  app.post("/api/settings", route(async (req, res) => {
    const {base,...patch}=object(req.body);
    const current=store.cfg;
    if(base!==undefined){
      const token=object(base),original=object(token.values);
      const conflict=token.generation!==store.generation ||
        (token.revision!==store.settingsRevision && Object.keys(patch).some(k=>
          !Object.hasOwn(original,k) || original[k]!==current[k as keyof typeof current]));
      if(conflict)return void res.status(409).json({error:"其他页面已修改这些设置，草稿未保存。请放弃更改后按最新设置重新编辑。"});
    }else if(Object.keys(current).every(k=>Object.hasOwn(patch,k))){
      return void res.status(409).json({error:"旧版整表设置缺少版本信息，请刷新页面后重新编辑"});
    }
    const previousSlots=current.autoBackupSlots;
    const next = settings({
      ...patch,
      // Preserve the legacy counter baseline. Replay filters are read-only query parameters.
      teleportSpeedThreshold: store.cfg.teleportSpeedThreshold,
      teleportZones: store.cfg.teleportZones,
      blacklist: store.cfg.blacklist
    }, store.cfg);
    if(next.autoBackupSlots<previousSlots && backups.running)throw Error("正在备份，请稍后调整自动备份保留份数");
    if (next.maxHistoryPointsPerPlayer < store.cfg.maxHistoryPointsPerPlayer) {
      await change("before-trim", () => store.configure(next));
    } else {
      const changed = next.targetUrl !== store.cfg.targetUrl || next.pollIntervalSec !== store.cfg.pollIntervalSec || next.autoTrack !== store.cfg.autoTrack;
      const railChanged=next.railwayUrl!==store.cfg.railwayUrl;
      store.configure(next);
      if (changed && !stopping) poller.start();
      else if(railChanged && !stopping){poller.rides.cancel();poller.rides.start()}
    }
    if(next.autoBackupSlots<previousSlots)await backups.resize();
    res.json({
      settings: store.cfg
    });
  }));
  app.post("/api/clear", route(async (_req, res) => {
    await change("before-clear", () => store.tx(() => {
      store.clear();
      store.cfg = {
        ...store.cfg,
        autoTrack: false
      };
      store.set("settings", store.cfg);
    }));
    res.json({
      success: true
    });
  }));
  app.get("/api/export/players",route((req,res)=>{
    const filter=selection(req.query);
    res.json({from:filter.from,to:filter.to,players:candidates(store.db,filter)});
  }));
  app.get(["/api/database/export", "/api/export/json", "/api/export/csv"], route(async (req, res) => {
    const filter=selection(req.query);
    const csv = req.path.endsWith("csv");
    res.attachment("Minecraft-GIS-" + Date.now() + (csv ? ".csv" : ".json"));
    const full=!csv && !filter.names && filter.from===0 && filter.to===Number.MAX_SAFE_INTEGER;
    await pipeline(snapshot(file,csv,filter,full?library.archive():undefined),res);
  }));
  app.get("/api/export/leaderboards/csv",route((req,res)=>{
    const filter=selection(req.query),rule=travelRule(req.query);
    const players=rule===undefined ? exportData(store.db,filter).stats() :
      playersIn(store,filter.from,filter.to,false,rule).filter(p=>!filter.names || filter.names.has(p.name));
    res.attachment("Minecraft-GIS-rankings.csv").send(leaderCSV(rankingPlayers(store,players)));
  }));
  app.get("/api/backups/automatic-count",route(async (_req,res)=>res.json({count:(await backups.automaticFiles()).length})));
  app.post("/api/backups/trigger", route(async (req, res) => res.json({
    filename: await backups.save("manual",displayZone(req.body?.displayZone))
  })));
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: "接口不存在"
    });
  });
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const size = err.status === 413;
    const status = [409,413,429,502,503].includes(err.status) ? err.status : 400;
    res.status(status).json({
      error: size ? "导入文件超过 512 MiB" : err.type === "entity.parse.failed" ? "文件不是有效的 JSON，请确认没有误保存为网页" : String(err.message || "请求失败").slice(0, 200)
    });
  };
  app.use(errors);
  const timer = setInterval(() => {
    if (!maintenance && !stopping) void backups.automatic();
  }, 10000);
  timer.unref();
  poller.start();
  function beginShutdown() {
    stopping = true;
    stats.close();
    clearInterval(timer);
    poller.cancel();
    stopLearning();
  }
  return {
    app,
    visitor: (frontend?: express.RequestHandler, access?: express.RequestHandler) =>
      createVisitorApp({ store, file, maps, stats }, () => library.deployed, frontend, access),
    store,
    poller,
    backups,
    beginShutdown,
    close() {
      beginShutdown();
      maps.remote.close();
      maps.cache.clear();
      poller.metrics.flush();
      disk.close();
      store.tx(() => store.stopAll());
      store.db.close();
    }
  };
}
