import { randomBytes, timingSafeEqual } from "node:crypto";
import express from "express";

function loginPage(failed = false) {
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>管理端登录 · Minecraft GIS</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#1A1D24;color:#e8eef8;font:15px/1.6 system-ui,sans-serif}
form{width:min(380px,92vw);padding:30px;background:#232733;border:1px solid #2c394e;border-radius:16px}
h1{font-size:23px;margin:6px 0 18px}strong{color:#65dfce}label{display:block;color:#becde0}
input,button{width:100%;margin:6px 0 14px;padding:10px 12px;border:1px solid #405069;border-radius:8px;font:inherit;color:inherit;background:#1A1D24}
button{background:#65dfce;color:#0b1722;border:none;font-weight:bold;cursor:pointer}small{color:#9eafc5}[role=alert]{color:#ffac99}
</style></head><body>
<form action="/login" method="post"><strong>Minecraft GIS</strong><h1>登录管理端</h1>
<label>用户名<input name="username" value="admin" autocomplete="username" required></label>
<label>密码<input type="password" name="password" autocomplete="current-password" autofocus required></label>
${failed ? '<p role="alert">用户名或密码不正确，请重试。</p>' : ''}
<button type="submit">登录</button><small>本机开发预览 · 使用启动时设置的管理密码</small>
</form></body></html>`;
}

function matches(value: string, expected: Buffer) {
  const supplied = Buffer.from(value);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

// Deployment uses HTTP Basic only through the private SSH tunnel. The local
// preview additionally supports a form for embedded development browsers.
export function adminAccess(password = randomBytes(16).toString("base64url"), basicOnly = false) {
  if (!password.trim()) throw Error("网站管理密码不能为空");
  const expected = Buffer.from("Basic " + Buffer.from("admin:" + password).toString("base64"));
  // Embedded browsers may not offer an HTTP Basic prompt. Keep sessions in
  // this process only, independent of the database and the visitor listener.
  const sessions = new Map<string, number>();
  const check = express.Router();
  if (!basicOnly) check.post("/login", express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
    if (req.body?.username !== "admin" || typeof req.body.password !== "string" ||
        !matches(req.body.password, Buffer.from(password))) {
      res.status(401).send(loginPage(true));
      return;
    }
    const now = Date.now();
    for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id);
    const id = randomBytes(32).toString("base64url");
    const maxAge = 8 * 60 * 60 * 1000;
    sessions.set(id, now + maxAge);
    res.cookie("gis_preview_" + req.socket.localPort, id, { httpOnly: true, sameSite: "strict", maxAge });
    res.redirect(303, "/");
  });
  check.use((req, res, next) => {
    const prefix = "gis_preview_" + req.socket.localPort + "=";
    const id = req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(prefix))?.slice(prefix.length);
    if ((id && (sessions.get(id) ?? 0) > Date.now()) || matches(req.headers.authorization ?? "", expected)) {
      next();
      return;
    }
    if (!basicOnly && req.method === "GET" && req.path === "/" && req.headers.accept?.includes("text/html")) {
      res.send(loginPage());
      return;
    }
    res.set("WWW-Authenticate", 'Basic realm="Minecraft GIS", charset="UTF-8"');
    res.status(401).json({ error: "请登录管理端" });
  });
  return { check, password };
}
