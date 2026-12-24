import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerStats } from "./types";
import type { ViewStatus } from "./visitor";
import { api, errorText } from "./utils/api";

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
  const sync = useCallback(async (force = false) => {
    const n = ++seq.current;
    try {
      const info = await api<T>(endpoint, {
        signal: AbortSignal.timeout(12000)
      });
      const old = current.current;
      await prepare?.(info, old);
      const players = force || old?.status.revision !== info.status.revision || old?.status.generation !== info.status.generation ? await api<PlayerStats[]>("players", {
        signal: AbortSignal.timeout(15000)
      }) : old.players;
      if (n !== seq.current) return;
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
    let stopped = false,
      timer: number;
    async function tick() {
      if (!document.hidden) await sync();
      if (!stopped) timer = window.setTimeout(tick, 5000);
    }
    void tick();
    const wake = () => {
      if (!document.hidden) void sync();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sync]);
  return { data, offline, busy, manual, refresh };
}
