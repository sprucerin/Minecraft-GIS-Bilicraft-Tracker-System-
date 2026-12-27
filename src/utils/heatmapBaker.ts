import { density, heatInput, type HeatMapping } from "./density.ts";
import type { Bounds } from "../map/coordinates";
function makeCanvas() {
  return typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
}

export interface BakedHeatmap {
  canvas: HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
  bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  pointCount: number;
  histogram?: Uint32Array;
  bakedAt: number;
  densityMs: number;
  palette: string;
  radius: number;
  intensity: number;
  isHighResViewport?: boolean;
}

export interface BakeHeatmapOptions {
  radius: number;
  intensity: number;
  curve?: HeatMapping;
  histogramBounds?: Bounds;
  colorPalette: 'thermal' | 'plasma' | 'cyberpunk' | 'emerald' | 'flame';
  world?: string;
  targetBounds?: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  isHighResViewport?: boolean;
  maxDimension?: number;
  blocksPerPixel?: number; // Number of MC blocks per image pixel (e.g. 1.0 = 1 block/px, 0.5 = 2 px/block, 2.0 = 1 px per 2 blocks)
}

/**
 * Generate 256-step RGBA lookup table for the selected color palette
 */

export function getPaletteGradientLUT(palette: string): Uint8ClampedArray | null {
  const canvas = makeCanvas();
  canvas.width = 256;
  canvas.height = 1;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return null;
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  if (palette === "thermal") {
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.2, "rgba(0, 0, 255, 0.6)");
    grad.addColorStop(0.4, "rgba(0, 255, 255, 0.8)");
    grad.addColorStop(0.6, "rgba(0, 255, 0, 0.9)");
    grad.addColorStop(0.8, "rgba(255, 255, 0, 0.95)");
    grad.addColorStop(1.0, "rgba(255, 0, 0, 1.0)");
  } else if (palette === "plasma") {
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.25, "rgba(13, 8, 135, 0.6)");
    grad.addColorStop(0.5, "rgba(177, 42, 144, 0.8)");
    grad.addColorStop(0.75, "rgba(237, 121, 83, 0.9)");
    grad.addColorStop(1.0, "rgba(240, 249, 33, 1.0)");
  } else if (palette === "cyberpunk") {
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.25, "rgba(0, 240, 255, 0.6)");
    grad.addColorStop(0.6, "rgba(255, 0, 128, 0.85)");
    grad.addColorStop(1.0, "rgba(255, 230, 0, 1.0)");
  } else if (palette === "emerald") {
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.3, "rgba(15, 118, 110, 0.6)");
    grad.addColorStop(0.7, "rgba(16, 185, 129, 0.85)");
    grad.addColorStop(1.0, "rgba(254, 240, 138, 1.0)");
  } else {
    // flame (default)
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
    grad.addColorStop(0.2, "rgba(180, 20, 0, 0.5)");
    grad.addColorStop(0.5, "rgba(245, 120, 0, 0.8)");
    grad.addColorStop(0.8, "rgba(255, 200, 0, 0.9)");
    grad.addColorStop(1.0, "rgba(255, 255, 255, 1.0)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

/**
 * Synchronously bake heatmap points into an offscreen canvas in world coordinate space
 */

export function bakeHeatmap(points: Float32Array, options: BakeHeatmapOptions): BakedHeatmap | null {
  if (!points || points.length === 0) {
    return null;
  }

  // 1. Calculate coordinate bounding box (either from targetBounds or from points)
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  if (options.targetBounds) {
    minX = options.targetBounds.minX;
    maxX = options.targetBounds.maxX;
    minZ = options.targetBounds.minZ;
    maxZ = options.targetBounds.maxZ;
  } else {
    for (let i = 0; i < points.length; i += 2) {
      const p = {
        x: points[i],
        z: points[i + 1]
      };
      if (typeof p.x !== "number" || typeof p.z !== "number") continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }
  if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minZ) || !isFinite(maxZ)) {
    return null;
  }

  // Physical spread radius (Minecraft blocks):
  // Defines the circular influence range centered at each coordinate point.
  const radiusBlocks = Math.max(3, options.radius || 20);

  // Add margin around bounding box to prevent gradient clipping at edges
  const paddingBlocks = options.targetBounds ? 0 : Math.max(radiusBlocks * 1.5, 30);
  minX -= paddingBlocks;
  maxX += paddingBlocks;
  minZ -= paddingBlocks;
  maxZ += paddingBlocks;
  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxZ - minZ);

  // 2. Select offscreen canvas resolution (High-resolution baking with no pixelation/aliasing)
  // Ensure we allocate enough pixels per Minecraft block so that zoomed-in views stay smooth
  let canvasW: number;
  let canvasH: number;
  if (options.blocksPerPixel && options.blocksPerPixel > 0) {
    canvasW = Math.max(1, Math.round(worldW / options.blocksPerPixel));
    canvasH = Math.max(1, Math.round(worldH / options.blocksPerPixel));
    const maxDim = options.maxDimension || 4096;
    if (canvasW > maxDim || canvasH > maxDim) {
      const clampFactor = maxDim / Math.max(canvasW, canvasH);
      canvasW = Math.max(1, Math.round(canvasW * clampFactor));
      canvasH = Math.max(1, Math.round(canvasH * clampFactor));
    }
  } else {
    // Determine canvas resolution: allocate at least 2 to 4 pixels per block for close-ups,
    // up to a high-density 4096 max texture limit
    const desiredPixelsPerBlock = 3.0;
    const targetW = Math.round(worldW * desiredPixelsPerBlock);
    const targetH = Math.round(worldH * desiredPixelsPerBlock);
    const MAX_DIM = options.maxDimension || 4096;
    if (Math.max(targetW, targetH) <= MAX_DIM) {
      canvasW = Math.max(512, targetW);
      canvasH = Math.max(512, targetH);
    } else {
      if (worldW >= worldH) {
        canvasW = MAX_DIM;
        canvasH = Math.max(256, Math.min(MAX_DIM, Math.round(MAX_DIM * (worldH / worldW))));
      } else {
        canvasH = MAX_DIM;
        canvasW = Math.max(256, Math.min(MAX_DIM, Math.round(MAX_DIM * (worldW / worldH))));
      }
    }
  }

  // 3. Coordinate scale factors
  const scaleX = canvasW / worldW;
  const scaleZ = canvasH / worldH;

  // 4. Create Offscreen Alpha Canvas
  const alphaCanvas = makeCanvas();
  alphaCanvas.width = canvasW;
  alphaCanvas.height = canvasH;
  const alphaCtx = alphaCanvas.getContext("2d", {
    willReadFrequently: true
  }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!alphaCtx) return null;

  const stampRadius=Math.max(1,Math.min(1024,Math.round(radiusBlocks*scaleX)));
  const startDensity=performance.now();
  const field=density(points,minX,minZ,scaleX,scaleZ,canvasW,canvasH,stampRadius,options.intensity,options.curve);
  const densityMs=performance.now()-startDensity;
  const palette=getPaletteGradientLUT(options.colorPalette);
  if(!palette)throw Error("无法读取配色方案");
  const frame=alphaCtx.createImageData(canvasW,canvasH);
  const target=frame.data;
  // Count non-empty pixels before color mapping, not points or output colors.
  // Live previews extend beyond the viewport. Clip those margins away.
  const clip=options.histogramBounds;
  const histogram=clip ? new Uint32Array(256) : undefined;
  const x0=clip ? (clip.minX-minX)*scaleX-.5 : 0, x1=clip ? (clip.maxX-minX)*scaleX-.5 : 0;
  const y0=clip ? (clip.minZ-minZ)*scaleZ-.5 : 0, y1=clip ? (clip.maxZ-minZ)*scaleZ-.5 : 0;
  for(let y=0,k=0;y<canvasH;y++)for(let x=0;x<canvasW;x++,k+=4) {
    const d=field.depth(x,y);
    if(d<=0)continue;
    if(histogram && x>=x0 && x<x1 && y>=y0 && y<y1)histogram[heatInput(d)]++;
    const index=field.level(d)*4;
    if(!index)continue;
    target[k]=palette[index];
    target[k+1]=palette[index+1];
    target[k+2]=palette[index+2];
    target[k+3]=palette[index+3];
  }
  alphaCtx.putImageData(frame,0,0);
  return {
    canvas: alphaCanvas,
    bounds: {
      minX,
      maxX,
      minZ,
      maxZ
    },
    pointCount: field.count,
    histogram,
    bakedAt: Date.now(),
    densityMs,
    palette: options.colorPalette,
    radius: options.radius,
    intensity: options.intensity,
    isHighResViewport: options.isHighResViewport
  };
}
