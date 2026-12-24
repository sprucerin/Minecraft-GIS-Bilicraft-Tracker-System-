import {createHash} from "node:crypto";
import type {Request} from "express";
import {defaultThreshold,minThreshold,maxThreshold,gateWorlds,type GateCatalog,type TeleportZone,type AnalysisRule} from "../src/travel.ts";
import {landmarks,railway} from "./remote.ts";
import {number,object} from "./validation.ts";
import {readRailway} from "../src/map/railway.ts";
import {railMatcher} from "./railEvidence.ts";

// A single read of both worlds supplies the same fixed coordinates to the
// browser, its video renderer, and the corresponding statistics requests.
export class AnalysisRegistry {
  private rails=new Map<string,{site:string;rail:NonNullable<AnalysisRule["rail"]>}>();
  async loadRail(site:string){
    const data=object(await railway("geojson",site));
    if(!Array.isArray(data.features))throw Error("无法读取铁路线");
    const id=createHash("sha256").update(JSON.stringify([site,data.features])).digest("hex").slice(0,24);
    let entry=this.rails.get(id);
    if(!entry){
      const rail:NonNullable<AnalysisRule["rail"]>={id,networks:new Map()};
      for(const w of gateWorlds){
        const matcher=railMatcher(readRailway(data.features,w));
        if(matcher)rail.networks.set(w,matcher);
      }
      entry={site,rail};
      if(this.rails.size>=3)this.rails.delete(this.rails.keys().next().value!);
      this.rails.set(id,entry);
    }
    return {id,worlds:[...entry.rail.networks.keys()]};
  }
  private entries=new Map<string,{site:string;catalog:GateCatalog}>();
  async load(site:string){
    const worlds:GateCatalog["worlds"]={};
    const results=await Promise.allSettled(gateWorlds.map(w=>landmarks(w,site)));
    results.forEach((result,i)=>{
      if(result.status!=="fulfilled")return;
      worlds[gateWorlds[i]]=result.value.markers.filter(m=>m.type==="stargate")
        .map(({x,z})=>({x,z})).sort((a,b)=>a.x-b.x);
    });
    const id=createHash("sha256").update(JSON.stringify([site,worlds])).digest("hex").slice(0,24);
    const catalog={id,worlds};
    this.entries.delete(id);
    if(this.entries.size>=8)this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id,{catalog,site});
    return catalog;
  }
  rule(q:Request["query"],site:string,zones:TeleportZone[]=[],railSite=""):AnalysisRule|undefined{
    if(q.teleportSpeed==null && q.gateRadius==null && q.displacement==null && q.zones==null && q.back==null && q.threshold==null && q.railId==null)return;
    const threshold=number(Number(q.threshold??defaultThreshold),minThreshold,maxThreshold,true);
    const network=q.railId?this.rails.get(String(q.railId)):undefined;
    if(q.railId && (!network || network.site!==railSite))throw Error("铁路数据已过期，请重新加载铁路");
    const speed=number(Number(q.teleportSpeed),0.01,30000000);
    const radius=number(Number(q.gateRadius??0),0,30000000);
    const displacement=q.displacement==null?Infinity:number(Number(q.displacement));
    const back=number(Number(q.back??0));
    const checkZones=q.zones==="1";
    const entry=radius?this.entries.get(String(q.gateId)):undefined;
    if(radius && (!entry || entry.site!==site))throw Error("星门数据已过期，请重新加载星门");
    return {speed,threshold,rail:network?.rail,radius,catalog:entry?.catalog,displacement,back,zones:checkZones?zones:undefined};
  }
}
