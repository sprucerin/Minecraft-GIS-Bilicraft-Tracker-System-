import { useEffect, useState, type RefObject } from "react";
import {unByKey} from "ol/Observable.js";
import type { Engine } from "../map/engine";
import {liveBasemap} from "../map/live";
import {readSources} from "../utils/capture";

export function useBasemap(engine: RefObject<Engine|null>, world:string, tag:string, active:boolean, configured:boolean) {
  const [label,set] = useState("");
  useEffect(()=>{
    if (!active || !configured) { set(""); return; }
    const map = engine.current!.map;
    const controller = new AbortController();
    const {signal} = controller;
    let base: ReturnType<typeof liveBasemap> | undefined;
    let timer:number, key="", title="", loading=false, failed=false;
    let detach = () => {};
    set("正在连接底图…");
    function schedule(delay:number) {
      clearTimeout(timer);
      if (!signal.aborted) timer=window.setTimeout(update,delay);
    }
    async function update() {
      if (loading || signal.aborted) return;
      if (document.hidden) {schedule(15000); return;}
      loading = true;
      try {
        const sources=await readSources(world,signal,false);
        signal.throwIfAborted();
        const next=sources.map(s=>s.key).join("/");
        if (key !== next || !base) {
          detach();
          base=liveBasemap(sources,()=>schedule(500));
          key=next;
          title=sources.map(s=>s.kind==="railway"?"铁路":"Dynmap").join(" + ")+" · 最高 "+base.minimum+" 米/像素";
          const current=base;
          const events=[
            current.source.on("tileloaderror",()=>{
              if (signal.aborted || failed) return;
              failed=true;
              set("部分底图加载失败 · 将重试");
              schedule(20000);
            })
          ];
          map.addLayer(current.layer);
          detach=()=>{
            unByKey(events);
            map.removeLayer(current.layer);
            current.dispose();
          };
        } else {
          // A new key retains rendered tiles during revalidation.
          base.source.revalidate();
        }
        failed=false;
        set(title);
        schedule(300000);
      } catch {
        if (!signal.aborted) {
          set(base?"底图暂时离线":"底图不可用 · 将重试");
          schedule(30000);
        }
      } finally { loading=false; }
    }
    const resume=()=>{ if (failed || !base) schedule(0); };
    document.addEventListener("visibilitychange",resume);
    window.addEventListener("online",resume);
    void update();
    return ()=>{
      controller.abort();
      document.removeEventListener("visibilitychange",resume);
      window.removeEventListener("online",resume);
      clearTimeout(timer);
      detach();
    };
  },[active,configured,engine,tag,world]);
  return label || "坐标网格";
}
