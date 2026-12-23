import Map from "ol/Map.js";
import View from "ol/View.js";
import type BaseLayer from "ol/layer/Base.js";
import { getWidth, getHeight } from "ol/extent.js";
import { minecraft, toExtent, type Bounds } from "./coordinates.ts";

export function surface(w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("无法分配画布，请降低分辨率");
  return ctx;
}

// A finite map with no DOM, interactions, rotation or link to a live View.
// Crop the subpixel margin introduced by rounding the output to whole pixels.
export async function renderOnce(
  ctx: CanvasRenderingContext2D, b: Bounds, layers: BaseLayer[], signal: AbortSignal,
  x: number, y: number, width: number, height: number
) {
  signal.throwIfAborted();
  const extent = toExtent(b);
  const resolution = Math.max(getWidth(extent) / width, getHeight(extent) / height);
  const target = surface(width, height).canvas;
  const map = new Map({
    target, layers, controls: [], interactions: [], pixelRatio: 1, maxTilesLoading: 8,
    view: new View({
      projection: minecraft, enableRotation: false, resolution,
      minResolution: resolution / 2, maxResolution: resolution * 2,
      center: [extent[0] + width * resolution / 2, extent[3] - height * resolution / 2]
    })
  });
  let stop: () => void;
  try {
    await new Promise<void>((ready, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      map.once("rendercomplete", () => ready());
      map.renderSync();
    });
    signal.throwIfAborted();
    ctx.drawImage(target, 0, 0, getWidth(extent) / resolution, getHeight(extent) / resolution,
      x, y, width, height);
  } finally {
    signal.removeEventListener("abort", stop!);
    map.getLayers().clear();
    map.dispose();
    target.width = target.height = 1;
  }
}
