import { defaultAnalysisSpeed, defaultThreshold, sensitivityLevel, type AnalysisRule } from "../../src/travel.ts";
import type { Deployed } from "../learning/predict.ts";
import type { Store } from "../store.ts";
import { AnalysisRegistry } from "../travel.ts";

// Keep the administrator's active profile and all supporting data on the server.
// Simultaneous reads of replay, rankings and activity share the same rule.
export function playbackRules(store: Store, deployed: () => Deployed | undefined) {
  const registry = new AnalysisRegistry();
  let cached: Promise<AnalysisRule> | undefined;
  let config = store.cfg, model = deployed(), revision = 0, expires = 0;

  function version() {
    const active = deployed();
    if (config !== store.cfg || model !== active) {
      config = store.cfg;
      model = active;
      cached = undefined;
      revision++;
    }
    return revision;
  }

  function threshold(active?: Deployed) {
    return active ? active.run.results[active.mode].threshold : defaultThreshold;
  }

  async function load(cfg: Store["cfg"], active?: Deployed): Promise<AnalysisRule> {
    const profile = active?.run.profile;
    const [rail, gates] = await Promise.all([
      cfg.railwayUrl ? registry.loadRail(cfg.railwayUrl).catch(() => undefined) : undefined,
      profile?.radius && cfg.targetUrl ? registry.load(cfg.targetUrl).catch(() => undefined) : undefined
    ]);
    const rule = registry.rule({
      teleportSpeed: String(profile?.speed ?? defaultAnalysisSpeed),
      threshold: String(threshold(active)),
      displacement: profile?.displacement == null ? undefined : String(profile.displacement),
      back: String(profile?.back ?? 0),
      zones: profile?.zones ? "1" : undefined,
      railId: rail?.id,
      gateId: gates?.id,
      gateRadius: String(gates ? profile?.radius : 0)
    }, cfg.targetUrl, cfg.teleportZones, cfg.railwayUrl)!;
    return { ...rule, model: active };
  }

  async function read() {
    const current = version();
    if (!cached || Date.now() >= expires) {
      expires = Date.now() + 300_000;
      cached = load(config, model);
    }
    const rule = await cached;
    if (version() !== current) throw Error("数据已更新，请重试");
    return rule;
  }
  return { version, read, defaultSensitivity: () => sensitivityLevel(threshold(deployed())) };
}
