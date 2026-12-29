import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import express, { type Express } from "express";
import { createApp } from "../server/app.ts";
import { visitorFrontend, webDevConfig } from "../server/web/dev.ts";
import { breakReason, sensitivityThreshold, sensitivityLevel, minThreshold, maxThreshold } from "../src/travel.ts";
import { adminAccess } from "../server/web/admin.ts";
import { localOnly } from "../server/localOnly.ts";
import {decodeFeed} from "../src/heatFeed.ts";
import type {monitor} from "../server/performance.ts";

async function serve(t: TestContext, app: Express) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const root = "http://127.0.0.1:" + address.port;
  return (path: string, init?: RequestInit) => fetch(root + path, init);
}

test("the web admin listener authenticates before serving pages, assets or API calls", async t => {
  const login = adminAccess();
  assert.notEqual(login.password, adminAccess().password);
  assert.throws(() => adminAccess("  "));
  const manage = await serve(t, express().use(localOnly, login.check, (_req, res) => res.sendStatus(200)));
  const credentials = (password: string) => "Basic " + Buffer.from("admin:" + password).toString("base64");
  for (const path of ["/", "/src/App.tsx", "/api/status", "/api/export/json", "/api/learning"]) {
    assert.equal((await manage(path)).status, 401);
    assert.equal((await manage(path, { headers: { authorization: credentials("wrong") } })).status, 401);
    const authorization = credentials(login.password);
    assert.equal((await manage(path, { headers: { authorization } })).status, 200);
    assert.equal((await manage(path, { headers: { authorization, origin: "http://127.0.0.1:5175" } })).status, 403);
  }
  assert.equal((await manage("/api/clear", { method: "POST" })).status, 401);
});

test("the browser login requires the preview password and issues a local admin session", async t => {
  const access = adminAccess();
  const manage = await serve(t, express().use(localOnly, access.check, (_req, res) => res.sendStatus(200)));
  const page = await manage("/", { headers: { accept: "text/html" } });
  assert.equal(page.headers.get("www-authenticate"), null);
  const html = await page.text();
  assert.match(html, /登录管理端/);
  assert.ok(!html.includes(access.password));
  const login = (password: string, headers = {}) => manage("/login", {
    method: "POST", redirect: "manual", headers, body: new URLSearchParams({ username: "admin", password })
  });
  const invalid = await login("wrong");
  assert.equal(invalid.status, 401);
  assert.equal(invalid.headers.get("set-cookie"), null);
  const origin = "http://127.0.0.1:5175";
  assert.equal((await login(access.password, { origin })).status, 403);
  const loggedIn = await login(access.password);
  assert.equal(loggedIn.status, 303);
  assert.equal(loggedIn.headers.get("location"), "/");
  const header = loggedIn.headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.ok(!header.includes(access.password));
  const cookie = header.split(";")[0];
  assert.equal((await manage("/api/status", { headers: { cookie } })).status, 200);
  assert.equal((await manage("/api/status", { headers: { cookie, origin } })).status, 403);
  assert.equal((await manage("/api/status", { headers: { cookie: cookie + "x" } })).status, 401);
});

test("visitor HMR serves the visitor entry without exposing admin files or other routes", async t => {
  const { createServer } = await import("vite");
  const vite = await createServer({
    mode: "visitor", appType: "mpa", server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }, cacheDir: "node_modules/.vite-web-test"
  });
  t.after(() => vite.close());
  const visit = await serve(t, express().use(visitorFrontend(vite.middlewares)));
  assert.match(await (await visit("/")).text(), /\/@vite\/client/);
  assert.match(await (await visit("/src/main.tsx")).text(), /VisitorApp\.tsx/);
  const entry = await visit("/src/VisitorApp.tsx");
  assert.equal(entry.status, 200);
  assert.doesNotMatch(await entry.text(), /\/package\.json/);
  assert.equal((await visit("/package.json?import")).status, 404);
  for (const path of ["/src/components/teleportInfo.css", "/src/components/JumpDetails.tsx"]) {
    assert.equal((await visit(path)).status, 200, path);
  }
  for (const path of ["/src/App.tsx", "/src/components/Sensitivity.tsx", "/src/components/travelFilter.css", "/src/components/SettingsView.tsx", "/src/components/TravelFilter.tsx",
    "/src/components/TeleportInfo.tsx", "/src/learning.ts?raw", "/server.ts", "/data/tracker.sqlite", "/api/database/export", "/api/learning"]) {
    assert.equal((await visit(path)).status, 404, path);
  }
});

