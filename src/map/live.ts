import TileLayer from "ol/layer/Tile.js";
import ImageTile from "ol/source/ImageTile.js";
import { equals, getArea, getIntersection, getWidth, type Extent } from "ol/extent.js";
import type { TileCoord } from "ol/tilecoord.js";
import type { MapSource } from "../mapSource.ts";
import { minecraft, toExtent, worldBounds, type Bounds } from "./coordinates.ts";
import { sourceGrid, tileRequest } from "./tileGrid.ts";
import { fetchTile, TileMissing, TileOffline, TilePause } from "./tileLoader.ts";
import {allowDirect} from "./railLink.ts";
import { surface } from "./raster.ts";

class LiveSource extends ImageTile {
  revalidate() { this.setKey(String(Date.now())); }
}

type Provider = { spec: MapSource; grid: ReturnType<typeof sourceGrid>; retry: number };

// Translate through the world extent, including when a secondary provider has a
// different tile size or origin. Limit the work for incompatible source grids.
export function coverage(provider: Pick<Provider,"spec"|"grid">, area: Extent, resolution: number) {
  const { grid, spec } = provider;
  const z = grid.getZForResolution(resolution);
  const range = grid.getTileRangeForExtentAndZ(area,z);
  const tiles: TileCoord[] = [];
  if (range.getWidth()*range.getHeight() > 16) return [];
  for (let x=range.minX; x<=range.maxX; x++) {
    for (let y=range.minY; y<=range.maxY; y++) tiles.push([z,x,y]);
  }
  return tiles.map(tile => ({...tileRequest(spec,tile), extent:grid.getTileCoordExtent(tile)}));
}

function draw(context: CanvasRenderingContext2D, area: Extent, part: Extent, image: CanvasImageSource) {
  const scale = context.canvas.width / getWidth(area);
  const size = scale * getWidth(part);
  context.drawImage(image,(part[0]-area[0])*scale,(area[3]-part[3])*scale,size,size);
}

