import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { LayerList, Modal, Slide, Toggle, type ViewState } from "./common";
import type { Layers } from "../map/vectors";
import { worldBounds, type Camera, type Bounds } from "../map/coordinates";
import { renderExport } from "../map/export";
import { defaultExportLimit } from "../mapSource";
import { exportQuality } from "../map/tileGrid";
import type { HeatStyle } from "../utils/renderHeat";
import { encode, download, errorText, fmt } from "../utils/api";
type Props = {
  world: string;
  app: ViewState;
  filter: string;
  box: Bounds | null;
  c: Camera;
  layers: Layers;
  style: HeatStyle;
  close: () => void;
};

export function HeatmapExportModal({
  app,
  world,
  filter,
  box,
  c,
  layers,
  style,
  close
}: Props) {
  const [mode, setMode] = useState(box ? "box" : "view"),
    [area, edit] = useState<Bounds>(box ?? c.bounds);
  const [l, change] = useState({
      ...layers,
      grid: false
    }),
    [base, setBase] = useState(!!(app.map.markers || app.map.railway)),
    [showHeat, toggle] = useState(true);
  const quality = exportQuality("settings" in app ? app.settings.mapBlocksPerPixel : defaultExportLimit, mode === "box" && !!box, base, showHeat);
  const native = quality === "native";
  const minimum = native ? .25 : 1;
  const [sizes, setSizes] = useState({ native: .25, preview: 1 }),
    [format, formatAs] = useState("png");
  const sizeKey = native ? "native" : "preview";
  const bpp = sizes[sizeKey];
  const [progress, report] = useState(""),
    [error, fail] = useState(""),
    controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const b: Bounds = mode === "view" ? c.bounds : mode === "full" ? worldBounds(world) : mode === "box" && box ? box : {
    minX: Math.min(area.minX,area.maxX), maxX: Math.max(area.minX,area.maxX),
    minZ: Math.min(area.minZ,area.maxZ), maxZ: Math.max(area.minZ,area.maxZ)
  };
  const w = b.maxX - b.minX,
    h = b.maxZ - b.minZ;
  // A single final bitmap plus small working tiles, independent of full-world dimensions.
  const actual = Math.max(minimum, bpp, w / 12000, h / 12000, Math.sqrt(w * h / 96000000));
  const width = Math.max(1, Math.round(w / actual)),
    height = Math.max(1, Math.round(h / actual));
  const ratio = Math.max(w / width, h / height);
  const ready = w >= 1 && h >= 1 && bpp >= minimum && Number.isFinite(width * height) && Math.max(...Object.values(b).map(Math.abs)) <= 3e7;
  async function run() {
    if (!ready || progress) return;
    const token = controller.current = new AbortController(),
      signal = token.signal;
    const out = document.createElement("canvas");
    let missing = 0;
    try {
      fail("");
      report("准备画布…");
      out.width = width;
      out.height = height;
      const ctx = out.getContext("2d");
      if (!ctx) throw Error("无法分配画布，请降低分辨率");
      missing = await renderExport(ctx, {
        world, filter, bounds: b, style, layers: l, base, showHeat, quality, players: app.players
      }, signal, report);
      signal.throwIfAborted();
      report("编码图片…");
      const blob = await encode(out, "image/" + format);
      signal.throwIfAborted();
      download(blob, `Minecraft-GIS_${world}_${ratio.toFixed(2)}bpp_${width}x${height}.${format}`);
      app.notify(missing ? `已导出，${missing} 块底图未能加载` : "图片已生成，已请求浏览器下载");
      close();
    } catch (e) {
      if (!signal.aborted) fail(errorText(e));
      token.abort();
    } finally {
      out.width = out.height = 1;
      report("");
    }
  }
  return <Modal title="导出图片" close={close}>
    <fieldset disabled={!!progress}>
    <label>导出范围<select value={mode} onChange={e => setMode(e.target.value)}>
      <option value="view">当前视野</option><option value="full">全图范围</option>
      <option value="box" disabled={!box}>地图框选区域</option><option value="custom">手动坐标</option>
    </select></label>
    {mode === "custom" && <div className="fields">{(["minX", "maxX", "minZ", "maxZ"] as const).map(k => <label key={k}>{k}
      <input type="number" value={Math.round(area[k])} onChange={e => edit({
            ...area,
            [k]: +e.target.value
          })} /></label>)}</div>}
    <div className="fields"><label>地图精度（米/像素）<input type="number" min={minimum} step={native ? .25 : .5} value={bpp || ""} onChange={e => setSizes({...sizes, [sizeKey]:+e.target.value})} /></label>
      <label>格式<select value={format} onChange={e => formatAs(e.target.value)}><option value="png">PNG</option><option value="jpeg">JPEG</option></select></label></div>
    <p>{ready ? `${fmt(width)} × ${fmt(height)} px · 实际 ${ratio.toFixed(2)} 米/像素 · 画布约 ${Math.ceil(width * height / 262144)} MiB` : "请检查坐标和分辨率"}</p>
    {actual > bpp && <small>已按画布尺寸与像素上限自动调整比例。</small>}
    <Toggle label="地图底图" on={base} change={setBase} />
    <small>{base && (native ? "仅下载与框选区域相交的原生最高分辨率瓦片。大范围可能耗时较长。" :
      "底图上限为 " + quality + " 米/像素。使用地图框选区域并开启热力图可获取原生底图。")}
      生成图片不会替换热力快照。</small>
    <Toggle label="热力图" on={showHeat} change={toggle} />
    {showHeat && <Slide label="热力图不透明度" value={l.heatAlpha} set={heatAlpha => change({
        ...l,
        heatAlpha
      })} />}
    <LayerList layers={l} set={change} exporting />
    </fieldset>
    {error && <p className="warning">{error}</p>}
    <div className="row end"><button onClick={close}>取消</button>
      <button className="primary" disabled={!ready || !!progress || !filter} onClick={run}><Download />{progress || "生成并下载"}</button></div>
  </Modal>;
}
