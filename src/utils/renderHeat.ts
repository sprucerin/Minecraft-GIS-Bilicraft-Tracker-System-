import { bakeHeatmap, type BakeHeatmapOptions, type BakedHeatmap } from "./heatmapBaker.ts";
import type { Bounds } from "../map/coordinates.ts";

export type HeatStyle = Pick<BakeHeatmapOptions, "radius" | "intensity" | "colorPalette" | "curve">;

export function dispose(b?: BakedHeatmap | null) {
  if (b && "close" in b.canvas) b.canvas.close();
}
// A viewport and an export can render concurrently. Lease a worker for one
// job at a time and reuse it between adjacent export tiles or viewport changes.
const idleWorkers = new Map<Worker, ReturnType<typeof setTimeout>>();

function acquireWorker() {
  const worker = idleWorkers.keys().next().value;
  if (!worker) return new Worker(new URL("./heat.worker.ts", import.meta.url), {
    type: "module"
  });
  clearTimeout(idleWorkers.get(worker));
  idleWorkers.delete(worker);
  return worker;
}

function releaseWorker(worker: Worker) {
  worker.onmessage = null;
  worker.onerror = null;
  if (idleWorkers.size >= 2) {
    worker.terminate();
    return;
  }
  idleWorkers.set(worker, setTimeout(() => {
    idleWorkers.delete(worker);
    worker.terminate();
  }, 30000));
}

export async function renderPacked(xy: Float32Array, bounds: Bounds, opts: BakeHeatmapOptions, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!xy.length) return null;
  const options = {
    ...opts,
    targetBounds: bounds
  };
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return bakeHeatmap(xy, options);
  return new Promise<BakedHeatmap>((resolve, reject) => {
    const worker = acquireWorker();
    const clean = (reuse = false) => {
      signal.removeEventListener("abort", stop);
      if (reuse) releaseWorker(worker);else worker.terminate();
    };
    const stop = () => {
      clean();
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, {
      once: true
    });
    worker.onmessage = ({
      data
    }) => {
      clean(true);
      if (data.error) reject(Error(data.error));else resolve(data);
    };
    worker.onerror = () => {
      clean();
      reject(Error("热力图工作线程发生错误"));
    };
    worker.postMessage({
      xy,
      options
    }, [xy.buffer]);
  });
}
