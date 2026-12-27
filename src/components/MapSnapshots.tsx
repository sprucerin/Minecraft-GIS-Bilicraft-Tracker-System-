import {Flame,LoaderCircle,RefreshCw,Snowflake,AlertTriangle} from "lucide-react";
import {clock,date} from "../utils/api";
import type {Bounds,Camera} from "../map/coordinates";
import type {Capture} from "../utils/frames";

export type Control={
  run:()=>void;toggle:()=>void;motion:(c:Camera)=>void;settle:()=>void;
  busy:boolean;disabled:boolean;frozen:boolean;pending:boolean;preview?:boolean;
  error:string;data?:Pick<Capture,"at"|"bounds">;
};

function matches(b:Bounds,c:Camera){
  const d=c.bounds,e=c.resolution;
  return Math.abs(b.minX-d.minX)<e && Math.abs(b.minZ-d.minZ)<e &&
    Math.abs(b.maxX-d.maxX)<e && Math.abs(b.maxZ-d.maxZ)<e;
}

export function RefreshButton({control,c}:{control:Control;c:Camera}){
  const {busy,run,data,disabled,pending,frozen,error,preview,toggle}=control;
  const Icon=error?AlertTriangle:frozen?Snowflake:Flame;
  const action=frozen?"恢复自动更新":"暂停自动更新";
  const changed=frozen && data && !matches(data.bounds,c);
  const note=error?(data?"保留上次结果":"点击右侧重试"):busy?"读取数据…":!data?"等待数据":
    pending?"筛选已更改":changed?"视野已变化":preview && !frozen?"动态预览":clock(data.at);
  const hint=error || (data?"数据时间 "+date(data.at)+" · ":"")+"点击"+action;
  return <div className="heatActions">
    <button className="frameButton is-heat" aria-label={action} aria-pressed={frozen}
      title={hint} disabled={!frozen && !data} onClick={toggle}>
      <Icon/><span>{frozen?"更新已暂停":"自动更新"}<small className={error||pending||changed?"changed":""}>{note}</small></span>
    </button>
    <button className="heatForce" aria-label="立即刷新热力图" title="立即刷新热力图，重新读取当前世界和时段的数据"
      aria-busy={busy} onClick={run} disabled={disabled || busy}>
      {busy?<LoaderCircle className="spin"/>:<RefreshCw/>}
    </button>
  </div>;
}
