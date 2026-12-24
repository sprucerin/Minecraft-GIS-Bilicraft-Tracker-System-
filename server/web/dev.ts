import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequestHandler } from "express";
import type { Connect } from "vite";

// Keep Vite's general file server and admin-only modules off the visitor port.
const adminSource = /\/(?:App|SettingsView|LearningPage|ModelReview|TrainingPanel|DataExport|PositionAlerts|TeleportZones|learning|learningQuery|learningReport|settings|TravelFilter|TeleportInfo|sampleOverlay)\.|\/components\/Performance\./i;
export function visitorFrontend(vite: Connect.Server): RequestHandler {
  return (req, res, next) => {
    const path = req.path;
    if (path === "/" || path === "/index.html" || path === "/@vite/client" || path === "/@react-refresh" ||
        path === "/node_modules/vite/dist/client/env.mjs" || path === "/node_modules/ol/ol.css" ||
        path === "/src/components/teleportInfo.css" || path === "/src/components/travelFilter.css" ||
        /^\/node_modules\/\.vite-visitor\/deps\/[\w.-]+\.js$/.test(path) ||
        (/^\/src\/(?:\w+\/)*[\w.-]+\.(?:tsx?|css|svg)$/.test(path) && !adminSource.test(path))) {
      vite(req, res, next);
      return;
    }
    next();
  };
}

function port(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) {
    throw Error("网站开发端口必须为 1 至 65535 的整数");
  }
  return Number(value);
}

export function webDevConfig(env: NodeJS.ProcessEnv) {
  const adminPort = port(env.GIS_WEB_ADMIN_PORT, 5174);
  const visitorPort = port(env.GIS_WEB_VISITOR_PORT, 5175);
  if (adminPort === visitorPort) throw Error("管理端和访客端不能使用同一端口");
  return {
    adminPort,
    visitorPort,
    dir: join(tmpdir(), "minecraft-gis-web-dev-" + adminPort)
  };
}
