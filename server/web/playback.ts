import { defaultAnalysisSpeed, defaultThreshold, type AnalysisRule } from "../../src/travel.ts";
import type { Deployed } from "../learning/predict.ts";
import type { Store } from "../store.ts";
import { AnalysisRegistry } from "../travel.ts";

// Keep the administrator's active profile and all supporting data on the server.
// Simultaneous reads of replay, rankings and activity share the same rule.
export function playbackRules(store: Store, deployed: () => Deployed | undefined, remote?:import("../remote.ts").Remote) {
  const registry = new AnalysisRegistry(remote);
  let gateId:string|undefined;
  let generation=0;
  let config = store.cfg, model = deployed(), revision = 0, expires = 0;

  function version() {
    const active = deployed();
    if (config !== store.cfg || model !== active) {
      config = store.cfg;
      model = active;
      gateId=undefined;
      expires=0;
      generation++;
      revision++;
    }
    return revision;
  }

  function threshold(active?: Deployed) {
    return active ? active.run.results[active.mode].threshold : defaultThreshold;
  }

  function update(){
    // A cold or unavailable source must never gate a history read.
    const stamp=generation;
    expires=Date.now()+300000;
    const failure=()=>{if(stamp===generation)expires=Math.min(expires,Date.now()+60000)};
    const profile=model?.run.profile;
    if((profile?.radius || profile?.zones && config.teleportZones.length) && config.targetUrl)void registry.load(config.targetUrl).then(gates=>{
      if(!Object.keys(gates.worlds).length){failure();return}
      if(stamp===generation && gates.id!==gateId){gateId=gates.id;revision++}
    }).catch(failure);
  }
  async function read():Promise<AnalysisRule>{
    version();
    if(Date.now()>=expires){
      update();
      // Allow already cached data to finish in this turn, without waiting for network I/O.
      await new Promise<void>(resolve=>setImmediate(resolve));
      version();
    }
    const cfg=config,active=model,profile=active?.run.profile;
    const rule = registry.rule({
      teleportSpeed: String(profile?.speed ?? defaultAnalysisSpeed),
      threshold: String(threshold(active)),
      displacement: profile?.displacement == null ? undefined : String(profile.displacement),
      back: String(profile?.back ?? 0),
      zones: profile?.zones ? "1" : undefined,
      gateId,
      gateRadius: String(gateId ? profile?.radius : 0)
    }, cfg.targetUrl, cfg.teleportZones)!;
    return { ...rule, model: active };
  }

  return { version, read, jumpThreshold: () => threshold(deployed()) };
}
