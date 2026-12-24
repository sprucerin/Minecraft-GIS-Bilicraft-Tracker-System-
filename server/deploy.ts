// Linux deployment entry. No Vite, development fallback or default data directory.
import express from "express";
import { once } from "node:events";
import { accessSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { version } from "../package.json";
import { createApp } from "./app.ts";
import { adminAccess } from "./web/admin.ts";
import { direct, visitorAccess } from "./deployment/access.ts";
import { checkData, dataDirectory, initialize } from "./deployment/data.ts";

function port(value: string) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) throw Error("无效端口");
  return Number(value);
}

function listener() {
  const site = express();
  site.disable("x-powered-by");
  site.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
    next();
  });
  const server = createServer(site);
  return { site, server };
}

async function listen(server: Server, port: number, host: string) {
  server.listen(port, host);
  await once(server, "listening");
}

async function drain(server: Server) {
  await new Promise<void>(done => server.close(() => done()));
}

let stage = "检查部署参数";
async function main() {
  const env = process.env;
  const command = process.argv[2] ?? "serve";
  if (command === "--version") {
    console.log(version);
    return;
  }
  const visitorPort = port(env.GIS_WEB_VISITOR_PORT ?? "3000");
  const adminPort = port(env.GIS_WEB_ADMIN_PORT ?? "3001");
  if (visitorPort === adminPort) throw Error("重复端口");
  if (command === "health") {
    const signal = AbortSignal.timeout(6000);
    const probe = (p: number, path: string) => fetch("http://127.0.0.1:" + p + path, { signal, redirect: "error" });
    if ((await probe(visitorPort, "/healthz")).status !== 200 || (await probe(adminPort, "/api/status")).status !== 401) {
      throw Error("服务不可用");
    }
    return;
  }
  if (!["init", "check", "serve"].includes(command)) throw Error("无效命令");
  stage = "检查 BILICRAFT_DATA 目录及读写权限";
  const dir = dataDirectory(env.BILICRAFT_DATA);
  if (command === "init") {
    stage = "初始化空目录（非空目录禁止初始化）";
    initialize(dir);
  }
  stage = "校验 tracker.sqlite、可选学习库和备份目录，请检查路径、完整性和权限";
  checkData(dir);
  if (command !== "serve") {
    console.log("MGIS 数据库校验正常，未启动采集");
    return;
  }
  stage = "检查管理员密码文件（至少 24 个可打印 ASCII 字符）";
  const password = readFileSync(env.GIS_WEB_ADMIN_PASSWORD_FILE ?? "", "utf8").replace(/\r?\n$/, "");
  if (!/^[!-~]{24,256}$/.test(password)) throw Error("管理密码不合格");
  const auth = adminAccess(password, true);
  stage = "检查 HTTPS 来源、代理地址和监听配置";
  const policy = visitorAccess(env.MGIS_PUBLIC_ORIGIN, env.MGIS_TRUSTED_PROXY);
  const host = env.MGIS_BIND ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "0.0.0.0") throw Error("监听地址不正确");
  stage = "检查两套前端构建";
  for (const kind of ["public", "visitor"]) accessSync(join("dist", kind, "index.html"));
  const visitor = listener(), admin = listener();
  stage = "绑定双端口，请检查端口冲突";
  // A bind failure cannot start a second poller. The image entrypoint also
  // holds an exclusive kernel lock on the bind-mounted directory.
  await Promise.all([listen(visitor.server, visitorPort, host), listen(admin.server, adminPort, host)]);
  stage = "打开数据库及启动单实例服务";
  const service = createApp(dir);
  let stopping = false;
  const dbPath = join(dir, "tracker.sqlite");
  const original = statSync(dbPath);
  visitor.site.get("/healthz", direct, (_req, res) => {
    try {
      const now = statSync(dbPath);
      if (!stopping && now.dev === original.dev && now.ino === original.ino && now.size &&
          service.store.sql("SELECT 1 FROM metadata WHERE key='snapshotId'").get()) {
        res.json({ ok: true });
        return;
      }
    } catch { /* Fail closed without revealing filesystem paths. */ }
    res.status(503).json({ ok: false });
  });
  visitor.site.use(service.visitor(undefined, policy));
  admin.site.use(direct, auth.check, service.app, express.static("dist/public"));
  console.log("MGIS v%s 已就绪，访客端口 %d，管理端口 %d，后台采集%s", version, visitorPort, adminPort,
    service.store.cfg.autoTrack ? "已开启" : "已暂停");

  async function stop() {
    if (stopping) return;
    stopping = true;
    console.log("MGIS 正在停止采集，等待请求和备份结束");
    service.beginShutdown();
    await Promise.all([drain(visitor.server), drain(admin.server)]);
    while (service.backups.running) await delay(50);
    service.close();
    console.log("MGIS 已关闭数据库");
  }
  const shutdown = () => void stop().catch(() => {
    console.error("MGIS 停止异常，请检查数据目录");
    process.exitCode = 1;
  });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch(() => {
  // Parsing errors may include a URL, a password or data from a damaged file.
  console.error("MGIS 启动或检查失败，阶段为" + stage + "。不会使用替代数据库。");
  process.exit(1);
});
