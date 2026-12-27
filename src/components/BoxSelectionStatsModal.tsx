import { useEffect, useState } from "react";
import { Help } from "./Help";
import { Modal, type ViewState } from "./common";
import {duration} from "../utils/playerUtils";
import { api, errorText, fmt } from "../utils/api";
import { boundQuery } from "../utils/frames";
import type { Bounds } from "../map/coordinates";

export function BoxSelectionStatsModal({
  app,
  filter,
  bounds,
  close,
  replay,
  save
}: {
  app: ViewState;
  filter: string;
  bounds: Bounds;
  close: () => void;
  replay: (n: string) => void;
  save: () => void;
}) {
  const [search, find] = useState(""),
    [by, sort] = useState("count"),
    [rev, flip] = useState(false);
  type Row = {
    name: string;
    n: number;
    total: number;
    ratio: number;
  };
  const [rows, setRows] = useState<Row[]>([]);
  const [work,setWork]=useState<number>();
  const [message, setMessage] = useState("正在统计…");
  useEffect(() => {
    const controller = new AbortController();
    setMessage("正在统计…");
    setWork(undefined);
    api<{players:Row[];workMs:number}>("heatmap/area?" + filter + "&" + boundQuery(bounds), {
      signal: controller.signal
    }).then(data => {
      if (controller.signal.aborted) return;
      setWork(data.workMs);
      setRows(data.players.map(row => ({
        ...row,
        ratio: row.n / row.total
      })));
      setMessage("");
    }).catch(e => {
      if (!controller.signal.aborted) setMessage(errorText(e));
    });
    return () => controller.abort();
  }, [filter, bounds]);
  const count = rows.reduce((n, r) => n + r.n, 0);
  const meta = new Map(app.players.map(p => [p.name, p]));
  const area = (bounds.maxX - bounds.minX) * (bounds.maxZ - bounds.minZ);
  const shown = rows.filter(p => p.name.toLowerCase().includes(search.toLowerCase())).sort((a, b) => (rev ? -1 : 1) * (by === "count" ? b.n - a.n : by === "name" ? a.name.localeCompare(b.name) : b.ratio - a.ratio));
  return <Modal title="区域统计" close={close} wide>
    <p className="mono">X {bounds.minX} ~ {bounds.maxX}　Z {bounds.minZ} ~ {bounds.maxZ}</p>
    <div className="areaWork">
      <div>区域累计在线时长<Help label="区域累计在线时长">{ "按所选时段累加区内在线时长，包含挂机" + (__VISITOR__ ? "" : "，排除黑名单") + "。移动按直线匀速估算，传送和记录中断期间不计。下方点数仅统计非挂机记录。" }</Help></div>
      <strong>{work===undefined?"—":work>0 && work<500?"不足 1 秒":duration(work)}</strong>
    </div>
    <div className="metrics"><div>热力点<b>{fmt(count)}</b></div><div>玩家<b>{rows.length}</b></div><div>面积（平方米）<b>{fmt(area)}</b></div><div>平均每区块点数<b>{(count * 256 / area).toFixed(3)}</b></div></div>
    <div className="row"><input placeholder="搜索玩家" value={search} onChange={e => find(e.target.value)} />
      <select value={by} onChange={e => sort(e.target.value)}><option value="count">按热力点数</option><option value="ratio" title="按个人点数占比">按个人占比</option><option value="name">按名称</option></select>
      <button onClick={() => flip(!rev)}>倒序</button><button onClick={save}>导出选区图片</button></div>
    <div className="scroll"><table><thead><tr><th>玩家</th><th>选区点数</th><th title="该玩家在选区内的热力点数占所有玩家选区热力点数的比例">占选区总点数</th><th title="该玩家在选区内的热力点数占其全图热力点数的比例">占个人总点数</th><th>全图点数</th><th /></tr></thead>
    <tbody>{shown.map(p => <tr key={p.name}><td>{p.name} {meta.get(p.name)?.isOnline ? "●" : ""}</td><td>{p.n}</td><td>{(100 * p.n / count).toFixed(1)}%</td><td>{(100 * p.ratio).toFixed(1)}%</td><td>{p.total}</td><td><button onClick={() => replay(p.name)}>回放</button></td></tr>)}</tbody></table></div>
    {!message && !shown.length && <p>没有匹配的热力点</p>}
  </Modal>;
}
