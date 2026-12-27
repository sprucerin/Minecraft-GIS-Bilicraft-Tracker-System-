import { useEffect, useRef, useState } from "react";
import { rankKeys, ranking, metric, titles, type Rank } from "../shared";
import type { PlayerStats } from "../types";
import { date, download, encode, errorText, fmt, viewerZone } from "../utils/api";
import { getMinecraftAvatarUrl, rankTitles } from "../utils/playerUtils";
import { Modal, Toggle } from "./common";

export function rankValue(p: PlayerStats, k: Rank) {
  const v = metric(p, k);
  return k === "distance" ? fmt(v / 1000) + " km" : k.endsWith("Ratio") ? fmt(v) + "%" : v < 60 ? Math.floor(v) + " 秒" : v < 3600 ? fmt(v / 60) + " 分钟" : fmt(v / 3600) + " 小时";
}

function avatar(name: string) {
  return new Promise<HTMLImageElement | null>(resolve => {
    const img = new Image(),
      timer = setTimeout(() => resolve(null), 3500);
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = getMinecraftAvatarUrl(name);
  });
}

export function LeaderboardImageModal({
  players,
  period,
  close
}: {
  players: PlayerStats[];
  period?: { from: number; to: number };
  close: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    [key, choose] = useState<Rank>("online"),
    [filter, set] = useState(true);
  const [busy, work] = useState(false),
    [note, message] = useState("");
  useEffect(() => {
    let stopped = false;
    work(true);
    message("");
    const list = ranking(players, key, filter).slice(0, 10),
      target = canvas.current!;
    const w = 850,
      h = 180 + Math.max(1, list.length) * 75;
    target.width = w * 2;
    target.height = h * 2;
    const g = target.getContext("2d")!;
    g.scale(2, 2);
    g.fillStyle = "#101b28";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#ffba59";
    g.font = "bold 14px system-ui";
    g.fillText("Minecraft GIS", 38, 42);
    g.font = "bold 28px system-ui";
    g.fillStyle = "#f3f6fa";
    g.fillText(rankTitles[key] + "   TOP 10", 38, 91);
    g.fillStyle = "#adc0d3";
    g.font = "14px system-ui";
    g.textAlign = "right";
    const start = period?.from ?? players.reduce((v, p) => Math.min(v, p.firstSeen), Infinity),
      end = period?.to ?? players.reduce((v, p) => Math.max(v, p.lastSeen), 0);
    if (players.length) g.fillText(date(start) + " — " + date(end) + " · " + viewerZone(), w - 40, 53, 530);
    g.fillText(key.endsWith("Ratio") && filter ? "仅统计在线满一小时的玩家" : players.length + " 名玩家", w - 40, 88);
    g.textAlign = "left";
    Promise.all(list.map(p => avatar(p.name))).then(images => {
      if (stopped) return;
      list.forEach((p, i) => {
        const y = 125 + i * 75;
        g.fillStyle = "#192b3e";
        g.beginPath();
        g.roundRect(32, y, w - 64, 65, 10);
        g.fill();
        g.fillStyle = i < 3 ? "#ffbb65" : "#a8b8cb";
        g.font = "bold 20px Consolas";
        g.fillText(String(i + 1).padStart(2, "0"), 52, y + 40);
        const pic = images[i];
        if (pic) g.drawImage(pic, 98, y + 12, 40, 40);
        g.fillStyle = "#f0f3f8";
        g.font = "bold 17px system-ui";
        g.fillText(p.name, 154, y + 28, 325);
        g.fillStyle = "#a9bace";
        g.font = "13px Consolas";
        g.fillText(p.uuid || "", 154, y + 49, 325);
        g.fillStyle = "#ffbb65";
        g.textAlign = "right";
        g.font = "bold 18px system-ui";
        g.fillText(rankValue(p, key), w - 55, y + 30);
        g.fillRect(w - 55 - 225 * metric(p, key) / (metric(list[0], key) || 1), y + 46, 225 * metric(p, key) / (metric(list[0], key) || 1), 4);
        g.textAlign = "left";
      });
      if (!list.length) g.fillText("暂无符合条件的记录", 40, 165);
      work(false);
    });
    return () => {
      stopped = true;
    };
  }, [players, period, key, filter]);
  async function save(copy: boolean) {
    try {
      const blob = await encode(canvas.current!);
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({
          "image/png": blob
        })]);
        message("已复制到剪贴板");
      } else download(blob, "Minecraft-GIS-" + titles[key] + ".png");
    } catch (e) {
      message(errorText(e));
    }
  }
  return <Modal title="生成排行榜图片" close={close} wide>
    <div className="row"><select aria-label="排行榜" value={key} onChange={e => choose(e.target.value as Rank)}>{rankKeys.map(k => <option key={k} value={k}>{rankTitles[k]}</option>)}</select>
      <button disabled={busy} onClick={() => save(true)}>复制图片</button><button className="primary" disabled={busy} onClick={() => save(false)}>保存 PNG</button></div>
    {key.endsWith("Ratio") && <Toggle label="仅统计在线满一小时的玩家" on={filter} change={set} />}
    {note && <p>{note}</p>}<canvas className="poster" ref={canvas} />
  </Modal>;
}