test("web preview uses dedicated ports and a temporary directory, even with production overrides", () => {
  assert.deepEqual(webDevConfig({ PORT: "3000", BILICRAFT_DATA: "data" }), {
    adminPort: 5174, visitorPort: 5175, dir: join(tmpdir(), "minecraft-gis-web-dev-5174")
  });
  assert.deepEqual(webDevConfig({ GIS_WEB_ADMIN_PORT: "6200", GIS_WEB_VISITOR_PORT: "6201" }), {
    adminPort: 6200, visitorPort: 6201, dir: join(tmpdir(), "minecraft-gis-web-dev-6200")
  });
  assert.throws(() => webDevConfig({ GIS_WEB_VISITOR_PORT: "5174" }));
  for (const value of ["", "0", "65536", "1.5", "foo"]) {
    assert.throws(() => webDevConfig({ GIS_WEB_ADMIN_PORT: value }));
  }
});

test("visitors see shared positions and history but never settings, models, backups or writes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gis-web-test-"));
  const admin = createApp(dir);
  t.after(() => {
    admin.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { store } = admin;
  const manage = await serve(t, admin.app);
  const visit = await serve(t, admin.visitor());
  const path = "/api/public/summary";
  assert.deepEqual(await (await visit("/healthz")).json(), { ok: true });
  assert.deepEqual(await (await visit(path)).json(), {
    totalTrackedPlayers: 0, currentOnlineCount: 0, totalDataPoints: 0
  });
  store.poll([{ name: "Test", x: 10, y: 64, z: 5, world: "Paralon", timestamp: 1000, endTime: 1000 }]);
  store.tx(() => store.log("system", "not a public event"));
  const revision = store.revision;
  const response = await visit(path + "?role=admin");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    totalTrackedPlayers: 1, currentOnlineCount: 1, totalDataPoints: 1
  });
  assert.equal((await visit(path, { method: "HEAD" })).status, 200);
  assert.equal((await manage("/api/status")).status, 200);
  for (const get of [manage, visit]) {
    const url = get === manage ? "/api/status" : path;
    assert.equal((await get(url, { headers: { Origin: "https://other.invalid" } })).status, 403);
  }
  for (const url of ["/src/App.tsx", "/@vite/client", "/api/status", "/api/settings", "/api/blacklist",
    "/api/learning", "/api/learning/history", "/api/learning/example", "/api/learning/compare",
    "/api/analysis/gates", "/api/analysis/rail", "/api/heatmap/teleports", "/api/teleport-zones",
    "/api/position-alerts", "/api/database/export", "/api/database/import", "/api/backups/trigger",
    "/api/export/json", "/api/export/csv", "/api/export/players", "/api/export/leaderboards/csv",
    "/api/heatmap", "/api/performance", "/api/unknown", "/data/tracker.sqlite", "/backups/example.json"]) {
    assert.equal((await visit(url, { headers: { "X-Role": "admin" } })).status, 404, url);
  }
  for (const url of [path, "/api/settings", "/api/teleport-zones", "/api/database/import", "/api/clear",
    "/api/blacklist/add", "/api/backups/trigger", "/api/learning/train"]) {
    const result = await visit(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    assert.equal(result.status, 405, url);
    assert.equal(result.headers.get("allow"), "GET, HEAD");
  }
  for (const method of ["DELETE", "PATCH", "PUT", "OPTIONS"]) {
    assert.equal((await visit("/api/players/Test", { method })).status, 405);
  }
  const info = await (await visit("/api/public/status")).json();
  assert.deepEqual(Object.keys(info).sort(), ["jumpThreshold", "map", "status", "viewRevision"]);
  assert.equal(info.jumpThreshold, 60);
  assert.deepEqual(Object.keys(info.status).sort(), ["currentOnlineCount", "eventsRevision", "feed", "generation", "heatRevision", "mapId","playersRevision",
    "revision", "snapshotId", "totalDataPoints", "totalTrackedPlayers"]);
  assert.equal((await (await visit("/api/players")).json())[0].lastX, 10);
  assert.equal((await (await visit("/api/events")).json()).events.length, 1);
  assert.equal((await visit("/api/heatmap/live?world=Paralon")).status, 200);
  const bounds = "?world=Paralon&minX=0&maxX=20&minZ=0&maxZ=20";
  assert.deepEqual((await (await visit("/api/heatmap/view"+bounds)).json()).triples, [10, 5, 0]);
  assert.equal((await (await visit("/api/heatmap/area"+bounds)).json()).players[0].name, "Test");
  assert.equal((await (await visit("/api/statistics?timeRange=all")).json()).players[0].pointsCount, 1);
  for (const url of ["/api/players/Test?threshold=25", "/api/statistics?model=test",
    "/api/statistics/activity?teleportSpeed=100","/api/statistics/teleports?threshold=30",
    "/api/statistics/teleports?sensitivity=80","/api/statistics/rail?model=test","/api/players/Test?sensitivity=100"]) assert.equal((await visit(url)).status, 400);
  assert.equal(store.revision, revision);
  assert.equal(store.pointCount, 1);
  assert.equal((await manage("/api/players/Test", { method: "DELETE" })).status, 200);
  assert.deepEqual(await (await visit(path)).json(), {
    totalTrackedPlayers: 0, currentOnlineCount: 0, totalDataPoints: 0
  });
});

