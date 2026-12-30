import { timeWindow, type TimeRange } from "../shared.ts";
import { displayZone, local, localTimes, systemZone } from "./timeZone.ts";
export { clock, date, instant, local, localTimes, viewerZone } from "./timeZone.ts";

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch("/api/" + url, options);
  const data = await res.json().catch(() => {
    throw Error("服务响应异常，请检查程序是否在运行");
  });
  if (!res.ok) throw Error(data.error || "请求失败");
  return data;
}

export function post<T = unknown>(url: string, data: unknown = {}) {
  return api<T>(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: data instanceof File ? data : JSON.stringify(data)
  });
}

export function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
export const fmt = (n: number) => n.toLocaleString("zh-CN", {
  maximumFractionDigits: 1
});
export type Range = {
  zone?: string;
  kind: TimeRange;
  start: string;
  end: string;
  startLater?: boolean;
  endLater?: boolean;
};

// A custom interval retains its original instants across display-zone changes.
// Legacy saved frames contain browser wall times with no explicit zone.
export function rangeTime(r: Range, which: "start" | "end") {
  const times = localTimes(r[which],r.zone || systemZone());
  const later = which === "start" ? r.startLater : r.endLater;
  return times[later && times.length === 2 ? 1 : 0] ?? NaN;
}

function clockFields(time:number,zone:string) {
  if(!Number.isFinite(time))return {value:"",later:false};
  const value=local(time,zone);
  return {value,later:localTimes(value,zone)[1]===Math.trunc(time)};
}

export function rangeInZone(r:Range,zone=displayZone()):Range {
  if(r.zone===zone)return r;
  const start=clockFields(rangeTime(r,"start"),zone), end=clockFields(rangeTime(r,"end"),zone);
  return {kind:r.kind,zone,start:start.value,end:end.value,startLater:start.later,endLater:end.later};
}

export function atInstant(r: Range, which: "start" | "end", time: number, zone=displayZone()): Range {
  const {value,later}=clockFields(time,zone);
  return {...rangeInZone(r,zone),[which]:value,[which+"Later"]:later};
}

export function customRange(from=Date.now(),to=from,zone=displayZone()):Range {
  const start=clockFields(from,zone),end=from===to?start:clockFields(to,zone);
  return {kind:"custom",zone,start:start.value,startLater:start.later,end:end.value,endLater:end.later};
}

export type Period={from:number;to:number};
// Freeze the window actually on screen. "All" has unbounded query sentinels,
// so use the extent of the available history instead of dates in 1970/275760.
export function fixedPeriod(r:Range,players:readonly {firstSeen:number;lastSeen:number}[],shown?:Period,now=Date.now()):Period{
  if(r.kind==="custom")return {from:rangeTime(r,"start"),to:rangeTime(r,"end")};
  if(r.kind==="all"){
    if(!players.length){
      const from=rangeTime(r,"start"),to=rangeTime(r,"end");
      return Number.isFinite(from) && Number.isFinite(to) && from<=to?{from,to}:{from:now-86400000,to:now};
    }
    let from=Infinity,to=-Infinity;
    for(const p of players){
      from=Math.min(from,p.firstSeen);
      to=Math.max(to,p.lastSeen);
    }
    return {from,to};
  }
  if(shown)return shown;
  const [from,to]=timeWindow(r.kind,undefined,undefined,now);
  return {from,to};
}

export function initialRange(kind: "24h" | "7d" = "24h"): Range {
  const now = Math.floor(Date.now()/60000)*60000;
  const start = now - (kind === "7d" ? 7 : 1) * 86400000;
  return atInstant(atInstant({kind,start:"",end:""},"start",start),"end",now);
}

export function query(r: Range, world: string) {
  const q = new URLSearchParams({
    world,
    timeRange: r.kind
  });
  if (r.kind === "custom") {
    const from = rangeTime(r,"start"), to = rangeTime(r,"end");
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return "";
    q.set("customStartTime", String(from));
    q.set("customEndTime", String(to));
  }
  return q.toString();
}

export function download(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}

export function encode(canvas: HTMLCanvasElement, type = "image/png") {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(Error("图片编码失败，请降低分辨率")), type, .95));
}
