import { useState } from "react";

export function PlayerAvatar({
  name,
  size = 30
}: {
  name: string;
  size?: number;
}) {
  const [failed, set] = useState(0);
  const url = ["https://mc-heads.net/avatar/", "https://minotar.net/helm/"][failed];
  const style = {
    width: size,
    height: size
  };
  return url ? <img className="avatar" style={style} loading="lazy" referrerPolicy="no-referrer" alt="" onError={() => set(v => v + 1)} src={url + encodeURIComponent(name) + "/" + size} /> : <span className="avatar" style={style}>{name.slice(0, 1)}</span>;
}
