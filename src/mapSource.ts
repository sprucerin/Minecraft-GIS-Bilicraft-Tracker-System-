/** Standard export resolution, in Minecraft blocks per pixel. Smaller values show more detail. */
export const exportResolutions = [32, 16, 8, 4] as const;
export type ExportResolution = typeof exportResolutions[number];
export const defaultExportLimit: ExportResolution = 16;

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
};
