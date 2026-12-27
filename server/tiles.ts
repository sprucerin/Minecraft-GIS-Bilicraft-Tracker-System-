import { createHash } from "node:crypto";
import type { MonitorSettings } from "../src/types.ts";
import type { MapSource } from "../src/mapSource.ts";
import { dynRoot, railRoot } from "./addresses.ts";
import { TileCache, missingTile } from "./tileCache.ts";
import { json } from "./remote.ts";
import { label, object, number } from "./validation.ts";
type Provider = {
  spec: MapSource;
  url: (depth: number, x: number, z: number) => string;
};
type Sites = Pick<MonitorSettings, "targetUrl" | "railwayUrl">;
const digest = (a: unknown) => createHash("sha256").update(JSON.stringify(a)).digest("hex").slice(0, 24);
const atom = (v: unknown) => {
  const s = label(v);
  if (s === "." || s === ".." || /[\\/?#]/.test(s)) throw Error("地图名称无效");
  return encodeURIComponent(s);
};

function source(spec: Omit<MapSource, "key">, url: Provider["url"]): Provider {
  return {
    spec: {
      ...spec,
      key: digest([spec, url(0, 0, 0)])
    },
    url
  };
}

export function flatProvider(site: string, world: string, raw: unknown): Provider {
  const {
    worlds
  } = object(raw);
  if (!Array.isArray(worlds)) throw Error("Dynmap 配置无效");
  const w = worlds.find(x => x?.name === world);
  if (!Array.isArray(w?.maps)) throw Error("Dynmap 未发布这个世界");
  const map = w.maps.find((m: Record<string, unknown>) => {
    const a = m?.worldtomap;
    // Reject isometric or rotated layers. Projecting a height field onto them
    // would shift the map relative to a two-dimensional X/Z trajectory.
    if (m.protected || m.nightandday) return false;
    if (!Array.isArray(a)) return m?.prefix === "flat" && Number(m.inclination ?? 90) === 90;
    return a.length >= 6 && a[0] > 0 && Math.abs(a[0] + a[5]) < 1e-6 && [1, 2, 3, 4].every(i => Math.abs(a[i]) < 1e-6);
  });
  if (!map) throw Error("此世界没有正北朝上的平面图");
  const scale = number(map.worldtomap?.[0] ?? map.scale, 0.01, 1024);
  const tileSize = 128 * 2 ** number(map.tilescale ?? 0, 0, 4, true);
  const maxDepth = number((map.mapzoomout ?? 0) + (w.extrazoomout ?? 0), 0, 24, true);
  const format = String(map["image-format"] ?? "png").toLowerCase().split("-")[0];
  if (!["png", "jpeg", "jpg", "webp"].includes(format)) throw Error("底图格式不支持");
  const prefix = atom(map.prefix);
  const folder = dynRoot(site) + "tiles/" + atom(world) + "/";
  return source({
    kind: "dynmap",
    world,
    tileSize,
    scale,
    maxDepth,
    nativeDepth: number(map.mapzoomout ?? 0, 0, maxDepth, true),
    originX: 0,
    originZ: -tileSize / scale
  }, (depth, col, row) => {
    // Dynmap indexes the northern edge using inverted Z, with a one-native-tile offset.
    const stride = 2 ** depth,
      x = col * stride,
      y = -row * stride;
    const zoom = depth ? "z".repeat(depth) + "_" : "";
    const file = zoom + x + "_" + y + "." + format;
    return map.bigmap === false ? folder + prefix + "_" + file : folder + prefix + "/" + Math.floor(x / 32) + "_" + Math.floor(y / 32) + "/" + file;
  });
}

export function railwayProvider(site: string, world: string, raw: unknown): Provider {
  const table = object(object(raw).worldTiles);
  if (!Object.hasOwn(table, world)) throw Error("铁路系统未发布这个世界的底图");
  const cfg = object(table[world]);
  const template = cfg.tileUrl;
  if (typeof template !== "string" || !["{z}", "{x}", "{y}"].every(k => template.includes(k))) throw Error("铁路瓦片模板无效");
  const tileSize = number(cfg.tileSize ?? 256, 64, 2048, true);
  const max = number(cfg.maxNativeZoom, 0, 24, true),
    min = number(cfg.minNativeZoom ?? 0, 0, max, true);
  const scale = number(cfg.mapScale, 0.01, 1024);
  const off = cfg.mapOffset;
  if (!Array.isArray(off) || off.length !== 2) throw Error("铁路底图缺少坐标偏移");
  const span = tileSize * 2 ** max / scale;
  const originX = -span / 2 - number(off[0], -3e7, 3e7),
    originZ = -span / 2 - number(off[1], -3e7, 3e7);
  const root = new URL("../../", railRoot(site));
  return source({
    kind: "railway",
    world,
    tileSize,
    scale,
    maxDepth: max - min,
    originX,
    originZ
  }, (depth, col, row) => {
    const zoom = max - depth;
    if (col < 0 || row < 0 || col >= 2 ** zoom || row >= 2 ** zoom) throw Error("超出铁路地图范围");
    const link = new URL(template.replaceAll("{z}", String(zoom)).replaceAll("{x}", String(col)).replaceAll("{y}", String(row)), root);
    // Resolve only the configured site's own templates. No arbitrary URL proxy.
    if (link.origin !== root.origin || link.username || link.password) throw Error("铁路底图必须来自配置的网站");
    return link.href;
  });
}

export class Maps {
  readonly cache = new TileCache();
  private entries = new Map<string, Provider>();
  private sites = "";
  private select(s: Sites) {
    const key = digest([s.targetUrl, s.railwayUrl]);
    if (key !== this.sites) {
      this.entries.clear();
      this.cache.clear();
      this.sites = key;
    }
    return key;
  }
  async describe(s: Sites, world: string, refresh = false) {
    const key = this.select(s);
    atom(world);
    const jobs: Promise<Provider>[] = [];
    if (s.targetUrl) jobs.push(json(dynRoot(s.targetUrl) + "standalone/dynmap_config.json", refresh ? 0 : 180000, 10000).then(data => flatProvider(s.targetUrl, world, data)));
    if (s.railwayUrl) jobs.push(json(railRoot(s.railwayUrl) + "config", refresh ? 0 : 180000, 10000).then(data => railwayProvider(s.railwayUrl, world, data)));
    const results = await Promise.allSettled(jobs);
    if (key !== this.sites) throw Error("地图设置已更改");
    const sources: MapSource[] = [];
    for (const result of results) if (result.status === "fulfilled") {
      const {
        spec
      } = result.value;
      if (this.entries.size >= 128) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(spec.key, result.value);
      sources.push(spec);
    }
    const message = sources.length ? "" : jobs.length ? "未取得可用的平面底图，请检查网址或网络" : "请在系统设置填写地图网址";
    return {
      sources,
      message
    };
  }
  async image(s: Sites, key: string, d: number, x: number, z: number, signal?: AbortSignal,report?:(hit:boolean)=>void) {
    this.select(s);
    const p = this.entries.get(key);
    if (!p) throw Object.assign(Error("地图配置已更新，请刷新"), { status: 409 });
    const url = p.url(number(d, 0, p.spec.maxDepth, true), number(x, -1e9, 1e9, true), number(z, -1e9, 1e9, true));
    return this.cache.get(url, () => this.download(url), signal,report);
  }
  private async download(url: string) {
    const r = await fetch(url, {
      headers: {
        Accept: "image/png,image/jpeg,image/webp"
      },
      redirect: "error",
      signal: AbortSignal.timeout(8500)
    }).catch(() => {
      throw Object.assign(Error("地图服务连接失败"), {status:502});
    });
    const mime = r.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (r.status === 404 || r.status === 204) {
      await r.body?.cancel();
      throw missingTile();
    }
    if (!r.ok || !mime || !["image/png", "image/jpeg", "image/webp"].includes(mime) || !r.body) {
      await r.body?.cancel();
      if (r.status === 429 || r.status === 503) throw Object.assign(Error("地图服务繁忙，请稍后继续"), {status:r.status});
      if (r.status >= 500) throw Object.assign(Error("地图服务响应异常"), {status:502});
      throw Error("底图不存在或返回了非图片内容");
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const part of r.body) {
      total += part.length;
      if (total > 8 * 1024 * 1024) throw Error("单张瓦片过大");
      chunks.push(Buffer.from(part));
    }
    if (!total) throw Error("底图为空");
    const bytes = Buffer.concat(chunks, total);
    // The railway proxy uses HTTP 200 with a transparent 1px image for gaps.
    if (mime === "image/png" && total >= 24 && bytes.readUInt32BE(16) === 1 && bytes.readUInt32BE(20) === 1) throw missingTile();
    return { mime, bytes };
  }
}
