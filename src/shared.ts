import {breakReason,type TravelRule} from "./travel.ts";
import type { HeatmapFilterOptions, MonitorSettings, PlayerStats, PlayerTrajectoryPoint } from "./types.ts";
import { defaultExportLimit } from "./mapSource.ts";
export const importLimitBytes = 512 * 1024 * 1024;
export const AFK_MS = 60_000;
export const defaults: MonitorSettings = {
  autoTrack: false,
  targetUrl: "",
  railwayUrl: "",
  mapBlocksPerPixel: defaultExportLimit,
  pollIntervalSec: 10,
  minMovementThreshold: 0.5,
  maxHistoryPointsPerPlayer: 10000,
  teleportSpeedThreshold: 50,
  teleportZones: [],
  afkThresholdSec: 60,
  autoBackupEnabled: true,
  autoBackupIntervalHours: 24,
  autoBackupSlots: 12,
  blacklist: []
};
export const windows = {
  "1h": 1,
  "6h": 6,
  "24h": 24,
  "7d": 168,
  "30d": 720
};
export type TimeRange = HeatmapFilterOptions["timeRange"];
export type Point = PlayerTrajectoryPoint;

export function timeWindow(range: string, from?: number, to?: number, now = Date.now()): [number, number] {
  if (range === "custom") {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from! > to!) throw Error("请选择完整、有效的起止时间");
    return [from!, to!];
  }
  if (range === "all") return [0, Number.MAX_SAFE_INTEGER];
  if (!Object.hasOwn(windows, range)) throw Error("未知的时间范围");
  return [now - windows[range as keyof typeof windows] * 3600000, now];
}

export function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function disconnected(a: Point, b: Point, speed:TravelRule) {
  return !!breakReason(a,b,distance(a,b),speed);
}
export const isIdle = (p: Point) => p.isAfk ?? p.endTime - p.timestamp >= AFK_MS;
export const rankKeys = ["online", "distance", "afk", "afkRatio", "active", "activeRatio"] as const;
export type Rank = typeof rankKeys[number];
export const titles: Record<Rank, string> = {
  online: "在线时长",
  distance: "探索里程",
  afk: "挂机时长",
  afkRatio: "挂机占比",
  active: "活跃时长",
  activeRatio: "活跃占比"
};

export function metric(p: PlayerStats, key: Rank) {
  const online = p.totalOnlineSeconds,
    afk = p.totalAfkSeconds ?? 0,
    active = Math.max(0, online - afk);
  switch (key) {
    case "online":
      return online;
    case "distance":
      return p.totalDistanceTraveled;
    case "afk":
      return afk;
    case "active":
      return active;
    case "afkRatio":
      return online ? 100 * afk / online : 0;
    case "activeRatio":
      return online ? 100 * active / online : 0;
  }
}

export function ranking(players: PlayerStats[], key: Rank, minHour = false) {
  return players.filter(p => !minHour || !key.endsWith("Ratio") || p.totalOnlineSeconds >= 3600).sort((a, b) => metric(b, key) - metric(a, key) || a.name.localeCompare(b.name, "en"));
}

export function normalizeUUID(raw: unknown) {
  if (typeof raw !== "string") return;
  const s = raw.replaceAll("-", "").toLowerCase();
  if (/^[a-f0-9]{32}$/.test(s)) return s.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}
