import TileGrid from "ol/tilegrid/TileGrid.js";
import { getArea, getIntersection } from "ol/extent.js";
import type { Extent } from "ol/extent.js";
import { publicRailURL, type MapSource, type ExportResolution } from "../mapSource.ts";
import { toMap } from "./coordinates.ts";
import type { TileCoord } from "ol/tilecoord.js";

export type TileQuality = ExportResolution | "native";
type GridSpec = Pick<MapSource, "tileSize" | "scale" | "maxDepth" | "originX" | "originZ">;

export function exportQuality(limit: ExportResolution, selected: boolean, base: boolean, heat: boolean): TileQuality {
  return selected && base && heat ? "native" : limit;
}

export function supportsExportLimit(spec: GridSpec, limit: ExportResolution) {
  return spec.maxDepth > 0 && 2 ** spec.maxDepth / spec.scale >= limit;
}

// Both display and print grids count from the same coarse end. Only a standard
// (non-native) export uses the saved resolution limit.
export function sourceGrid(spec: GridSpec, limit?: ExportResolution) {
  const resolutions = Array.from({ length: spec.maxDepth + 1 }, (_, z) => 2 ** (spec.maxDepth - z) / spec.scale);
  if (limit && !supportsExportLimit(spec,limit)) throw Error("地图来源没有符合导出上限的层级");
  return new TileGrid({
    origin: toMap(spec.originX, spec.originZ),
    tileSize: spec.tileSize,
    resolutions: limit ? resolutions.filter((r,z) => r >= limit && z < spec.maxDepth) : resolutions
  });
}

export function tileURL(spec: MapSource, [z,x,y]: TileCoord) {
  return ["/api/tiles", spec.key, spec.maxDepth - z, x, y].join("/");
}

// Keep the same proxy/cache key for direct reads and same-origin recovery.
export function tileRequest(spec: MapSource, coord: TileCoord) {
  const url = tileURL(spec,coord);
  if (spec.kind !== "railway" || !spec.direct) return {url};
  const [z,x,y] = coord;
  return {url, direct: publicRailURL(spec.direct,spec.maxDepth-z,x,y)};
}

// The server counts depth from the finest level. OL counts zoom from the coarsest.
export function tilePlan(spec: MapSource, extent: Extent, resolution: number, quality: TileQuality) {
  const native = quality === "native";
  const pyramid = sourceGrid(spec, native ? undefined : quality);
  let z = native ? spec.maxDepth : pyramid.getZForResolution(resolution, -1);
  let range = pyramid.getTileRangeForExtentAndZ(extent, z);
  while (!native && z > 0 && range.getWidth() * range.getHeight() > 16000) {
    range = pyramid.getTileRangeForExtentAndZ(extent, --z);
  }
  const count = range.getWidth() * range.getHeight();
  if (!Number.isSafeInteger(count) || count > (native ? 2000000 : 16000)) throw Error("底图范围过大，请缩小范围");
  // Only one level can enter the queue of this one-shot render.
  const grid = new TileGrid({
    origin: pyramid.getOrigin(z), tileSize: spec.tileSize, resolutions: [pyramid.getResolution(z)]
  });
  const url = (x: number, y: number) => tileURL(spec,[z,x,y]);
  const request = (x: number,y: number) => tileRequest(spec,[z,x,y]);
  return { grid, url, request, count, spec };
}

export function replacements(grid: TileGrid, gaps: Extent[]) {
  const wanted = new Set<string>();
  for (const gap of gaps) {
    grid.forEachTileCoord(gap, 0, coord => {
      if (getArea(getIntersection(gap, grid.getTileCoordExtent(coord))) > 0) wanted.add(coord.join("/"));
    });
  }
  return wanted;
}
