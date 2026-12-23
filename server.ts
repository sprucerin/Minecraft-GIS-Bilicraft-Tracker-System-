import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "./server/app.ts";
import express from "express";

async function main() {
  const development = process.argv.includes("--dev");
  const port = Number(process.env.PORT || (development ? 5173 : 3000));
  // Reserve the port first. A second launch cannot touch the running process's database.
  const site = express();
  site.disable("x-powered-by");
  const server = site.listen(port, "127.0.0.1");
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.once("listening", () => {
      server.off("error", fail);
      ready();
    });
  });
  // Watch restarts reuse the same temporary database, even if a production path is set.
  const dir = development
    ? join(tmpdir(), "bilicraft-tracker-dev-" + port)
    : resolve(process.env.BILICRAFT_DATA || "data");
  if (development) console.log("开发数据目录", dir);
  const { app, close } = createApp(dir);
  site.use(app);
  let dev: import("vite").ViteDevServer | undefined;
  if (development) {
    const { createServer } = await import("vite");
    dev = await createServer({
      server: {
        middlewareMode: true,
        host: "127.0.0.1",
        port,
        hmr: { server }
      },
      appType: "spa"
    });
    app.use(dev.middlewares);
  } else app.use(express.static(resolve("dist/public")));
  console.log("Minecraft GIS   http://127.0.0.1:" + port);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (dev) await dev.close();
    server.close(() => {
      close();
      process.exit(0);
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
main().catch(e => {
  console.error(e.code === "EADDRINUSE" ? "端口已被占用，请先关闭旧版本或已启动的实例。" : "启动失败，未创建替代数据。", e);
  process.exit(1);
});
