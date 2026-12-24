/** Site roots are supplied by the user. Validate both settings edits and explicit configuration restores. */

export function site(input: unknown, title: string) {
  if (typeof input !== "string" || input.length > 2048) throw Error(title + "网址格式错误");
  const raw = input.trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error();
    url.hash = "";
    if (!/\.json$/i.test(url.pathname)) {
      url.search = "";
      url.pathname = url.pathname.replace(/\/index\.html?$/i, "/").replace(/\/*$/, "/");
    }
    return url.href;
  } catch {
    throw Error("请输入完整的 " + title + " HTTP 或 HTTPS 网址");
  }
}

export function dynRoot(url: string) {
  if (!url) throw Error("请先在系统设置填写 Dynmap 网址");
  const u = new URL(url);
  if (/\.json$/i.test(u.pathname)) {
    u.search = "";
    u.pathname = u.pathname.replace(/\/(?:standalone\/)?[^/]+\.json$/i, "/");
  }
  return u.href;
}

export function playerURL(url: string) {
  const root = dynRoot(url);
  return /\.json$/i.test(new URL(url).pathname) ? url : root + "standalone/dynmap_Paralon.json";
}

export function railRoot(url: string) {
  if (!url) throw Error("请先在系统设置填写铁路系统网址");
  return url.replace(/\/(?:api\/v1(?:\/(?:config|geojson))?)?\/*$/i, "/") + "api/v1/";
}
