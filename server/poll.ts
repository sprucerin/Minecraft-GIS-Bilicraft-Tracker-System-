import { playerURL } from "./addresses.ts";
import { RideMonitor } from "./rideMonitor.ts";
import type { Remote } from "./remote.ts";
import {classify,httpFailure,retryDelay,SourceMetrics} from "./sourceMetrics.ts";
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
  readonly rides: RideMonitor;
  store: Store;
  controller?: AbortController;
  timer?: NodeJS.Timeout;
  lastPollStatus: ServerStatus["lastPollStatus"] = "idle";
  lastPollTime: number | null = null;
  pollCount = 0;
  readonly outcomes:boolean[]=[];
  failures = 0;
  errorMessage = "";
  readonly metrics:SourceMetrics;
  private lastSource="";
  private nextAttempt=0;
  feed():NonNullable<ServerStatus["feed"]>{
    const ageSec=this.lastPollTime===null?null:Math.max(0,Math.floor((Date.now()-this.lastPollTime)/1000));
    const state=!this.store.cfg.autoTrack?"paused":this.failures>=3?"lost":
      this.failures || (ageSec!==null && ageSec>this.store.cfg.pollIntervalSec+12)?"delayed":
      ageSec===null?"starting":"ok";
    return {state,ageSec};
  }
  constructor(store: Store,remote?:Remote) {
    this.store = store;
    this.rides=new RideMonitor(store,remote);
    this.metrics=remote?.metrics??new SourceMetrics();
  }
  cancel(keepFailure=false) {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
    this.rides.cancel();
    if(keepFailure && this.failures)return;
    this.failures = 0;
    this.lastPollStatus = "idle";
    this.store.sourceStale=false;
    this.nextAttempt=0;
    this.metrics.finishIncident();
    this.errorMessage = "";
  }
  start() {
    this.cancel(this.store.cfg.autoTrack && this.store.cfg.targetUrl===this.lastSource);
    if (!this.store.cfg.autoTrack)return;
    this.rides.start();
    const remaining=this.nextAttempt-Date.now();
    if(remaining>0)this.timer=setTimeout(()=>void this.run(),remaining);
    else void this.run();
  }
  async run() {
    if(this.controller)return;
    this.rides.start();
    clearTimeout(this.timer);
    const controller = this.controller = new AbortController();
    const cfg = this.store.cfg;
    if(this.lastSource!==cfg.targetUrl){
      this.lastSource=cfg.targetUrl;
      this.lastPollTime=null;
    }
    const start=performance.now();
    let writing=false;
    let retryAfter=0;
    try {
      const response = await fetch(playerURL(cfg.targetUrl), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache"
        },
        redirect: "error"
      });
      if (!response.ok){
        retryAfter=retryDelay(response);
        await response.body?.cancel();
        throw httpFailure(response.status);
      }
      const data = await response.json();
      if (controller.signal.aborted) return;
      const now = Date.now();
      const samples=observations(data,now);
      writing=true;
      this.store.poll(samples,this.failures>0 || this.store.sourceStale);
      this.store.sourceStale=false;
      this.metrics.record("poll",start);
      this.lastPollTime = now;
      this.failures = 0;
      this.lastPollStatus = "ok";
      this.errorMessage = "";
    } catch (err) {
      if (controller.signal.aborted) return;
      this.failures++;
      this.store.sourceStale=true;
      this.metrics.record("poll",start,writing?"local":classify(err),(err as {statusCode?:number})?.statusCode);
      this.lastPollStatus = this.failures >= 3 ? "error" : "warning";
      this.errorMessage = err instanceof Error ? err.message : "采集失败";
      if (this.failures === 3) {
        try {
          this.store.tx(() => {
            this.store.log("system", "采集连接中断，玩家状态暂时未知。恢复后按实际记录衔接。");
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
        this.controller=undefined;
        const normal=cfg.pollIntervalSec*1000;
        const delay=Math.max(normal,retryAfter,Math.min(60000,normal*2**Math.min(6,Math.max(0,this.failures-1))));
        this.nextAttempt=this.failures?Date.now()+delay:0;
        this.timer = setTimeout(() => void this.run(), delay);
      }
    }
  }
}
