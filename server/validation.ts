import { gateWorlds,type TeleportZone } from "../src/travel.ts";
import { site } from "./addresses.ts";
import { defaults } from "../src/shared.ts";
import { exportResolutions } from "../src/mapSource.ts";
import type { MonitorSettings } from "../src/types.ts";

export function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw Error("数据结构不正确");
  return x as Record<string, unknown>;
}

export function number(x: unknown, lo = 0, hi = Number.MAX_SAFE_INTEGER, integer = false) {
  if (typeof x !== "number" || !Number.isFinite(x) || x < lo || x > hi || integer && !Number.isSafeInteger(x)) throw Error("数字或时间戳超出允许范围");
  return x;
}

export function label(x: unknown) {
  if (typeof x !== "string" || !x.trim() || x.length > 128 || /[\x00-\x1f]/.test(x)) throw Error("名称或世界无效");
  return x.trim();
}
export const time = (x: unknown) => number(x, 0, 8640000000000000, true);

export function teleportZones(input:unknown):TeleportZone[]{
  if(!Array.isArray(input))throw Error("传送区列表无效");
  const ids=new Set<string>();
  const coordinate=(n:unknown)=>number(n,-30000000,30000000);
  return input.map(value=>{
    const z=object(value);
    const id=label(z.id),name=label(z.name);
    const world=gateWorlds.find(w=>w===z.world);
    const minX=coordinate(z.minX),maxX=coordinate(z.maxX),minZ=coordinate(z.minZ),maxZ=coordinate(z.maxZ);
    if(!world || minX>=maxX || minZ>=maxZ || ids.has(id))throw Error("传送区的世界、范围或标识无效");
    ids.add(id);
    return {id,name,world,minX,maxX,minZ,maxZ};
  });
}

export function settings(input: unknown, base: MonitorSettings = defaults): MonitorSettings {
  const c = {
    ...base,
    ...object(input)
  };
  if (typeof c.autoTrack !== "boolean" || typeof c.autoBackupEnabled !== "boolean" || !Array.isArray(c.blacklist)) throw Error("设置格式错误");
  const targetUrl = site(c.targetUrl, "Dynmap");
  const railwayUrl = site(c.railwayUrl, "铁路系统");
  const mapBlocksPerPixel = exportResolutions.find(value => value === c.mapBlocksPerPixel);
  if (!mapBlocksPerPixel) throw Error("普通导出分辨率无效");
  if (c.autoTrack && !targetUrl) throw Error("启用采集前请先填写 Dynmap 网址");
  return {
    autoTrack: c.autoTrack,
    targetUrl,
    railwayUrl,
    mapBlocksPerPixel,
    pollIntervalSec: number(c.pollIntervalSec, 1, 60, true),
    maxHistoryPointsPerPlayer: number(c.maxHistoryPointsPerPlayer, 100, 10000000, true),
    minMovementThreshold: number(c.minMovementThreshold, 0, 20),
    teleportZones:teleportZones(c.teleportZones),
    teleportSpeedThreshold: number(c.teleportSpeedThreshold, 10, 500),
    afkThresholdSec: 60,
    autoBackupIntervalHours: number(c.autoBackupIntervalHours, 1, 720, true),
    autoBackupEnabled: c.autoBackupEnabled,
    autoBackupSlots: number(c.autoBackupSlots, 1, 1000, true),
    blacklist: [...new Set(c.blacklist.map(label))]
  };
}
