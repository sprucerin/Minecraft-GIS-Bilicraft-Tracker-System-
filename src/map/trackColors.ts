import type { Point } from "../shared.ts";
import { metersPerSecond, type metrics } from "../utils/track.ts";

export type ColorMode = "time" | "speed" | "height" | "solid";
export const modes: Record<ColorMode,string> = {time:"按时间",speed:"按速度",height:"按海拔",solid:"纯色"};
const timeStops = ["#58268d","#924eb6","#e97187","#ffb65c","#fff76b"];
const valueStops = ["#ff4848","#ffe059","#89ddff"];

// Share the same stops with the legend. Quantization lets one OpenLayers
// multi-line feature carry many disjoint runs without a feature per sample.
function ramp(stops:string[]) {
  const values = stops.map(s=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16)));
  const colors = Array.from({length:97},(_,i)=>{
    const x=i*(values.length-1)/96;
    const k=Math.min(Math.floor(x),values.length-2);
    return "#"+values[k].map((v,j)=>Math.round(v+(values[k+1][j]-v)*(x-k)).toString(16).padStart(2,"0")).join("");
  });
  return {colors,background:"linear-gradient(90deg,"+stops.join(",")+")"};
}
const timeRamp = ramp(timeStops), valueRamp = ramp(valueStops);
export function colorScale(rows: Point[], mode: ColorMode, stats: ReturnType<typeof metrics>, tint?:string) {
  const min = mode==="time" ? rows[0]?.timestamp ?? 0 : mode==="speed" ? 0 : stats.min;
  const max = mode==="time" ? rows.at(-1)?.timestamp ?? 0 : mode==="speed" ? stats.fastest : stats.max;
  const palette = mode==="time" ? timeRamp : valueRamp;
  function level(value:number) {
    return min===max ? .5 : Math.min(1,Math.max(0,(value-min)/(max-min)));
  }
  function segment(a: Point,b: Point) {
    if(tint)return [0,0] as const;
    if (mode==="speed") {
      const rate = level(metersPerSecond(a,b));
      return [rate,rate] as const;
    }
    const key = mode==="height" ? "y" : "timestamp";
    return [level(a[key]),level(b[key])] as const;
  }
  return {min,max,mode,segment,tint,background:palette.background,color:(v:number)=>tint??palette.colors[Math.round(v*96)]};
}

export type ColorScale = ReturnType<typeof colorScale>;
