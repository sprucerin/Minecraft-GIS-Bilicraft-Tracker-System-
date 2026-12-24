import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "./server/app.ts";
import { visitorFrontend, webDevConfig } from "./server/web/dev.ts";
import { adminAccess } from "./server/web/admin.ts";
import { localOnly } from "./server/localOnly.ts";
import express from "express";
import { once } from "node:events";

async function listen(port: number) {
  const site = express();
  site.disable("x-powered-by");
  const server = site.listen(port, "127.0.0.1");
  await once(server, "listening");
  return { site, server };
}

async function main() {
  const development = process.argv.includes("--dev");
  const web = process.argv.includes("--web");
  if (web && !development) throw Error("网站预览仅支持开发模式，请使用 npm run dev:web");
  const preview = web ? webDevConfig(process.env) : undefined;
  const access = preview ? adminAccess(process.env.GIS_WEB_ADMIN_PASSWORD) : undefined;
  const port = preview?.adminPort ?? Number(process.env.PORT || (development ? 5173 : 3000));
  // Reserve both ports before opening the single writable database.
  const { site, server } = await listen(port);
  if (access) site.use(localOnly, access.check);
  const visitor = preview ? await listen(preview.visitorPort) : undefined;
  // Watch restarts reuse the same temporary database, even if a production path is set.
  const dir = development
    ? preview?.dir ?? join(tmpdir(), "bilicraft-tracker-dev-" + port)
    : resolve(process.env.BILICRAFT_DATA || "data");
  if (development) console.log("开发数据目录", dir);
  const service = createApp(dir);
  const { app, close } = service;
  site.use(app);
  let dev: import("vite").ViteDevServer | undefined;
  let visitorDev: import("vite").ViteDevServer | undefined;
  if (development) {
    const { createServer } = await import("vite");
    const previewTitle = (role: string) => ({
      name: "gis-preview-title",
      transformIndexHtml: (html: string) => html.replace("<title>", "<title>" + role + " · ")
    });
    dev = await createServer({
      plugins: preview ? [previewTitle("管理端")] : [],
      server: {
        middlewareMode: true,
        host: "127.0.0.1",
        port,
        hmr: { server }
      },
      appType: "spa"
    });
    app.use(dev.middlewares);
    if (preview && visitor) {
      visitorDev = await createServer({
        mode: "visitor",
        plugins: [previewTitle("访客端")],
        cacheDir: "node_modules/.vite-visitor",
        server: {
          middlewareMode: true,
          host: "127.0.0.1",
          port: preview.visitorPort,
          hmr: { server: visitor.server }
        },
        appType: "mpa"
      });
      visitor.site.use(service.visitor(visitorFrontend(visitorDev.middlewares)));
    }
  } else app.use(express.static(resolve("dist/public")));
  console.log(preview ? "本机管理端" : "Minecraft GIS", "http://127.0.0.1:" + port);
  if (preview && access) {
    console.log("管理账号 admin", process.env.GIS_WEB_ADMIN_PASSWORD ? "使用已配置的密码" : "本次启动密码 " + access.password);
    console.log("访客页面 http://127.0.0.1:" + preview.visitorPort + "/");
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.all([dev?.close(), visitorDev?.close()]);
    const servers = visitor ? [server, visitor.server] : [server];
    await Promise.all(servers.map(s => new Promise<void>(done => s.close(() => done()))));
    close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
main().catch(e => {
  console.error(e.code === "EADDRINUSE" ? "端口已被占用，请先关闭旧版本或已启动的实例。" : "启动失败，未创建替代数据。", e);
  process.exit(1);
});
