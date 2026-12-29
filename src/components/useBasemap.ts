import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import {allowDirect,watchDirect} from "../map/railLink";
import {unByKey} from "ol/Observable.js";
import type { Engine } from "../map/engine";
import {liveBasemap} from "../map/live";
import {readSources} from "../utils/capture";
import {mapLoaded} from "../utils/performance";

export function useBasemap(engine: RefObject<Engine|null>, world:string, tag:string, active:boolean, configured:boolean) {
  const [label,set] = useState("");
  const direct = useSyncExternalStore(watchDirect,allowDirect);
  useEffect(()=>{
    if (!active || !configured) { set(""); return; }
    const map = engine.current!.map;
    const controller = new AbortController();
    const {signal} = controller;
    let base: ReturnType<typeof liveBasemap> | undefined;
    let timer:number, key="", title="", loading=false, failed=false;
    let detach = () => {};
    const start=performance.now();
    let measured=false;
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
        let pending=false;
        const sources=await readSources(world,signal,false,v=>{pending=v});
        signal.throwIfAborted();
        const next=sources.map(s=>s.key).join("/");
        if (key !== next || !base) {
          detach();
          base=liveBasemap(sources,()=>schedule(500));
          key=next;
          title=sources.map(s=>s.kind==="railway"?"铁路":"Dynmap").join(" + ")+" · 最高 "+base.minimum+" 米/像素";
          const current=base;
          let loaded=false;
          const events=[
            current.source.on("tileloadend",()=>{loaded=true}),
            map.on("rendercomplete",()=>{
              if(loaded && !measured && !failed && !document.hidden){
                measured=true;
                mapLoaded(performance.now()-start);
              }
            }),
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
        } else if(!pending) {
          // A new key retains rendered tiles during revalidation.
          base.source.revalidate();
        }
        failed=false;
        set(title);
        schedule(pending?5000:300000);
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
  },[active,configured,direct,engine,tag,world]);
  return label || "坐标网格";
}
