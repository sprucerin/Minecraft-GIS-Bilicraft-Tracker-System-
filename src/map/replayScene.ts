import type {TravelRule} from "../travel.ts";
import { atTime, inWorld, type RecordSet, type ReplayPlayer, type Trail } from "../utils/replay.ts";
import { metrics, type playbackAxis } from "../utils/track.ts";
import { colorScale, type ColorMode } from "./trackColors.ts";
import { toMap, type Camera } from "./coordinates.ts";
import type { RailTarget } from "./railway.ts";
import type { Layers, Vectors } from "./vectors.ts";

export type ReplayStyle = {
  solid:string; trackWidth:number; trackAlpha:number;
  roster: ReplayPlayer[]; mode: ColorMode; speed:TravelRule;
  smooth: boolean; showTeleports: boolean; trail: Trail; fade: boolean;
};

export function sceneTracks(records: RecordSet[], world: string, style: ReplayStyle) {
  const {roster,mode,speed,smooth,showTeleports,trail,fade} = style;
  return records.map((r,i) => {
    const rows = inWorld(r.trajectory,world);
    const figures = metrics(rows,speed);
    const scale = colorScale(rows,mode,figures,roster.length > 1 ? roster[i].tint : mode==="solid" ? style.solid : undefined);
    return {width:style.trackWidth/100,opacity:style.trackAlpha/100,name:r.name,rows,scale,figures,smooth,showTeleports,speed,trail,fade};
  });
}

export type SceneView = {
  camera: Camera; vectors: Vectors; system: string; focus?: RailTarget;
  base: boolean; railway: boolean; markers: boolean;
};
export type ReplayJob = SceneView & {
  layers: Layers; records: RecordSet[]; style: ReplayStyle; follow?: number | "all";
  axis: ReturnType<typeof playbackAxis>; rate: number; seconds: number;
};

export function followCamera(cursors: ReturnType<typeof atTime>[], follow: ReplayJob["follow"],
  [w,h]: number[], resolution: number) {
  const xy = cursors.flatMap((f,i) => f && !f.gap && (follow === "all" || follow === i) ? [toMap(f.x,f.z)] : []);
  if (!xy.length) return;
  const xs = xy.map(c => c[0]), ys = xy.map(c => c[1]);
  const a = Math.min(...xs), b = Math.max(...xs), u = Math.min(...ys), v = Math.max(...ys);
  const needed = Math.max((b-a)/Math.max(1,w-140),(v-u)/Math.max(1,h-200));
  return {center:[(a+b)/2,(u+v)/2], resolution:needed > resolution ? needed*1.1 : resolution};
}
