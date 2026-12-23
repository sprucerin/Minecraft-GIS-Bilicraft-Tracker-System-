import {Library,validateArchive} from "./learning/storage.ts";
import {registerLearning} from "./learning/api.ts";
import {selection,candidates,exportData,displayZone} from "./exportSelection.ts";
import express, { type RequestHandler, type Response, type Request, type ErrorRequestHandler } from "express";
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
import { heatmap, trajectory, leaderCSV, statistics, activity } from "./queries.ts";
import { Maps } from "./tiles.ts";
import { createHash, randomUUID } from "node:crypto";
import { deleteAlert, positionAlerts, setRules } from "./positionAlerts.ts";
import {heatFeed} from "./heatFeed.ts";
import { viewport, areaStats } from "./view.ts";
import { landmarks, railway, logoData, officialUUID } from "./remote.ts";

function route(fn: (req: Request, res: Response) => unknown): RequestHandler {
  return (req, res, next) => {
    Promise.resolve().then(() => fn(req, res)).catch(next);
  };
}

export function createApp(dir: string) {
  mkdirSync(dir, {
    recursive: true
  });
  const file = join(dir, "tracker.sqlite");
  const store = new Store(file),
    poller = new Poller(store),
    backups = new Backups(store, file, dir);
  const library=new Library(store,dir);
  backups.learning=()=>library.archive();
  const stats=monitor(store,poller,file);
  const maps = new Maps();
  const analysis = new AnalysisRegistry();
  const travelRule=(q:Request["query"])=>{
    const rule=analysis.rule(q,store.cfg.targetUrl,store.cfg.teleportZones,store.cfg.railwayUrl);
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
    retry = 0;
  app.disable("x-powered-by");
  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(req.hostname) || req.headers["sec-fetch-site"] === "cross-site" || req.headers.origin && req.headers.origin !== "http://" + req.headers.host) return void res.status(403).json({
      error: "仅允许本机同源访问"
    });
    if (maintenance && req.method !== "GET") return void res.status(409).json({
      error: "数据库维护中，请稍后重试"
    });
    next();
  });
  async function change(reason: "before-restore" | "before-clear" | "before-trim", fn: () => unknown) {
    if (maintenance || backups.running) throw Error("数据库正忙，请稍后重试");
    maintenance = true;
    poller.cancel();
    try {
      if (store.sql("SELECT 1 FROM players LIMIT 1").get() || library.marks.size || library.runs.length) await backups.save(reason);
      return fn();
    } finally {
      maintenance = false;
      poller.start();
    }
  }
  app.post("/api/database/import", express.json({
    limit: "512mb"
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
  const stopLearning=registerLearning(app,route,store,file,library,travelRule);
  app.get("/api/performance",(_req,res)=>{res.json({...stats.report(), tiles:maps.cache.report()})});
  app.get("/api/status", (_req, res) => {
    const {
      autoTrack,
      autoBackupEnabled,
      autoBackupIntervalHours
    } = store.cfg;
    const counts = store.counts();
    res.json({
      settings: store.cfg,
      status: {
        snapshotId: store.snapshotId,
        analysisModel:library.active,
        positionLimits:store.get("positionLimits",null),
        mapId: createHash("sha256").update(JSON.stringify([store.cfg.targetUrl, store.cfg.railwayUrl])).digest("hex"),
        isMonitoring: autoTrack && !maintenance,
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
        revision: store.revision,
        heatRevision: store.heatRevision,
        generation: store.generation
      }
    });
  });
  app.get("/api/players", (_req, res) => {
    res.json(stats.read("玩家列表",()=>store.all().sort((a, b) => b.lastSeen - a.lastSeen)));
  });
  app.get("/api/analysis/rail",route(async (_,res)=>res.json(await analysis.loadRail(store.cfg.railwayUrl))));
  app.get("/api/analysis/gates",route(async (_,res)=>res.json(await analysis.load(store.cfg.targetUrl))));
  app.get("/api/statistics", (req, res) => {
    res.json(stats.read("时段统计",()=>statistics(store, req.query, travelRule(req.query))));
  });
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
  app.get("/api/statistics/activity", (req, res) => {
    res.json(stats.read("活动统计",()=>activity(store, req.query, travelRule(req.query))));
  });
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
    res.json(stats.read("玩家轨迹",()=>trajectory(store, req.params.name, req.query, travelRule(req.query))));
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
    if(!rule)throw Error("缺少传送判定设置");
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const groups=await stats.readAsync("传送起终点",()=>jumpEndpoints(store,rule,controller.signal));
    if(!res.destroyed)res.json(groups);
  }));
  app.get("/api/heatmap/live",route(async (req,res)=>{
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const packet=await stats.readAsync("动态热力图",()=>heatFeed(file,store,req.query,controller.signal));
    if(!res.destroyed)res.type("application/octet-stream").end(packet);
  }));
  app.get("/api/heatmap/view", (req, res) => {
    res.json(stats.read("热力视野",()=>viewport(store, req.query)));
  });
  app.get("/api/heatmap/area", route(async (req,res)=>{
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const result=await stats.readAsync("区域统计",()=>areaStats(store,req.query,controller.signal));
    if (!res.destroyed) res.json(result);
  }));
  app.get("/api/heatmap", (req, res) => {
    res.json(heatmap(store, req.query));
  });
  app.get("/api/events", (req, res) => {
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(req.query.limit) || 80)));
    const events = store.sql("SELECT json FROM events ORDER BY seq DESC LIMIT ?").all(limit).map(x => JSON.parse(String(x.json)));
    res.json({
      events
    });
  });
  app.get("/api/basemap", route(async (req, res) => {
    res.json(await maps.describe(store.cfg, label(req.query.world), req.query.refresh === "1"));
  }));
  app.get("/api/tiles/:key/:depth/:x/:z", route(async (req, res) => {
    const {
      key,
      depth,
      x,
      z
    } = req.params;
    const cancel = new AbortController();
    res.once("close", () => cancel.abort());
    try {
      const image = await maps.image(store.cfg, key, Number(depth), Number(x), Number(z), cancel.signal);
      res.set("Content-Type", image.mime).set("X-Content-Type-Options", "nosniff").set("Cache-Control", "private, max-age=120").send(image.bytes);
    } catch (e) {
      if ((e as {status?:number}).status !== 404) throw e;
      res.set("Cache-Control","private, max-age=45").status(204).end();
    }
  }));
  app.get("/api/markers", route(async (req, res) => res.json(await landmarks(label(req.query.world), store.cfg.targetUrl, req.query.refresh === "1"))));
  app.get("/api/railway/systems/logo", route(async (req,res) => {
    const id = label(req.query.id);
    const systems = await railway("systems",store.cfg.railwayUrl);
    const logo = Array.isArray(systems) && logoData(systems.find(s=>s?.id===id)?.logoUrl);
    if (!logo) return res.sendStatus(404);
    res.set("Cache-Control","private, max-age=300").set("X-Content-Type-Options","nosniff")
      .type(logo.mime).send(Buffer.from(logo.body,"base64"));
  }));
  app.get("/api/railway/:kind", route(async (req,res) => {
    const kind=label(req.params.kind);
    const data=await railway(kind,store.cfg.railwayUrl,req.query.refresh==="1");
    const payload=kind==="systems" && req.query.summary==="1" && Array.isArray(data)?data.map(s=>({id:s?.id,name:s?.name,hasLogo:!!logoData(s?.logoUrl)})):data;
    res.set("Cache-Control","private, no-cache").json(payload);
  }));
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
    const previousSlots=store.cfg.autoBackupSlots;
    const next = settings({
      ...object(req.body),
      // Preserve the legacy counter baseline. Replay filters are read-only query parameters.
      teleportSpeedThreshold: store.cfg.teleportSpeedThreshold,
      teleportZones: store.cfg.teleportZones,
      blacklist: store.cfg.blacklist
    }, store.cfg);
    if(next.autoBackupSlots<previousSlots && backups.running)throw Error("正在备份，请稍后调整槽位");
    if (next.maxHistoryPointsPerPlayer < store.cfg.maxHistoryPointsPerPlayer) {
      await change("before-trim", () => store.configure(next));
    } else {
      const changed = next.targetUrl !== store.cfg.targetUrl || next.pollIntervalSec !== store.cfg.pollIntervalSec || next.autoTrack !== store.cfg.autoTrack;
      store.configure(next);
      if (changed) poller.start();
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
    res.attachment("Minecraft-GIS-rankings.csv").send(leaderCSV(players));
  }));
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
    if (maintenance || backups.running || !backups.next || Date.now() < Math.max(backups.next, retry) || !store.counts().total) return;
    void backups.save("auto").catch(err => {
      retry = Date.now() + 60000;
      console.error(err);
      store.log("system", "自动备份失败，请检查可用磁盘空间");
    });
  }, 10000);
  timer.unref();
  poller.start();
  return {
    app,
    store,
    poller,
    backups,
    close() {
      stopLearning();
      clearInterval(timer);
      poller.cancel();
      store.tx(() => store.stopAll());
      store.db.close();
    }
  };
}
