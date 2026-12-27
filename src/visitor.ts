import type { ServerStatus } from "./types.ts";

export type ViewStatus = Pick<ServerStatus, "snapshotId" | "mapId" | "generation" | "revision" |
  "heatRevision" | "playersRevision" | "eventsRevision" | "totalTrackedPlayers" | "currentOnlineCount" | "totalDataPoints">;

export type VisitorSummary = {
  status: ViewStatus;
  map: { markers: boolean; railway: boolean };
  viewRevision: number;
  defaultSensitivity: number;
};
