import {useEffect,useMemo,useState} from "react";
import type {ViewState} from "./common";
import type {PlayerStats} from "../types";
import {api,errorText,query,rangeTime,type Range} from "../utils/api";

export type Result = { from: number; to: number; players: PlayerStats[] };

export function useStatistics(app: ViewState, active: boolean, range: Range) {
  const windowQuery = query(range, "all");
  const filter = windowQuery && windowQuery + "&" + app.travel.query;
  const zoneKey = "viewRevision" in app ? app.viewRevision :
    app.travel.values.on.zone ? JSON.stringify(app.settings.teleportZones) : "";
  const key = app.status.generation + ":" + filter + ":" + zoneKey;
  const [result, set] = useState<Result & { key: string }>();
  const [error, fail] = useState("");
  const all = range.kind === "all";
  useEffect(() => {
    fail("");
    if (!active || !filter || app.travel.loading) return;
    const controller = new AbortController();
    const read = async () => {
      try {
        const data = await api<Result>("statistics?" + filter, { signal: controller.signal });
        if (!controller.signal.aborted) {
          set({ ...data, key });
          fail("");
        }
      } catch (e) {
        if (!controller.signal.aborted) fail(errorText(e));
      }
    };
    const timer = setTimeout(read, 150);
    const interval = range.kind !== "custom" || rangeTime(range,"end") > Date.now()
      ? setInterval(read, 30000) : undefined;
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [active, app.travel.loading, filter, key, app.manual, range.kind, range.end]);
  const data = result?.key === key ? result : undefined;
  const players = useMemo(() => {
    const live = new Map(app.players.map(p => [p.name,p]));
    return data?.players.map(p => {
      const current = live.get(p.name);
      return { ...p, isOnline:!!current?.isOnline, isAfk:current?.isAfk };
    }) ?? [];
  }, [app.players, data]);
  const period = data && !all ? "timeRange=custom&customStartTime=" + data.from + "&customEndTime=" + data.to + "&" + app.travel.query : filter;
  return {
    period, data:all?undefined:data, players,
    status: !filter ? "请确认起止时间" : error || (!data ? "正在统计…" : "")
  };
}
