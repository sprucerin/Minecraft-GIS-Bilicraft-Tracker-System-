import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerStats } from "./types";
import type { ViewStatus } from "./visitor";
import { api, errorText } from "./utils/api";
import {maintainReplays} from "./utils/replayCache";
import {usePageVisible} from "./usePageVisible";
import {visitorMetrics} from "./utils/performance";

export function useSnapshot<T extends { status: ViewStatus }>(
  endpoint: string,
  notify: (message: string) => void,
  prepare?: (info: T, previous: T | null) => Promise<void>
) {
  type Snapshot = T & { players: PlayerStats[] };
  const [data, setData] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [manual, bump] = useState(0);
  const [busy, setBusy] = useState(false);
  const current = useRef<Snapshot | null>(null);
  const seq = useRef(0);
  const visible=usePageVisible();
  const sync = useCallback(async (force = false) => {
    const n = ++seq.current;
    try {
      const old = current.current;
      const status=old?.status as ViewStatus & {settingsRevision?:number;modelRevision?:number}|undefined;
      const suffix=!force && status?.settingsRevision ? "?settingsRevision="+status.settingsRevision+
        "&modelRevision="+status.modelRevision+"&generation="+status.generation : "";
      const info = await api<T>(endpoint+suffix, {
        headers:__VISITOR__?visitorMetrics():undefined,
        signal: AbortSignal.timeout(12000)
      });
      if(suffix && old && "settings" in old && !("settings" in info))Object.assign(info,{settings:old.settings});
      if(suffix && old && "analysisModel" in old.status && "modelRevision" in info.status &&
         status?.generation===info.status.generation && info.status.modelRevision===status.modelRevision){
        Object.assign(info.status,{analysisModel:old.status.analysisModel});
      }
      await prepare?.(info, old);
      const reuse=!force && old && old.status.generation===info.status.generation && old.status.snapshotId===info.status.snapshotId;
      let players=old?.players??[];
      if(!reuse || old.status.playersRevision!==info.status.playersRevision){
        const cursor=reuse?"&since="+old.status.playersRevision+"&generation="+old.status.generation:"";
        const change=await api<{players:PlayerStats[];partial:boolean;version:number;generation:number}>("players?sync=1"+cursor,{
          signal:AbortSignal.timeout(15000)
        });
        if(change.generation!==info.status.generation)return;
        if(change.partial && reuse){
          const next=new Map(players.map(p=>[p.name,p]));
          for(const p of change.players)next.set(p.name,p);
          players=[...next.values()].sort((a,b)=>b.lastSeen-a.lastSeen);
        }else players=change.players;
        info.status.playersRevision=change.version;
      }
      if (n !== seq.current) return;
      if(__VISITOR__ && info.status.snapshotId!==old?.status.snapshotId)void maintainReplays(info.status.snapshotId);
      const snapshot = {
        ...info,
        players
      };
      current.current = snapshot;
      setData(snapshot);
      setOffline(false);
      if (force) bump(m => m + 1);
    } catch (e) {
      if (n === seq.current) {
        setOffline(true);
        if (force) notify(errorText(e));
      }
    }
  }, [endpoint, prepare, notify]);
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      await sync(true);
    } finally {
      setBusy(false);
    }
  }, [sync]);
  useEffect(() => {
    if(!visible)return;
    let stopped = false,
      timer: number;
    async function tick() {
      if (!document.hidden) await sync();
      if (!stopped) timer = window.setTimeout(tick, 5000);
    }
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [sync,visible]);
  return { data, offline, busy, manual, refresh };
}
