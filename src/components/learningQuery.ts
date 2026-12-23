import type {Summary} from "../learning";
import {api} from "../utils/api";
import type {State} from "./common";

// A historical run can need gate coordinates even when the live filter is off.
export async function scanQuery(app:State,run:Summary|undefined,signal:AbortSignal){
  const params=new URLSearchParams(app.travel.query);
  if(!run)return params;
  params.set("run",run.id);
  if(run.profile.radius && !params.has("gateId") && app.settings.targetUrl){
    try{
      const gates=await api<{id:string}>("analysis/gates",{signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
      params.set("gateId",gates.id);
    }catch{signal.throwIfAborted()}
  }
  return params;
}
