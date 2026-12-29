import { readRailway } from "../map/railway";
import { type Layers, type Vectors } from "../map/vectors";
import type { MapMarkerItem } from "../types";
import type { MapSource } from "../mapSource";
import { api } from "./api";

export async function readSources(world: string, signal: AbortSignal, refresh = false, onPending?:(pending:boolean)=>void) {
  const config = await api<{ sources: MapSource[]; message: string;pending?:boolean }>(
    "basemap?refresh=" + Number(refresh) + "&world=" + encodeURIComponent(world)+(onPending?"&progressive=1":""), {signal});
  onPending?.(!!config.pending);
  if (!config.sources?.length) throw Error(config.message || "底图配置不可用");
  return config.sources;
}

export async function readVector(world: string, kind: keyof Vectors, signal: AbortSignal): Promise<Vectors> {
  if (kind === "rail") {
    const optional = (kind:string)=>api<unknown>("railway/"+kind,{signal}).catch(()=>undefined);
    const [data,lines,stops,config,systems]=await Promise.all([
      api<{features:unknown[]}>("railway/geojson",{signal}),optional("lines"),optional("stations"),optional("config"),optional("systems?summary=1")
    ]);
    signal.throwIfAborted();
    if (!Array.isArray(data.features)) throw Error("铁路数据异常");
    return {rail: readRailway(data.features, world,lines,stops,config,systems)};
  }
  const data = await api<{ markers: MapMarkerItem[] }>("markers?world=" + encodeURIComponent(world), {signal});
  if (!Array.isArray(data.markers)) throw Error("地标数据异常");
  return {markers:data.markers};
}

export async function readOverlay(world: string, l: Layers, base: boolean, signal: AbortSignal) {
  const [sources, markers, rail] = await Promise.all([
    base ? readSources(world, signal) : [],
    l.markers ? readVector(world,"markers",signal) : undefined,
    l.rail ? readVector(world,"rail",signal) : undefined
  ]);
  signal.throwIfAborted();
  return { sources, vectors: { ...markers, ...rail } };
}

export type Positions = {
  names: string[];
  triples: number[];
  snapshotId: string;
};
