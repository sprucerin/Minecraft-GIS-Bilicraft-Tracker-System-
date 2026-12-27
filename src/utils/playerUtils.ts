import type { PlayerStats, PlayerSortOption, SortOrder } from "../types";
import { metric, titles } from "../shared.ts";
export const PINNED_PLAYERS_STORAGE_KEY = "bilicraft_pinned_players";

export function getPinnedPlayers(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_PLAYERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

/**
 * Save list of pinned player usernames to localStorage
 */

export function setPinnedPlayers(players: string[]): void {
  try {
    localStorage.setItem(PINNED_PLAYERS_STORAGE_KEY, JSON.stringify(players));
  } catch (e) {
    console.error("Failed to save pinned players to localStorage:", e);
  }
}

/**
 * Toggle pinned status for a player username, returns new pinned list
 */

export function togglePinnedPlayer(playerName: string): string[] {
  const current = getPinnedPlayers();
  const index = current.indexOf(playerName);
  let updated: string[];
  if (index >= 0) {
    updated = current.filter(name => name !== playerName);
  } else {
    updated = [playerName, ...current];
  }
  setPinnedPlayers(updated);
  return updated;
}

/**
 * Check if player is pinned
 */

export function isPlayerPinned(playerName: string, pinnedList?: string[]): boolean {
  const list = pinnedList || getPinnedPlayers();
  return list.includes(playerName);
}

export const playerColumns: Record<PlayerSortOption,string> = {
  name:"玩家", status:"状态", onlineTime:"在线时长", activeTime:"活跃时长", afkTime:"挂机时长",
  activeRatio:"活跃占比", distance:"移动里程", pointsCount:"轨迹点数", sessionCount:"游戏会话数", lastSeen:"最后记录"
};

// Keep the CSV headers and file names based on the original titles.
export const rankTitles = { ...titles, distance: playerColumns.distance };

function sortValue(p: PlayerStats, key: Exclude<PlayerSortOption,"name">) {
  switch (key) {
    case "status": return !p.isOnline ? 0 : p.isAfk ? 1 : 2;
    case "distance": return p.totalDistanceTraveled;
    case "onlineTime": return metric(p,"online");
    case "activeTime": return metric(p,"active");
    case "afkTime": return metric(p,"afk");
    case "activeRatio": return metric(p,"activeRatio");
    default: return p[key];
  }
}

export function sortPlayers(players: PlayerStats[], sortOption: PlayerSortOption, sortOrder: SortOrder = "desc", pinnedPlayerNames: Set<string> | string[] = []): PlayerStats[] {
  const pinnedSet = pinnedPlayerNames instanceof Set ? pinnedPlayerNames : new Set(pinnedPlayerNames);
  const sorted = [...players].sort((a, b) => {
    // 1. Pinned status takes absolute top priority
    const aPinned = pinnedSet.has(a.name);
    const bPinned = pinnedSet.has(b.name);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;

    const diff = sortOption === "name" ? a.name.localeCompare(b.name,"zh-CN")
      : sortValue(a,sortOption) - sortValue(b,sortOption);
    return (sortOrder === "asc" ? diff : -diff) || a.name.localeCompare(b.name,"en");
  });
  return sorted;
}

/**
 * Format seconds to readable duration string (e.g. 1小时25分 or 45秒)
 */

export function formatDurationChinese(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return `${hours}小时${remMins}分`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return `${days}天${remHours}小时`;
}

/**
 * Get NameMC player profile URL
 */

export function getNameMCProfileUrl(playerName: string): string {
  return `https://namemc.com/profile/${encodeURIComponent(playerName.trim())}`;
}

/**
 * Get default Minecraft head avatar URL by player username
 */

export function getMinecraftAvatarUrl(playerName: string, size = 64): string {
  return `https://mc-heads.net/avatar/${encodeURIComponent(playerName.trim())}/${size}`;
}

export function duration(ms: number) {
  const seconds = Math.round(ms/1000);
  const hours = Math.floor(seconds/3600), mins = Math.floor(seconds%3600/60);
  return (hours ? hours+"小时" : "")+(mins ? mins+"分" : "")+(seconds%60 || !seconds ? seconds%60+"秒" : "");
}
