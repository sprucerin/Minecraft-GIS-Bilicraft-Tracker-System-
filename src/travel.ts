import type {PlayerTrajectoryPoint as Point} from "./types.ts";

export type Gate={x:number;z:number};
export type Position=Gate & {y:number};
export type TeleportZone=import("./map/coordinates.ts").Bounds & {
  id:string;name:string;world:typeof gateWorlds[number];
};
export const jumpColors={speed:"#ff5252",gate:"#c47aff",displacement:"#ffdb46",zone:"#48e28c",back:"#4e9aff"};
export type JumpKind=keyof typeof jumpColors;
export const jumpTitles:Record<JumpKind,string>={speed:"速度与突变",gate:"星门传送",displacement:"位移判定",zone:"传送区识别",back:"/back 指令识别"};
export type JumpSummary={score:number;kind:JumpKind};
export const gateWorlds=["Paralon","HyperionVoid"] as const;
export type GateCatalog={id:string;worlds:Partial<Record<typeof gateWorlds[number],Gate[]>>};
export const defaultAnalysisSpeed=60;
export const minMoveMs=250;
export const minThreshold=30, defaultThreshold=60, maxThreshold=80;

export function sensitivityThreshold(level:number){
  const span=level<50?maxThreshold-defaultThreshold:defaultThreshold-minThreshold;
  return Math.round(defaultThreshold+(50-level)*span/50);
}
export function sensitivityLevel(threshold:number){
  const span=threshold>defaultThreshold?maxThreshold-defaultThreshold:defaultThreshold-minThreshold;
  return Math.round(50+(defaultThreshold-threshold)*50/span);
}

// Four X/Z coordinates per confirmed move, preserving repeated arrivals.
export type JumpEndpoints={world:string;name:string;points:number[]};
export type MileageSummary={retained:number;archived:number;excluded:number;uncertain:number;count:number};
export type RailMatch={alignment:number;route:number;speed:number;fit:number};
export type ScoreDetail={
  prediction?:import("./learning.ts").Prediction;
  score:number;kind:JumpKind;
  speed:number;displacement:number;spike:number;turn:number;
  gate:number;zone:number;back:number;mechanism:number;
  continuous:number;rail:number;deduction:number;
  neighbors:number;median?:number;angle?:number;extreme:boolean;coherence:number;
  gateFrom?:number;gateTo?:number;sameGate?:boolean;gateMissing?:boolean;
  zoneFrom?:string;zoneTo?:string;
  match?:{meters:number;seconds:number;rank:number;score:number};
  railway?:RailMatch;railAvailable:boolean;
};
// Numeric rules are the fixed recording/legacy distance calculation only.
// Interactive views consume scores attached to query results, never stored points.
export type AnalysisRule={
  model?:{mode:import("./learning.ts").Active["mode"];run:import("./learning.ts").TrainingRun};
  speed:number;threshold:number;radius?:number;catalog?:GateCatalog;displacement?:number;
  zones?:ReadonlyArray<TeleportZone>;back?:number;
  rail?:{id:string;networks:Map<string,(a:Position,b:Position,ms:number)=>RailMatch|undefined>};
};
export type TravelRule=number|AnalysisRule;

export function inside(p:Gate,z:TeleportZone){
  return p.x>=z.minX && p.x<=z.maxX && p.z>=z.minZ && p.z<=z.maxZ;
}

export function breakReason(a:Point,b:Point,meters:number,rule:TravelRule){
  if(b.isBreak || a.world!==b.world || a.sessionStart!==b.sessionStart)return "gap";
  // The local slider can both add and remove jumps relative to the server default.
  if(b.jump && typeof rule!=="number")return b.jump.score>=rule.threshold?b.jump.kind:undefined;
  if(b.isTeleport)return "speed";
  if(typeof rule==="number")return meters>Math.max(0,b.timestamp-a.endTime)*rule/1000?"speed":undefined;
  if(b.analysis && b.analysis.score>=rule.threshold)return b.analysis.kind;
}

export function jumpKind(a:Point,b:Point,meters:number,rule:TravelRule){
  const reason=breakReason(a,b,meters,rule);
  return reason==="gap"?undefined:reason;
}
