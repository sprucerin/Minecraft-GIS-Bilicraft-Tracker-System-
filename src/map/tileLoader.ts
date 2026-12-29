import type { tileRequest } from "./tileGrid.ts";
import { allowDirect } from "./railLink.ts";

type Request = ReturnType<typeof tileRequest>;
export class TilePause extends Error {}
export class TileOffline extends Error {}
export class TileMissing extends Error {}

async function download(url: string, signal: AbortSignal, direct = false) {
  const response = await fetch(url, direct ? {
    signal, mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error"
  } : {signal});
  if (!response.ok || response.status === 204) {
    void response.body?.cancel();
    if (response.status === 204 || response.status === 404) throw new TileMissing("缺少瓦片");
    if (response.status === 409) throw new TilePause("地图配置已更新，请重试");
    if ([429,503].includes(response.status)) throw new TilePause("地图服务繁忙，请稍后继续");
    throw new TileOffline("地图服务无法连接，请稍后继续");
  }
  const maxBytes = 8 * 1024 ** 2;
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!mime || !["image/png","image/jpeg","image/webp"].includes(mime) ||
      Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel();
    throw new TileOffline("底图不是有效图片");
  }
  const blob = await response.blob();
  if (!blob.size || blob.size > maxBytes) throw new TileOffline("瓦片大小异常");
  return blob;
}

// Several Dynmap cells may be cropped from one larger railway tile. Share the
// compressed bytes, never the ImageBitmap (each renderer closes its own).
type Job = { result: Promise<Blob>; controller: AbortController; users: number };
const pending = new Map<string,Job>();
const recent = new Map<string,{blob?:Blob; expires:number}>();
const queue: (()=>void)[] = [];
let running = 0, proxyUntil = 0, pauseUntil = 0;
function remember(key: string, blob?: Blob) {
  // Repainting every few minutes must not extend an existing tile indefinitely.
  if (blob && (blob.size > 128 * 1024 || recent.get(key)?.blob === blob)) return;
  recent.delete(key);
  if (recent.size >= 128) recent.delete(recent.keys().next().value!);
  recent.set(key,{blob,expires:Date.now()+(blob ? 1800000 : 900000)});
}

async function railway(url: string, direct: string, signal: AbortSignal) {
  if (running >= 4) await new Promise<void>(resolve => queue.push(resolve));
  else running++;
  try {
    signal.throwIfAborted();
    if (pauseUntil > Date.now()) throw new TilePause("铁路底图暂缓访问");
    if (allowDirect() && proxyUntil <= Date.now()) {
      try {
        return await download(direct,AbortSignal.any([signal,AbortSignal.timeout(4000)]),true);
      } catch (error) {
        signal.throwIfAborted();
        // Missing tiles and upstream rate limits must not trigger a second request.
        if (error instanceof TileMissing || error instanceof TilePause || error instanceof TileOffline) throw error;
        // A network/CORS failure can be specific to the browser. Try the same
        // railway tile through MGIS and avoid repeating the failed probe per cell.
        proxyUntil = Date.now()+60000;
      }
    }
    return await download(url,signal);
  } catch (error) {
    if (error instanceof TileMissing) remember(url);
    if (error instanceof TilePause || error instanceof TileOffline) pauseUntil = Date.now()+10000;
    throw error;
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

async function sharedRailway(url: string, direct: string, signal: AbortSignal) {
  const hit = recent.get(url);
  if (hit && hit.expires > Date.now()) {
    if (!hit.blob) throw new TileMissing("缺少瓦片");
    return hit.blob;
  }
  let job = pending.get(url);
  if (!job) {
    const controller = new AbortController();
    const result = railway(url,direct,controller.signal).finally(()=>{
      if (pending.get(url)?.controller === controller) pending.delete(url);
    });
    job = { result, controller, users:0 };
    pending.set(url,job);
  }
  job.users++;
  const release = () => {
    if (--job.users === 0 && pending.get(url) === job) {
      pending.delete(url);
      job.controller.abort();
    }
  };
  signal.addEventListener("abort",release,{once:true});
  try { return await job.result; }
  finally { signal.removeEventListener("abort",release); }
}

export async function fetchTile({url,direct}: Request, signal: AbortSignal, cache?: Map<string,Blob>) {
  signal.throwIfAborted();
  if (direct === null) throw new TileMissing("超出铁路地图范围");
  const abort = AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  const blob = cache?.get(url) ?? await (direct ? sharedRailway(url,direct,abort) : download(url,abort));
  abort.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width === 1 && bitmap.height === 1) {
    bitmap.close();
    if (direct) remember(url);
    throw new TileMissing("空白占位图");
  }
  if (abort.aborted || !bitmap.width || bitmap.width > 2048 || bitmap.height !== bitmap.width) {
    bitmap.close();
    abort.throwIfAborted();
    throw Error("无效瓦片");
  }
  if (direct) remember(url,blob);
  if (cache && blob.size <= 128 * 1024 && !cache.has(url)) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(url,blob);
  }
  return {blob,bitmap};
}
