/** Standard export resolution, in Minecraft blocks per pixel. Smaller values show more detail. */
export const exportResolutions = [32, 16, 8, 4] as const;
export type ExportResolution = typeof exportResolutions[number];
export const defaultExportLimit: ExportResolution = 16;

// Only this public, CORS-enabled tile bucket can be addressed by a browser.
// Never pass on an administrator's site URL, query parameters or credentials.
export const railwayTileOrigin = "https://pub-051657fe55414cbea2688a0d4c5ecd76.r2.dev";
type PublicRailTiles = { directory: string; format: string; maxZoom: number };
const directoryPattern = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const formats = ["png","jpg","jpeg","webp"];

export function publicRailTiles(template: string, maxZoom: number): PublicRailTiles | undefined {
  const prefix = railwayTileOrigin + "/";
  if (!template.startsWith(prefix)) return;
  const [directory,format,...rest] = template.slice(prefix.length).split("/{z}/{x}/{y}.");
  if (rest.length || !directoryPattern.test(directory) || !formats.includes(format)) return;
  return {directory,format,maxZoom};
}

export function publicRailURL(tiles: PublicRailTiles, depth: number, x: number, y: number) {
  const {directory,format,maxZoom} = tiles;
  const zoom = maxZoom - depth;
  if (!directoryPattern.test(directory) || !formats.includes(format) ||
      ![maxZoom,depth,x,y].every(Number.isInteger) || maxZoom > 24 || depth < 0 || zoom < 0 ||
      x < 0 || y < 0 || x >= 2 ** zoom || y >= 2 ** zoom) return null;
  return [railwayTileOrigin,directory,zoom,x,y].join("/") + "." + format;
}

/** Coordinates are world blocks. A depth of 0 is the finest native tile. */
export type MapSource = {
  key: string;
  kind: "dynmap" | "railway";
  world: string;
  tileSize: number;
  scale: number;
  originX: number;
  originZ: number;
  maxDepth: number;
  nativeDepth?: number; // Coarsest published level before overview synthesis.
  direct?: PublicRailTiles;
};
