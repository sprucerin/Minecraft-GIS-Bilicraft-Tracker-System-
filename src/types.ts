export interface PlayerPosition {
  account: string;
  name: string;
  world: string;
  x: number;
  y: number;
  z: number;
  health: number;
  armor: number;
  timestamp: number;
}

export interface PlayerTrajectoryPoint {
  /** Default decision for clients that do not adjust sensitivity. */
  isTeleport?: boolean;
  /** Public replay candidate, without the underlying evidence. */
  jump?: import("./travel.ts").JumpSummary;
  /** Query-only evidence for the incoming move. */
  analysis?: import("./travel.ts").ScoreDetail;
  x: number;
  y: number;
  z: number;
  world: string;
  timestamp: number;
  endTime: number;
  repeatCount: number;
  isBreak?: boolean;
  sessionStart: number;
  isAfk?: boolean;
  id?: number;
}

export interface PlayerStats {
  name: string;
  account: string;
  uuid?: string;
  firstSeen: number;
  lastSeen: number;
  totalOnlineSeconds: number;
  totalDistanceTraveled: number;
  sessionCount: number;
  currentSessionStart: number | null;
  isOnline: boolean;
  currentWorld: string;
  lastX: number;
  lastY: number;
  lastZ: number;
  health: number;
  armor: number;
  pointsCount: number;
  isAfk?: boolean;
  afkSeconds?: number;
  totalAfkSeconds?: number;
  lastMovedTime?: number;
}

export interface OnlineSession {
  id: string;
  playerName: string;
  startTime: number;
  endTime: number | null;
  durationSeconds: number;
  world: string;
  distance: number;
}

export interface HeatmapFilterOptions {
  selectedPlayers: string[];
  world: 'Paralon' | 'HyperionVoid' | 'all';
  timeRange: '1h' | '6h' | '24h' | '7d' | '30d' | 'all' | 'custom';
  customStartTime?: number;
  customEndTime?: number;
  minY?: number;
  maxY?: number;
  radius: number;
  colorPalette: 'thermal' | 'plasma' | 'cyberpunk' | 'emerald' | 'flame';
  intensity: number;
  excludeAfk?: boolean;
}

export interface MonitorSettings {
  targetUrl: string;
  railwayUrl: string;
  mapBlocksPerPixel: import("./mapSource.ts").ExportResolution;
  pollIntervalSec: number;
  autoTrack: boolean;
  maxHistoryPointsPerPlayer: number;
  minMovementThreshold: number;
  teleportSpeedThreshold: number;
  teleportZones: import("./travel.ts").TeleportZone[];
  afkThresholdSec: number; // AFK threshold in seconds (fixed 60s)
  autoBackupEnabled: boolean;
  autoBackupIntervalHours: number;
  autoBackupSlots: number;
  blacklist: string[];
}
export type PlayerSortOption = 'name' | 'status' | 'onlineTime' | 'activeTime' | 'afkTime' | 'activeRatio'
  | 'distance' | 'pointsCount' | 'sessionCount' | 'lastSeen';
export type SortOrder = 'asc' | 'desc';

export interface ServerStatus {
  positionLimits?:import("./positionAlerts.ts").Limits|null;
  snapshotId: string;
  mapId: string;
  analysisModel?:import("./learning.ts").Active;
  isMonitoring: boolean;
  lastPollTime: number | null;
  lastPollStatus: 'ok' | 'error' | 'idle' | 'warning';
  errorMessage?: string;
  totalTrackedPlayers: number;
  totalDataPoints: number;
  currentOnlineCount: number;
  revision: number;
  playersRevision: number;
  eventsRevision: number;
  settingsRevision?: number;
  modelRevision?: number;
  heatRevision: number;
  generation: number;
  pollCount: number;
  autoBackupEnabled?: boolean;
  autoBackupIntervalHours?: number;
  autoBackupPath?: string;
  nextAutoBackupTime?: number | null;
  lastAutoBackupTime?: number | null;
  lastAutoBackupFilename?: string | null;
  serverStartTime?: number;
}

export interface HeatmapPoint {
  x: number;
  z: number;
  weight: number;
  id: number;
  timestamp: number;
  endTime: number;
  playerName: string;
  y?: number;
  world?: string;
}

export interface MapMarkerItem {
  id: string;
  x: number;
  y: number;
  z: number;
  label: string;
  cleanLabel: string;
  type: "stargate" | "marker";
  icon?: string;
}

export function isValidCoordinate(x: number, z: number, world?: string): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z) || x === 0 && z === 0) return false;
  if (world && world.toLowerCase().includes("bogus")) return false;
  return true;
}

export interface ServerEventLog {
  id: string;
  timestamp: number;
  type: 'record_start' | 'record_stop' | 'player_online' | 'player_offline' | 'player_afk_start' | 'player_afk_end' | 'system' | 'player_delete' | 'auto_backup' | 'manual_backup' | 'data_import';
  playerName?: string;
  world?: string;
  message: string;
}
