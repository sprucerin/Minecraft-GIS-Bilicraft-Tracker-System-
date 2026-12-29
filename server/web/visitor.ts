import express, { type ErrorRequestHandler } from "express";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { VisitorSummary } from "../../src/visitor.ts";
import type { Deployed } from "../learning/predict.ts";
import { registerMapRoutes, route, type MapServices } from "../mapRoutes.ts";
import {eventPage,readStats,replayPacket} from "../readViews.ts";
import { officialUUID } from "../remote.ts";
import { playbackRules } from "./playback.ts";
import { localOnly } from "../localOnly.ts";

// Never mount the administration app, its body parsers or its static files here.
export function createVisitorApp(services: MapServices, deployed: () => Deployed | undefined,
  frontend?: express.RequestHandler, access: express.RequestHandler = localOnly) {
  const { store, stats } = services;
  const rules = playbackRules(store, deployed,services.maps.remote);
  const app = express();
  app.disable("x-powered-by");
  app.use(stats.http.observe("visitor"));
  app.use(access);
  app.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    res.set("Allow", "GET, HEAD").status(405).json({ error: "访客仅可读取" });
  });
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  function summary() {
    const { total, online } = store.counts();
    return {
      totalTrackedPlayers: total,
      currentOnlineCount: online,
      totalDataPoints: store.pointCount
    };
  }
  app.get("/api/public/summary", (_req, res) => res.json(summary()));
  app.get("/api/public/status", (req, res) => {
    stats.http.browser(req.get("X-MGIS-Tab"),req.get("X-MGIS-Map-Ms"));
    const { targetUrl, railwayUrl } = store.cfg;
    const data: VisitorSummary = {
      status: {
        ...summary(), feed:stats.feed(), snapshotId: store.snapshotId, generation: store.generation,
        revision: store.revision, heatRevision: store.heatRevision,
        playersRevision:store.playersRevision, eventsRevision:store.publicEventsRevision,
        mapId: createHash("sha256").update(JSON.stringify([targetUrl, railwayUrl])).digest("hex")
      },
      map: { markers: !!targetUrl, railway: !!railwayUrl },
      viewRevision: rules.version(), jumpThreshold: rules.jumpThreshold()
    };
    res.json(data);
  });
  app.get("/api/player/:name/uuid", route(async (req, res) => {
    const player = store.find(req.params.name);
    if (!player) return res.sendStatus(404);
    // Unlike the local UUID endpoint, never update the player record here.
    res.json({ name: player.name, uuid: player.uuid || await officialUUID(player.account) || null });
  }));
  app.get("/api/events", (req, res) => {
    const events = store.sql("SELECT json FROM events ORDER BY seq DESC LIMIT 500").all()
      .map(row => JSON.parse(String(row.json)))
      .filter(e => ["player_online", "player_offline", "player_afk_start", "player_afk_end"].includes(e.type));
    res.json(eventPage(events.slice(0,80),req.query.after));
  });
  app.use(["/api/statistics", "/api/players/"], (req, res, next) => {
    const path=req.originalUrl.split("?")[0];
    const allowed = path==="/api/players" ? ["since","sync","generation"] :
      path==="/api/statistics/replay"?["since","cursor"]:
      ["world", "timeRange", "customStartTime", "customEndTime", "timeZone", "player","cursor","sync"];
    if(path==="/api/statistics")allowed.push("roster");
    if (Object.keys(req.query).some(key => !allowed.includes(key))) {
      res.status(400).json({ error: "不支持该查询参数" });
      return;
    }
    next();
  });
  app.get("/api/players/:name", route(async (req, res) => {
    const rule = await rules.read();
    if (!store.find(req.params.name)) return res.sendStatus(404);
    stats.sendJSON(res,stats.read("玩家轨迹",()=>replayPacket(store,req.params.name,req.query,rule,"visitor")));
  }));
  for(const path of ["/api/statistics","/api/statistics/activity","/api/statistics/replay","/api/statistics/rail","/api/statistics/teleports"])app.get(path,route(async(req,res)=>{
    await readStats(store,stats,"visitor",req,res,path==="/api/statistics/rail"?undefined:await rules.read());
  }));
  registerMapRoutes(app, services, "visitor");
  if (frontend) {
    app.use(frontend);
  } else {
    app.get(["/", "/index.html"], (_req, res) => res.set("Cache-Control","no-cache").sendFile(resolve("dist/visitor/index.html")));
    app.use("/assets", express.static(resolve("dist/visitor/assets"), {
      redirect:false,index:false,setHeaders:res=>res.setHeader("Cache-Control","private, max-age=31536000, immutable")
    }));
  }
  app.use((_req, res) => {
    res.status(404).json({ error: "接口不存在" });
  });
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    // The browser may cancel a compressed response after its headers went out.
    if(res.destroyed || res.headersSent){res.destroy();return}
    const status = [400, 409, 429, 502, 503].includes(error.status) ? error.status : 503;
    res.status(status).json({ error: "暂时无法读取数据，请稍后重试" });
  };
  app.use(errors);
  return app;
}