test("sensitivity covers every supported threshold and defaults to the server decision", () => {
  for (let n = minThreshold; n <= maxThreshold; n++) assert.equal(sensitivityThreshold(sensitivityLevel(n)), n);
  assert.deepEqual([0, 50, 75, 100].map(sensitivityThreshold), [80, 60, 45, 30]);
});

test("web reads isolate audiences, delta cursors, compressed heat and per-route traffic",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-sync-"));
  const admin=createApp(dir);
  t.after(()=>{admin.close();rmSync(dir,{recursive:true,force:true})});
  const visit=await serve(t,admin.visitor()),manage=await serve(t,admin.app);
  const get=async(path:string,read=visit)=>{
    const r=await read("/api/"+path);
    assert.ok(r.ok,path);
    return r.json();
  };
  const db=admin.store;
  const point=(name:string,i:number)=>({name,x:i*10.125,z:12.25,y:71,world:"Paralon",timestamp:i*1000,endTime:i*1000});
  db.poll([point("First",1),point("Second",1)]);
  const initial=await get("players?sync=1");
  const e=await get("events");
  db.poll([point("First",2)]);
  const delta=await get("events?after="+e.events[0].id);
  assert.equal(delta.keep,e.events.length);
  assert.equal(delta.events.length,1);
  const rank=await get("statistics/replay");
  assert.equal(rank.distances.length,2);
  for(let i=3;i<78;i++)db.poll([point("First",i)]);
  const update=await get("players?sync=1&since="+initial.version+"&generation="+initial.generation);
  assert.equal(update.partial,true);
  assert.equal(update.players.length,2); // Second went offline at tick two.
  const recent=await get("statistics/replay?cursor="+rank.cursor+"&since="+rank.revision);
  assert.ok(recent.partial);
  assert.equal(recent.distances.length,1);
  assert.equal(recent.distances[0][0],"First");
  db.poll([point("First",78)]);
  const single=await get("players?sync=1&since="+update.version+"&generation="+update.generation);
  assert.deepEqual(single.players.map((p:{name:string})=>p.name),["First"]);
  const {status}=await get("status",manage);
  const statusQuery="status?generation="+status.generation+"&settingsRevision="+status.settingsRevision+"&modelRevision="+status.modelRevision;
  assert.equal("settings" in await get(statusQuery,manage),false);
  db.configure({...db.cfg,pollIntervalSec:9});
  assert.equal((await get(statusQuery,manage)).settings.pollIntervalSec,9);
  db.cfg.maxHistoryPointsPerPlayer=1000;
  for(let i=79;i<=220;i++)db.poll([point("First",i)]);
  const old=await get("players?sync=1&since="+initial.version+"&generation="+initial.generation);
  assert.equal(old.partial,false);
  const stat=await get("statistics?timeRange=all");
  assert.deepEqual(await get("statistics?timeRange=all"),stat);
  const corrected=(await get("statistics/replay")).distances;
  assert.deepEqual(corrected,stat.players.map((p:{name:string;totalDistanceTraveled:number})=>[p.name,p.totalDistanceTraveled]));
  const activity="statistics/activity?timeRange=all&player=First&timeZone=UTC";
  assert.ok("totals" in await get(activity+"&teleportSpeed=60",manage));
  assert.ok(!("totals" in await get(activity)));
  const live="/api/heatmap/live?world=Paralon";
  const heat=async(encoding:string)=>{
    const res=await visit(live,{headers:{"Accept-Encoding":encoding}});
    assert.equal(res.headers.get("content-encoding"),encoding==="gzip"?"gzip":null);
    assert.match(res.headers.get("vary")??"",/Accept-Encoding/i);
    const data=await res.arrayBuffer();
    assert.ok(data.byteLength>4096);
    return {rows:decodeFeed(data).rows,size:data.byteLength};
  };
  const full=await heat("identity");
  assert.deepEqual((await heat("gzip")).rows,full.rows);
  const track=await get("players/First?sync=1");
  const same=await get("players/First?sync=1&cursor="+encodeURIComponent(track.cursor));
  assert.ok(same.unchanged);
  assert.equal(same.trajectory.length,0);
  const metrics:ReturnType<ReturnType<typeof monitor>["report"]>["traffic"]=(await get("performance",manage)).traffic;
  const route=(path:string)=>metrics.routes.find(r=>r.key==="visitor GET /api/"+path)!;
  assert.equal(route("statistics").hits,1);
  assert.equal(route("statistics").requests,2);
  assert.equal(route("statistics").lookups,2);
  assert.equal(route("statistics/activity").hits,0);
  assert.equal(route("players/:name").requests,2);
  assert.ok(route("statistics").meanMs>0);
  assert.ok(route("heatmap/live").bytes>full.size && route("heatmap/live").bytes<full.size*2);
  assert.equal(metrics.hourly.reduce((n,h)=>n+h.bytes,0),metrics.routes.reduce((n,r)=>n+r.bytes,0));
  assert.doesNotMatch(JSON.stringify(metrics),/First|Second|teleportSpeed|cursor=/);
  assert.equal((await visit("/api/performance")).status,404);
  db.remove("First","delete");
  assert.equal((await get("statistics?timeRange=all")).players.length,1);
  assert.equal((await get("players?sync=1&since="+old.version+"&generation="+old.generation)).partial,false);
});

