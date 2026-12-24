import { playerURL } from "./addresses.ts";
import type { Store, Observation } from "./store.ts";
import { normalizeUUID } from "../src/shared.ts";
import { label, object, number } from "./validation.ts";
import type { ServerStatus } from "../src/types.ts";

export function observations(data: unknown, now: number): Observation[] {
  const rows = object(data).players;
  if (!Array.isArray(rows)) throw Error("接口没有返回玩家列表，请检查 Dynmap JSON 地址");
  const coord = (x: unknown) => Math.round(number(x, -30000000, 30000000) * 100) / 100;
  return rows.map(raw => {
    const row = object(raw),
      name = label(row.name),
      account = label(row.account || name);
    return {
      name,
      account,
      uuid: normalizeUUID(row.uuid) || normalizeUUID(account),
      world: label(row.world || "Paralon"),
      x: coord(row.x ?? 0),
      y: coord(row.y ?? 64),
      z: coord(row.z ?? 0),
      hidden: row.x == null || row.z == null,
      health: number(row.health ?? 20, 0),
      armor: number(row.armor ?? 0, 0),
      timestamp: now,
      endTime: now
    };
  });
}

export class Poller {
  store: Store;
  controller?: AbortController;
  timer?: NodeJS.Timeout;
  lastPollStatus: ServerStatus["lastPollStatus"] = "idle";
  lastPollTime: number | null = null;
  pollCount = 0;
  readonly outcomes:boolean[]=[];
  failures = 0;
  errorMessage = "";
  constructor(store: Store) {
    this.store = store;
  }
  cancel() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
    this.failures = 0;
    this.lastPollStatus = "idle";
    this.errorMessage = "";
  }
  start() {
    this.cancel();
    if (this.store.cfg.autoTrack) void this.run();
  }
  async run() {
    const controller = this.controller = new AbortController();
    const cfg = this.store.cfg;
    try {
      const response = await fetch(playerURL(cfg.targetUrl), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache"
        },
        redirect: "error"
      });
      if (!response.ok) throw Error("Dynmap HTTP " + response.status);
      const data = await response.json();
      if (controller.signal.aborted) return;
      const now = Date.now();
      this.store.poll(observations(data, now));
      this.lastPollTime = now;
      this.failures = 0;
      this.lastPollStatus = "ok";
      this.errorMessage = "";
    } catch (err) {
      if (controller.signal.aborted) return;
      this.failures++;
      this.lastPollStatus = this.failures >= 3 ? "error" : "warning";
      this.errorMessage = err instanceof Error ? err.message : "采集失败";
      if (this.failures === 3) {
        try {
          this.store.tx(() => {
            this.store.stopAll();
            this.store.log("system", "连接中断，已结束本次采集区间");
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        this.pollCount++;
        this.outcomes.push(this.lastPollStatus==="ok");
        if(this.outcomes.length>100)this.outcomes.shift();
        this.timer = setTimeout(() => void this.run(), cfg.pollIntervalSec * 1000);
      }
    }
  }
}
