import express, { type ErrorRequestHandler } from "express";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { VisitorSummary } from "../../src/visitor.ts";
import type { Deployed } from "../learning/predict.ts";
import { registerMapRoutes, route, type MapServices } from "../mapRoutes.ts";
import { activity, statistics, trajectory } from "../queries.ts";
import { officialUUID } from "../remote.ts";
import { playbackRules } from "./playback.ts";
import { localOnly } from "../localOnly.ts";

// Never mount the administration app, its body parsers or its static files here.
export function createVisitorApp(services: MapServices, deployed: () => Deployed | undefined,
  frontend?: express.RequestHandler, access: express.RequestHandler = localOnly) {
  const { store, stats } = services;
  const rules = playbackRules(store, deployed);
  const app = express();
  app.disable("x-powered-by");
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
  app.get("/api/public/status", (_req, res) => {
    const { targetUrl, railwayUrl } = store.cfg;
    const data: VisitorSummary = {
      status: {
        ...summary(), snapshotId: store.snapshotId, generation: store.generation,
        revision: store.revision, heatRevision: store.heatRevision,
        mapId: createHash("sha256").update(JSON.stringify([targetUrl, railwayUrl])).digest("hex")
      },
      map: { markers: !!targetUrl, railway: !!railwayUrl },
      viewRevision: rules.version(), defaultSensitivity: rules.defaultSensitivity()
    };
    res.json(data);
  });
  app.get("/api/players", (_req, res) => {
    res.json(store.all().sort((a, b) => b.lastSeen - a.lastSeen));
  });
  app.get("/api/player/:name/uuid", route(async (req, res) => {
    const player = store.find(req.params.name);
    if (!player) return res.sendStatus(404);
    // Unlike the local UUID endpoint, never update the player record here.
    res.json({ name: player.name, uuid: player.uuid || await officialUUID(player.account) || null });
  }));
  app.get("/api/events", (_req, res) => {
    const events = store.sql("SELECT json FROM events ORDER BY seq DESC LIMIT 500").all()
      .map(row => JSON.parse(String(row.json)))
      .filter(e => ["player_online", "player_offline", "player_afk_start", "player_afk_end"].includes(e.type));
    res.json({ events: events.slice(0, 80) });
  });
  app.use(["/api/statistics", "/api/players/"], (req, res, next) => {
    const allowed = ["world", "timeRange", "customStartTime", "customEndTime", "timeZone", "player"];
    if (Object.keys(req.query).some(key => !allowed.includes(key))) {
      res.status(400).json({ error: "不支持该查询参数" });
      return;
    }
    next();
  });
  app.get("/api/players/:name", route(async (req, res) => {
    const rule = await rules.read();
    if (!store.find(req.params.name)) return res.sendStatus(404);
    const result = stats.read("玩家轨迹", () => trajectory(store, req.params.name, req.query, rule, "visitor"));
    res.json({ trajectory: result.trajectory, sessions: result.sessions });
  }));
  app.get("/api/statistics", route(async (req, res) => {
    const rule = await rules.read();
    res.json(stats.read("时段统计", () => statistics(store, req.query, rule)));
  }));
  app.get("/api/statistics/activity", route(async (req, res) => {
    const rule = await rules.read();
    const data = stats.read("活动统计", () => activity(store, req.query, rule));
    res.json("sessions" in data ? { sessions: data.sessions, activity: data.activity } : data);
  }));
  registerMapRoutes(app, services, "visitor");
  if (frontend) {
    app.use(frontend);
  } else {
    app.get(["/", "/index.html"], (_req, res) => res.sendFile(resolve("dist/visitor/index.html")));
    app.use("/assets", express.static(resolve("dist/visitor/assets"), { redirect: false, index: false }));
  }
  app.use((_req, res) => {
    res.status(404).json({ error: "接口不存在" });
  });
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = [400, 409, 429, 502, 503].includes(error.status) ? error.status : 503;
    res.status(status).json({ error: "暂时无法读取数据，请稍后重试" });
  };
  app.use(errors);
  return app;
}