test("replay and statistics share server decisions without publishing the supporting evidence", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gis-web-replay-"));
  const admin = createApp(dir);
  t.after(() => { admin.close(); rmSync(dir, { recursive: true, force: true }); });
  const visit = await serve(t, admin.visitor());
  const manage = await serve(t, admin.app);
  for (const [i, x] of [5, 10, 8010, 8015].entries()) {
    const time = 1700000000000 + i * 1000;
    admin.store.poll([{ name: "Explorer", x, y: 65, z: 7, world: "Paralon", timestamp: time, endTime: time }]);
  }
  const query = "/api/players/Explorer?timeRange=all";
  const local = await (await manage(query + "&teleportSpeed=60&threshold=60")).json();
  assert.ok(local.trajectory[2].analysis.score >= 60);
  const replay = await (await visit(query)).json();
  assert.deepEqual(await (await visit(query)).json(), replay);
  assert.equal(replay.trajectory.length, 4);
  assert.equal(replay.trajectory[2].isTeleport, true);
  assert.deepEqual(replay.trajectory[2].jump, { kind: "speed", score: local.trajectory[2].analysis.score });
  assert.equal(replay.trajectory[1].jump, undefined);
  assert.ok(replay.trajectory.every((p: object) => !("analysis" in p)));
  assert.equal(breakReason(replay.trajectory[1], replay.trajectory[2], 8000, { speed: 0, threshold: 0 }), "speed");
  assert.deepEqual(replay.sessions, local.sessions);
  const activity = await (await visit("/api/statistics/activity?player=Explorer&timeZone=UTC")).json();
  assert.deepEqual(activity.sessions, local.sessions);
  assert.ok(!("totals" in activity));
  assert.equal((await (await visit("/api/statistics")).json()).players[0].totalDistanceTraveled, 10);
  const jumps=await (await visit("/api/statistics/teleports")).json();
  assert.equal(jumps.total.count,1);
  assert.equal(jumps.total.meters,8000);
  assert.equal(jumps.recent[0].player,"Explorer");
  assert.doesNotMatch(JSON.stringify(jumps),/score|threshold|analysis|model|evidence/i);
  assert.deepEqual(jumps,await (await manage("/api/statistics/teleports?teleportSpeed=60&threshold=60")).json());
  assert.equal((await (await visit("/api/statistics/rail")).json()).total.count,0);
  assert.equal((await manage("/api/database/export")).status, 200);
  assert.equal((await manage("/api/learning")).status, 200);
});

test("visitor errors omit internal details and health checks do not read the store", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gis-web-error-"));
  const admin = createApp(dir);
  t.after(() => { admin.close(); rmSync(dir, { recursive: true, force: true }); });
  const visit = await serve(t, admin.visitor());
  admin.store.counts = () => { throw Error("private database path"); };
  assert.equal((await visit("/healthz")).status, 200);
  const failure = await visit("/api/public/summary");
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: "暂时无法读取数据，请稍后重试" });
});
