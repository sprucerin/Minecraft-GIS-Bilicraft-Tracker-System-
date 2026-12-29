import {useEffect,useMemo,useRef,useState} from "react";
import {usePageVisible} from "../usePageVisible";
import type {ViewState} from "./common";
import type {PlayerStats} from "../types";
import {api,errorText,query,rangeTime,type Range} from "../utils/api";

export type Result = { from: number; to: number; players: PlayerStats[] };

export function useStatistics(app: ViewState, active: boolean, range: Range, roster=false) {
  const windowQuery = query(range, "all");
  const filter = windowQuery && windowQuery + "&" + app.travel.query;
  const zoneKey = "viewRevision" in app ? app.viewRevision : app.status.settingsRevision;
  // Background refreshes may rotate the railway and gate catalogue IDs. Only
  // explicit filter changes or replacing the database should reset the view.
  const scope = JSON.stringify([app.status.snapshotId, app.status.generation, windowQuery,roster,
    "settings" in app ? app.travel.values : null]);
  const [result, set] = useState<Result & { scope: string }>();
  const [error, fail] = useState("");
  const all = range.kind === "all";
  const visible=usePageVisible();
  const latest=useRef(app.status.playersRevision);
  useEffect(()=>{latest.current=app.status.playersRevision},[app.status.playersRevision]);
  useEffect(() => {
    if(!visible)return;
    fail("");
    if (!active || !filter) return;
    const controller = new AbortController();
    let completed:number|undefined;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const revision=latest.current;
      try {
        // A rolling interval changes even while collection is paused. Lifetime
        // rankings, however, only change with the roster or a new rule.
        if(all && completed===revision)return;
        const data = await api<Result>("statistics?" + filter + (roster?"&roster=1":""), { signal: controller.signal });
        if (!controller.signal.aborted) {
          completed=revision;
          set({ ...data, scope });
          fail("");
        }
      } catch (e) {
        if (!controller.signal.aborted) fail(errorText(e));
      } finally {
        if (!controller.signal.aborted && (range.kind !== "custom" || rangeTime(range,"end") > Date.now()))
          timer = setTimeout(read, 30000);
      }
    };
    timer = setTimeout(read, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, visible, filter, zoneKey, scope, app.manual, range.kind, range.end]);
  const data = result?.scope === scope ? result : undefined;
  const players = useMemo(() => {
    const live = new Map(app.players.map(p => [p.name,p]));
    return data?.players.map(p => {
      const current = live.get(p.name);
      return { ...p, isOnline:!!current?.isOnline, isAfk:current?.isAfk };
    }) ?? [];
  }, [app.players, data]);
  const period = data && !all ? "timeRange=custom&customStartTime=" + data.from + "&customEndTime=" + data.to + "&" + app.travel.query : filter;
  return {
    period, scope, activityRevision:{players:app.status.playersRevision,rule:zoneKey,manual:app.manual}, warning: data && error, data:all?undefined:data, players,
    status: !filter ? "请确认起止时间" : data ? "" : error || "正在统计…"
  };
}
