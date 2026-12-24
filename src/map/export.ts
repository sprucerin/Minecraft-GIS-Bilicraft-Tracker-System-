import type { PlayerStats } from "../types";
import { timeWindow } from "../shared";
import { boundQuery } from "../utils/frames";
import { api } from "../utils/api";
import { readOverlay, type Positions } from "../utils/capture";
import { renderPacked, dispose, type HeatStyle } from "../utils/renderHeat";
import { collectTiles } from "./basemap";
import type { TileQuality } from "./tileGrid";
import { slice, type Bounds } from "./coordinates";
import { renderOnce } from "./raster";
import { setTracks, paintTracks, setStations } from "./railLayers";
import { vectorLayers, visibility, replace, markerFeatures, gridFeatures, radarFeatures, type Layers } from "./vectors";

type ExportJob = {
  world: string; filter: string; bounds: Bounds; style: HeatStyle; layers: Layers;
  base: boolean; showHeat: boolean; players: PlayerStats[]; quality: TileQuality;
};

// Pin a rolling window once for all sections of the same print.
function exportFilter(filter: string) {
  const q = new URLSearchParams(filter);
  const range = q.get("timeRange") ?? "all";
  if (range === "all" || range === "custom") return filter;
  const [from, to] = timeWindow(range);
  q.set("timeRange", "custom");
  q.set("customStartTime", String(from));
  q.set("customEndTime", String(to));
  return q.toString();
}

// Render into the independent export canvas. No live map or persistent frame is touched.
export async function renderExport(ctx: CanvasRenderingContext2D, job: ExportJob, signal: AbortSignal,
  report: (text: string) => void) {
  const { world, bounds: b, style, layers: l, base, showHeat, players } = job;
  const filter = exportFilter(job.filter);
  let database: string | undefined;
  const { width, height } = ctx.canvas;
  const ratio = Math.max((b.maxX-b.minX)/width, (b.maxZ-b.minZ)/height);
  const { sources, vectors } = await readOverlay(world, l, base, signal);
  ctx.fillStyle = "#101b28";
  ctx.fillRect(0,0,width,height);
  let missing = 0;
  if (base) {
    ctx.save();
    ctx.filter = "brightness(" + l.light + "%)";
    try {
      const tiles = await collectTiles(ctx,b,sources,signal,n => report("加载底图 " + Math.floor(n*100) + "%"),job.quality);
      missing = tiles.missing;
    } finally { ctx.restore(); }
  }
  const pad = Math.max(style.radius, 2 * ratio);
  const expand = (r: Bounds) => ({ minX:r.minX-pad,maxX:r.maxX+pad,minZ:r.minZ-pad,maxZ:r.maxZ+pad });
  const edge = 2048, cols = Math.ceil(width/edge), rows = Math.ceil(height/edge);
  // Spread the remainder across sections. At four pixels per block a final
  // strip of one to three pixels would be smaller than the heat baker's unit.
  const stepX = Math.ceil(width/cols), stepY = Math.ceil(height/rows);
  const v = vectorLayers();
  try {
    visibility(v,l);
    if (l.grid) replace(v.grid,gridFeatures(b,ratio));
    if (vectors.rail) {
      setTracks(v,vectors.rail);
      paintTracks(v,vectors.rail,undefined,"",l.railWidth/100);
      setStations(v,vectors.rail,ratio,undefined,"",l.railWidth/100);
    }
    if (vectors.markers) replace(v.markers,markerFeatures(vectors.markers,l));
    if (l.radar) replace(v.radar,radarFeatures(players,world));
    const layers = Object.values(v).filter(layer => layer.getVisible());
    let index = 0;
    for (let y = 0; y < height; y += stepY) for (let x = 0; x < width; x += stepX) {
      signal.throwIfAborted();
      const w = Math.min(stepX,width-x), h = Math.min(stepY,height-y);
      const rect = slice(b,width,height,x,y,w,h);
      if (showHeat) {
        report("绘制热力图 " + ++index + " / " + cols * rows);
        const { triples, snapshotId } = await api<Positions>("heatmap/view?" + filter + "&" + boundQuery(expand(rect)),{signal});
        database ??= snapshotId;
        if (database !== snapshotId) throw Error("数据库已更改，请重新导出");
        const xy = new Float32Array(triples.length/3*2);
        for (let i=0, j=0; i<triples.length; i+=3) {
          xy[j++]=triples[i];
          xy[j++]=triples[i+1];
        }
        const part = await renderPacked(xy,rect,{...style,blocksPerPixel:ratio,maxDimension:edge},signal);
        try {
          signal.throwIfAborted();
          if (part) {
            ctx.globalAlpha = l.heatAlpha/100;
            ctx.drawImage(part.canvas,x,y,w,h);
            ctx.globalAlpha = 1;
          }
        } finally { dispose(part); }
      }
      if (layers.length) await renderOnce(ctx,rect,layers,signal,x,y,w,h);
    }
    return missing;
  } finally {
    for (const layer of Object.values(v)) {
      layer.getSource()?.dispose();
      layer.dispose();
    }
  }
}
