import type { Express, Request, RequestHandler, Response } from "express";
import type { Store } from "./store.ts";
import type { Maps } from "./tiles.ts";
import type { monitor } from "./performance.ts";
import { label } from "./validation.ts";
import { heatFeed } from "./heatFeed.ts";
import { viewport, areaStats } from "./view.ts";
import { landmarks, railway, logoData } from "./remote.ts";
import { styleFrom } from "../src/map/railway.ts";

export function route(fn: (req: Request, res: Response) => unknown): RequestHandler {
  return (req, res, next) => {
    Promise.resolve().then(() => fn(req, res)).catch(next);
  };
}

export type MapServices = {
  store: Store;
  file: string;
  maps: Maps;
  stats: ReturnType<typeof monitor>;
};

// Only map reads belong here. The two apps never mount one another's routers.
export function registerMapRoutes(app: Express, { store, file, maps, stats }: MapServices, audience: "admin" | "visitor") {
  const visitor = audience === "visitor";
  const refresh = (req: Request) => !visitor && req.query.refresh === "1";
  app.get("/api/heatmap/live",route(async (req,res)=>{
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const packet=await stats.readAsync("动态热力图",()=>heatFeed(file,store,req.query,controller.signal));
    if(!res.destroyed)res.type("application/octet-stream").end(packet);
  }));
  app.get("/api/heatmap/view", (req, res) => {
    res.json(stats.read("热力视野",()=>viewport(store, req.query)));
  });
  app.get("/api/heatmap/area", route(async (req,res)=>{
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    const result=await stats.readAsync("区域统计",()=>areaStats(store,req.query,controller.signal));
    if (!res.destroyed) res.json(result);
  }));
  app.get("/api/basemap", route(async (req, res) => {
    const data = await maps.describe(store.cfg, label(req.query.world), refresh(req));
    res.json(visitor ? { sources: data.sources, message: data.sources.length ? "" : "底图暂不可用" } : data);
  }));
  app.get("/api/tiles/:key/:depth/:x/:z", route(async (req, res) => {
    const {
      key,
      depth,
      x,
      z
    } = req.params;
    const cancel = new AbortController();
    res.once("close", () => cancel.abort());
    try {
      const image = await maps.image(store.cfg, key, Number(depth), Number(x), Number(z), cancel.signal);
      res.set("Content-Type", image.mime).set("X-Content-Type-Options", "nosniff").set("Cache-Control", "private, max-age=120").send(image.bytes);
    } catch (e) {
      if ((e as {status?:number}).status !== 404) throw e;
      res.set("Cache-Control","private, max-age=45").status(204).end();
    }
  }));
  app.get("/api/markers", route(async (req, res) => res.json(await landmarks(label(req.query.world), store.cfg.targetUrl, refresh(req)))));
  app.get("/api/railway/systems/logo", route(async (req,res) => {
    const id = label(req.query.id);
    const systems = await railway("systems",store.cfg.railwayUrl);
    const logo = Array.isArray(systems) && logoData(systems.find(s=>s?.id===id)?.logoUrl);
    if (!logo) return res.sendStatus(404);
    res.set("Cache-Control","private, max-age=300").set("X-Content-Type-Options","nosniff")
      .type(logo.mime).send(Buffer.from(logo.body,"base64"));
  }));
  app.get("/api/railway/:kind", route(async (req,res) => {
    const kind=label(req.params.kind);
    const data=await railway(kind,store.cfg.railwayUrl,refresh(req));
    const payload = visitor && kind === "config" ? { mapStyle: styleFrom(data) } :
      kind === "systems" && (visitor || req.query.summary === "1") && Array.isArray(data) ? data.map(s=>({id:s?.id,name:s?.name,hasLogo:!!logoData(s?.logoUrl)})):data;
    res.set("Cache-Control","private, no-cache").json(payload);
  }));
}
