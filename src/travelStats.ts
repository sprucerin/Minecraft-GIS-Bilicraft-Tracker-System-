import type {JumpKind} from "./travel.ts";

export type ReportKind="rail"|"teleports";
export type TravelTotals={count:number;meters:number;ms:number};
export type TravelGroup=TravelTotals & {label:string;kind?:JumpKind};
export type RailLineTotals=TravelGroup & {lineId?:string;express?:boolean};
export type TravelEvent={
  player:string;world:string;start:number;end:number;meters:number;
  label:string;kind?:JumpKind;
  origin:string;destination:string;
};
export type TeleportPlace={
  world:string;kind:"gate"|"zone";x:number;z:number;name?:string;gateCount?:number;
};
export function networkPlaceKey(p:TeleportPlace){
  return JSON.stringify(p.kind==="gate" && p.name?.trim()
    ?[p.world,p.kind,p.name.trim()]:[p.world,p.kind,p.name,p.x,p.z]);
}
export type TeleportLink={a:number;b:number;forward:number;reverse:number;meanMeters?:number};
export type TeleportNetwork={places:TeleportPlace[];links:TeleportLink[]};
export type TravelStats={
  network?:TeleportNetwork;
  lines?:RailLineTotals[];
  total:TravelTotals;
  players:TravelGroup[];
  groups:TravelGroup[];
  recent:TravelEvent[];
};
