import type { Bounds } from "./map/coordinates.ts";

export const alertPageSize=50;
export const worlds = ["Paralon","HyperionVoid"] as const;
export type AlertWorld = typeof worlds[number];
export type Limits = Record<AlertWorld,Bounds & {enabled:boolean}>;
export type PositionAlert = {
  id:number; name:string; world:AlertWorld; timestamp:number; endTime:number; repeatCount:number;
  x:number; y:number; z:number;
};
export type AlertPage = {rows:PositionAlert[]; through:number; more:boolean};

export function normalizedLimits(value:unknown):Limits {
  if(!validLimits(value))throw Error("请填写有效的 X、Z 范围，下限不能大于上限");
  const clean=({enabled,minX,maxX,minZ,maxZ}:Limits[AlertWorld])=>({enabled,minX,maxX,minZ,maxZ});
  return {Paralon:clean(value.Paralon),HyperionVoid:clean(value.HyperionVoid)};
}

export function outOfBounds(limits:Limits|null,p:{world:string;x:number;z:number}){
  if(!limits || (p.world!=="Paralon" && p.world!=="HyperionVoid"))return false;
  const b=limits[p.world];
  return b.enabled && (p.x<b.minX || p.z<b.minZ || p.x>b.maxX || p.z>b.maxZ);
}

export function validLimits(value:unknown): value is Limits {
  if (!value || typeof value!=="object") return false;
  return worlds.every(world=>{
    const limit=(value as Partial<Limits>)[world];
    return limit && typeof limit.enabled==="boolean" &&
      [limit.minX,limit.maxX,limit.minZ,limit.maxZ].every(Number.isFinite) &&
      limit.minX<=limit.maxX && limit.minZ<=limit.maxZ;
  });
}
