import {createHash} from "node:crypto";
import type {Request} from "express";
import {defaultThreshold,minThreshold,maxThreshold,gateWorlds,type GateCatalog,type TeleportZone,type AnalysisRule} from "../src/travel.ts";
import {landmarks} from "./remote.ts";
import {number} from "./validation.ts";

// A single read of both worlds supplies the same fixed coordinates to the
// browser, its video renderer, and the corresponding statistics requests.
export class AnalysisRegistry {
  private remote?:import("./remote.ts").Remote;
  constructor(remote?:import("./remote.ts").Remote){this.remote=remote}
  private entries=new Map<string,{site:string;catalog:GateCatalog}>();
  async load(site:string){
    const worlds:GateCatalog["worlds"]={};
    const results=await Promise.allSettled(gateWorlds.map(w=>landmarks(w,site,false,this.remote)));
    results.forEach((result,i)=>{
      if(result.status!=="fulfilled")return;
      worlds[gateWorlds[i]]=result.value.markers.filter(m=>m.type==="stargate")
        .map(({x,z,cleanLabel})=>({x,z,name:cleanLabel})).sort((a,b)=>a.x-b.x || a.z-b.z);
    });
    const id=createHash("sha256").update(JSON.stringify([site,worlds])).digest("hex").slice(0,24);
    const catalog={id,worlds};
    this.entries.delete(id);
    if(this.entries.size>=8)this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id,{catalog,site});
    return catalog;
  }
  rule(q:Request["query"],site:string,zones:TeleportZone[]=[]):AnalysisRule|undefined{
    if(q.teleportSpeed==null && q.gateRadius==null && q.displacement==null && q.zones==null && q.back==null && q.threshold==null)return;
    const threshold=number(Number(q.threshold??defaultThreshold),minThreshold,maxThreshold,true);
    const speed=number(Number(q.teleportSpeed),0.01,30000000);
    const radius=number(Number(q.gateRadius??0),0,30000000);
    const displacement=q.displacement==null?Infinity:number(Number(q.displacement));
    const back=number(Number(q.back??0));
    const checkZones=q.zones==="1";
    const needsCatalog=radius>0 || (checkZones && q.gateId!=null);
    const entry=needsCatalog?this.entries.get(String(q.gateId)):undefined;
    if(needsCatalog && (!entry || entry.site!==site))throw Error("星门数据已过期，请重新加载星门");
    return {speed,threshold,radius,catalog:entry?.catalog,displacement,back,zones:checkZones?zones:undefined};
  }
}
