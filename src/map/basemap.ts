import ImageTile from "ol/source/ImageTile.js";
import TileLayer from "ol/layer/Tile.js";
import { getArea, getIntersection, type Extent } from "ol/extent.js";
import { minecraft, slice, toExtent, type Bounds } from "./coordinates.ts";
import { replacements, supportsExportLimit, tilePlan, type TileQuality } from "./tileGrid.ts";
import { renderOnce } from "./raster.ts";
import type { MapSource } from "../mapSource.ts";

type Plan = ReturnType<typeof tilePlan>;
type Ctx = CanvasRenderingContext2D;

export class TilePause extends Error {}
export class TileOffline extends Error {}
export class TileMissing extends Error {}

// Both offline downloads and one-off exports reject invalid or oversized cells.
// The caller either takes ownership of the bitmap or closes it immediately.
export async function fetchTile(url: string, signal: AbortSignal, cache?: Map<string, Blob>) {
  const abort = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let blob = cache?.get(url);
  if (!blob) {
    const response = await fetch(url, { signal: abort, cache: cache ? "no-cache" : "default" });
    if (response.status === 204 || response.status === 404) throw new TileMissing("缺少瓦片");
    if (response.status === 409) throw new TilePause("地图配置已更新，请重试");
    if ([429,503].includes(response.status)) throw new TilePause("地图服务繁忙，请稍后继续");
    if (response.status === 502) throw new TileOffline("地图服务无法连接，请稍后继续");
    if (!response.ok) throw Error("瓦片不可用");
    blob = await response.blob();
    if (cache && blob.size <= 128 * 1024) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(url,blob);
    }
  }
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width === 1 && bitmap.height === 1) {
    bitmap.close();
    throw new TileMissing("空白占位图");
  }
  if (abort.aborted || !bitmap.width || bitmap.width > 2048 || bitmap.height !== bitmap.width) {
    bitmap.close();
    throw Error("无效瓦片");
  }
  return { blob, bitmap };
}

// Only fetch cells intersecting this print section, including at the edges of
// a box where the offscreen view can be rounded outwards by part of a pixel.
async function pass(ctx: Ctx, plan: Plan, b: Bounds, signal: AbortSignal,
  report: () => void, dest: [number, number, number, number], cache: Map<string,Blob>, gaps?: Extent[]) {
  const { grid, url, spec } = plan;
  const wanted = gaps && replacements(grid, gaps);
  const extent = toExtent(b);
  const missing: Extent[] = [];
  const bitmaps = new Set<ImageBitmap>();
  const blank = document.createElement("canvas");
  blank.width = blank.height = 1;
  const controller = new AbortController();
  const source = new ImageTile({
    projection: minecraft, tileGrid: grid, tileSize: spec.tileSize, wrapX: false, transition: 0,
    loader: async (z, x, y, options) => {
      if (wanted && !wanted.has([z, x, y].join("/"))) return blank;
      const overlap = getIntersection(grid.getTileCoordExtent([z,x,y]),extent);
      if (!getArea(overlap)) return blank;
      const abort = AbortSignal.any([signal, controller.signal, options.signal]);
      const address = url(x,y);
      const reused = cache.has(address);
      try {
        const { bitmap } = await fetchTile(address, abort, cache);
        bitmaps.add(bitmap);
        return bitmap;
      } catch (e) {
        if (e instanceof TilePause) controller.abort(e);
        missing.push(overlap);
        return blank;
      } finally {
        if (!reused && !signal.aborted && !controller.signal.aborted) report();
      }
    }
  });
  const layer = new TileLayer({ source, extent, preload: 0 });
  ctx.save();
  try {
    if (gaps) {
      // Only replace absent cells. Transparent pixels in valid Dynmap tiles are intentional.
      const [left, top, width, height] = dest;
      const sx = width / (extent[2] - extent[0]), sy = height / (extent[3] - extent[1]);
      ctx.beginPath();
      for (const [x0, y0, x1, y1] of gaps) {
        ctx.rect(left + (x0 - extent[0]) * sx, top + (extent[3] - y1) * sy, (x1 - x0) * sx, (y1 - y0) * sy);
      }
      ctx.clip();
    }
    await renderOnce(ctx, b, [layer], AbortSignal.any([signal,controller.signal]), ...dest);
    return { loaded: bitmaps.size, missing };
  } finally {
    ctx.restore();
    controller.abort();
    layer.dispose();
    source.dispose();
    for (const img of bitmaps) img.close();
  }
}

export async function collectTiles(ctx: Ctx, bounds: Bounds, sources: MapSource[], signal: AbortSignal,
  progress: (fraction: number) => void, quality: TileQuality) {
  const { width, height } = ctx.canvas;
  const extent = toExtent(bounds);
  const resolution = Math.max((bounds.maxX - bounds.minX) / width, (bounds.maxZ - bounds.minZ) / height);
  const [first, second] = sources.filter(s => quality === "native" || supportsExportLimit(s,quality));
  if (!first) throw Error("没有符合所选分辨率的底图，请检查地图来源或调整普通导出分辨率");
  const primary = tilePlan(first, extent, resolution, quality);
  const backup = second && tilePlan(second, extent, resolution, quality);
  const cache = new Map<string,Blob>();
  const used = new Set<string>();
  let completed = 0, missing = 0;
  const report = () => progress(Math.min(1, ++completed / primary.count));
  // Limit decoded pixels even when a native print must be scaled down to fit
  // the output canvas. The requested tile level never changes with chunk size.
  const finest = Math.min(primary.grid.getResolution(0), backup?.grid.getResolution(0) ?? Infinity);
  const edge = Math.max(1,Math.floor(2048 * Math.min(1,finest/resolution)));
  for (let y = 0; y < height; y += edge) for (let x = 0; x < width; x += edge) {
    signal.throwIfAborted();
    const w = Math.min(edge, width - x), h = Math.min(edge, height - y);
    const b = slice(bounds, width, height, x, y, w, h);
    const dest: [number, number, number, number] = [x, y, w, h];
    const result = await pass(ctx, primary, b, signal, report, dest, cache);
    if (result.loaded) used.add(primary.spec.kind);
    const gaps = result.missing;
    if (!gaps.length) continue;
    if (!backup) {
      missing += gaps.length;
      continue;
    }
    const patch = await pass(ctx, backup, b, signal, () => {}, dest, cache, gaps);
    if (patch.loaded) used.add(backup.spec.kind);
    missing += gaps.filter(gap => patch.missing.some(hole => getArea(getIntersection(gap, hole)) > 0)).length;
  }
  if (!used.size) throw Error("当前范围没有可用底图，请检查网址或网络");
  return { missing, source: used.size === 2 ? "Dynmap + 铁路补图" : used.has("dynmap") ? "Dynmap" : "铁路底图" };
}