export function liveBasemap(sources: MapSource[], expired: () => void, forVideo = false, bounds?: Bounds) {
  const providers: Provider[] = sources.map(spec => ({spec,grid:sourceGrid(spec),retry:0}));
  // Use the finest available grid. Dynmap wins ties at native resolution.
  const primary = providers.reduce((a,b) => a.spec.scale >= b.spec.scale ? a : b);
  const {tileSize,world} = primary.spec;
  const grid = primary.grid;
  const extent = toExtent(bounds ?? worldBounds(world));
  const covered = (area:Extent) => getArea(getIntersection(area,extent))>0;
  const stop = new AbortController();
  const minimum = grid.getResolution(grid.getMaxZoom());
  const gap = document.createElement("canvas");
  gap.width = gap.height = 1;

  let preferRailUntil = 0;
  async function read(tile: TileCoord, remaining: number, signal: AbortSignal): Promise<HTMLCanvasElement | undefined> {
    const area = grid.getTileCoordExtent(tile);
    if (!covered(area)) return;
    const resolution = grid.getResolution(tile[0]);
    const overview = (p: Provider) => resolution > 2 ** (p.spec.nativeDepth ?? p.spec.maxDepth) / p.spec.scale;
    // Prefer the public pyramid at regional zooms, never enlarge it over a
    // sharper Dynmap level. Detailed prints and videos keep Dynmap priority.
    const preferRail = !forVideo && allowDirect() && (resolution >= 4 || preferRailUntil > Date.now());
    const priority = (p: Provider) => preferRail && !!p.spec.direct && resolution <= 2**p.spec.maxDepth/p.spec.scale;
    const candidates = [...providers].sort((a,b) =>
      Number(overview(a))-Number(overview(b)) ||
      Number(resolution*a.spec.scale < 1)-Number(resolution*b.spec.scale < 1) ||
      Number(priority(b))-Number(priority(a)));
    let transient = false;
    let partial: HTMLCanvasElement | undefined;
    const visible = getIntersection(area,extent);
    async function attempt(p: Provider, signal: AbortSignal) {
      signal.throwIfAborted();
      if (p.retry > Date.now()) { transient = true; return; }
      let ctx: CanvasRenderingContext2D | undefined;
      let clipped = false;
      try {
        for (const cell of coverage(p,area,resolution)) {
          if (!getArea(getIntersection(cell.extent,visible))) continue;
          // A railway edge may cut through the middle of a Dynmap cell. Keep
          // its published portion for display if no complete source is usable.
          const result = await fetchTile(cell,signal).catch(error => {
            if (!forVideo && p.spec.direct && error instanceof TileMissing) return;
            throw error;
          });
          if (!result) { clipped = true; continue; }
          const {bitmap} = result;
          try {
            if (equals(area,cell.extent) && bitmap.width === tileSize) {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = tileSize;
              const renderer = canvas.getContext("bitmaprenderer");
              if (renderer) renderer.transferFromImageBitmap(bitmap);
              else canvas.getContext("2d")!.drawImage(bitmap,0,0);
              return canvas;
            }
            ctx ??= surface(tileSize,tileSize);
            draw(ctx,area,cell.extent,bitmap);
          } finally { bitmap.close(); }
        }
        if (ctx && !clipped) return ctx.canvas;
        if (ctx) partial = ctx.canvas;
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof TileOffline || e instanceof TilePause) p.retry = Date.now()+10000;
        if (e instanceof TilePause && e.message.includes("配置")) expired();
        if (!(e instanceof TileMissing)) transient = true;
      }
    }
    const [first,second] = candidates;
    // A cold Dynmap request may be queued behind other viewers. Give it a
    // head start, then accept the first usable image. Never race on cache hits,
    // start a speculative Dynmap fetch, or fan out on a single missing image.
    if (!forVideo && first.spec.kind === "dynmap" && second?.spec.direct && allowDirect()) {
      const stopAttempt = new AbortController();
      const scoped = AbortSignal.any([signal,stopAttempt.signal]);
      const primary = attempt(first,scoped);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const slow = new Promise<"slow">(resolve => { timer = setTimeout(()=>resolve("slow"),1800); });
        const early = await Promise.race([primary,slow]);
        if (early === "slow") {
          preferRailUntil = Date.now()+15000;
          const backup = attempt(second,scoped);
          const image = await Promise.race([primary,backup]) ?? await primary ?? await backup;
          if (image) return image;
        } else {
          if (early) return early;
          const image = await attempt(second,scoped);
          if (image) return image;
        }
      } finally {
        clearTimeout(timer);
        stopAttempt.abort();
      }
    } else {
      for (const p of candidates) {
        const image = await attempt(p,signal);
        if (image) return image;
      }
    }
    if (partial) return partial;
    // Never fan out on rate limits or connection errors. Only fill the first
    // two missing overview levels, not arbitrary holes at street scale.
    if (transient) throw Error("底图服务暂时不可用");
    if (remaining && tile[0] < Math.min(2,grid.getMaxZoom()) && resolution >= 8) {
      const [z,x,y] = tile;
      const ctx = surface(tileSize,tileSize);
      ctx.imageSmoothingQuality = "high";
      let any = false;
      for (let i=0;i<4;i++) {
        const child = [z+1,x*2+i%2,y*2+(i>>1)];
        const part = await read(child,remaining-1,signal);
        if (!part) {
          if (forVideo && covered(grid.getTileCoordExtent(child))) return;
          continue;
        }
        draw(ctx,area,grid.getTileCoordExtent(child),part);
        part.width = part.height = 1;
        any = true;
      }
      if (any) return ctx.canvas;
    }
  }

  // A video cannot leave a placeholder in a finished frame. If both providers
  // lack this zoom, crop a genuine parent tile or fail the export.
  async function forFrame(tile: TileCoord, signal: AbortSignal) {
    const area = grid.getTileCoordExtent(tile);
    if (!covered(area)) return gap;
    const image = await read(tile,2,signal);
    if (image) return image;
    const [z,x,y] = tile;
    for (let level=z-1; level>=0; level--) {
      const scale = 2 ** (z-level);
      const parent = [level,Math.floor(x/scale),Math.floor(y/scale)];
      const overview = await read(parent,0,signal);
      if (!overview) continue;
      const ctx = surface(tileSize,tileSize);
      draw(ctx,area,grid.getTileCoordExtent(parent),overview);
      overview.width = overview.height = 1;
      return ctx.canvas;
    }
    throw Error("地图来源没有覆盖当前瓦片");
  }

  const source = new LiveSource({
    projection:minecraft,tileGrid:grid,tileSize,wrapX:false,transition:forVideo?0:120,
    loader: async (z,x,y,options) => {
      const signal = AbortSignal.any([options.signal,stop.signal]);
      const image = forVideo ? await forFrame([z,x,y],signal) : await read([z,x,y],2,signal);
      signal.throwIfAborted();
      return image ?? gap;
    }
  });
  // OpenLayers owns the visible queue, parent/child substitution and decoded LRU.
  const layer = new TileLayer({ source, extent, className:"live-base", zIndex:0,
    preload:0, cacheSize:Math.min(768,Math.max(16,Math.floor(48*1024**2/(4*tileSize**2)))) });
  return {layer,source,minimum, dispose() {
    stop.abort();
    layer.dispose();
    source.dispose();
  }};
}
