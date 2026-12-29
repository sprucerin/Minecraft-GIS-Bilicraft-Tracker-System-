import {inside,type AnalysisRule,type Gate,type JumpKind,type TravelRule} from "../src/travel.ts";
import type {TeleportPlace} from "../src/travelStats.ts";

// A place can explain a move without being the strongest numerical feature.
// Resolve overlaps without changing the score. Remaining near one gate
// is weak evidence and should not overrule a transfer between zones.
export function classify(gate:number,zone:number,back:number,displacement:number,sameGate:boolean):JumpKind{
  const strongest=Math.max(gate,zone,back);
  if(strongest<Math.max(6,displacement))return displacement>=4?"displacement":"speed";
  if(gate===strongest || gate>0 && zone>0 && !sameGate)return "gate";
  return back===strongest?"back":"zone";
}

function catalogIn(rule:AnalysisRule,world:string){
  return world==="Paralon" || world==="HyperionVoid"?rule.catalog?.worlds[world]:undefined;
}

export function gatesIn(rule:AnalysisRule,world:string){
  return rule.radius?catalogIn(rule,world):undefined;
}

// The name index belongs to a single immutable world snapshot. A zone is
// an alias for an existing gate, never an additional physical gate site.
type Gates=NonNullable<ReturnType<typeof catalogIn>>;
const byName=new WeakMap<Gates,Map<string,Gates>>();
export function matchingGates(rule:AnalysisRule,world:string,zoneName?:string){
  if(!zoneName)return;
  const gates=catalogIn(rule,world);
  if(!gates)return;
  let names=byName.get(gates);
  if(!names){
    names=new Map();
    for(const gate of gates){
      const name=gate.name?.trim();
      if(!name)continue;
      const group=names.get(name);
      if(group)group.push(gate);
      else names.set(name,[gate]);
    }
    byName.set(gates,names);
  }
  return names.get(zoneName.trim());
}

export function near(p:Gate,gates:Gate[],r:number){
  let lo=0,hi=gates.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(gates[mid].x<p.x-r)lo=mid+1;else hi=mid;
  }
  let best: {index:number;distance:number;fit:number}|undefined;
  for(let i=lo;i<gates.length && gates[i].x<=p.x+r;i++){
    const d=Math.hypot(p.x-gates[i].x,p.z-gates[i].z);
    if(d<=r && (!best || d<best.distance))best={index:i,distance:d,fit:1-(d/r)**2};
  }
  return best;
}

export function zoneAt(rule:AnalysisRule,world:string,p:Gate){
  return rule.zones?.find(z=>z.world===world && inside(p,z));
}

export const coordinates=(x:number,z:number)=>"X "+Math.round(x)+" · Z "+Math.round(z);

// Resolve only reported events, including hits in the packed score cache.
// Never expose catalogue IDs, zone bounds or unvisited places to visitors.
export function placeAt(rule:TravelRule,world:string,kind:JumpKind,p:Gate):TeleportPlace|undefined{
  if(typeof rule==="number")return;
  const zone=zoneAt(rule,world,p);
  if(zone){
    const matches=matchingGates(rule,world,zone.name);
    if(matches){
      const distance2=(g:Gate)=>(g.x-p.x)**2+(g.z-p.z)**2;
      const {x,z,name}=matches.reduce((best,g)=>distance2(g)<distance2(best)?g:best);
      return {world,kind:"gate",x,z,name};
    }
  }
  if(kind!=="zone" || !zone){
    const gates=gatesIn(rule,world);
    const hit=gates && near(p,gates,rule.radius!);
    if(gates && hit){
      const {x,z,name}=gates[hit.index];
      return {world,kind:"gate",x,z,name};
    }
  }
  if(zone)return {world,kind:"zone",x:(zone.minX+zone.maxX)/2,z:(zone.minZ+zone.maxZ)/2,name:zone.name};
}

export function endpointLabel(kind:JumpKind,place:TeleportPlace|undefined,p:Gate){
  return ((kind==="gate" || kind==="zone") && place?.name) || coordinates(p.x,p.z);
}

export function routeName(rule:TravelRule,world:string,kind:JumpKind,a:Gate,b:Gate){
  if(kind!=="gate" && kind!=="zone")return;
  const label=(p:Gate)=>endpointLabel(kind,placeAt(rule,world,kind,p),p);
  return label(a)+" → "+label(b);
}
