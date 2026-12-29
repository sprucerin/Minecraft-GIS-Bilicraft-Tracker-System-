// Run after npm run build. A fresh directory, local mock map and ephemeral
// loopback ports exercise the actual deployment bundle without a browser.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../server/store.ts";
import { Library } from "../server/learning/storage.ts";
import pkg from "../package.json" with { type: "json" };

const tmp = mkdtempDisposableSync(join(tmpdir(), "mgis-deploy-"));
const loopback = "127.0.0.1";
const secret = randomBytes(32).toString("hex");
const auth = { Authorization: "Basic " + Buffer.from("admin:" + secret).toString("base64") };
const secretFile = join(tmp.path, "password");
writeFileSync(secretFile, secret + "\n");
const origin = "https://mgis.example.com";
const headers = { host: "mgis.example.com", origin, "x-forwarded-host": "mgis.example.com", "x-forwarded-proto": "https" };
let polls = 0;
const map = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/standalone/dynmap_Paralon.json") {
    res.end(JSON.stringify({ players: [{ name: "Fixture", x: 8000 + (++polls) * 10, y: 65, z: -5000 }] }));
  } else if (req.url === "/api/v1/lines") res.end('[{"id":42}]');
  else if (req.url === "/standalone/dynmap_config.json") {
    res.end(JSON.stringify({ worlds: [{ name: "Paralon", maps: [{ prefix: "flat", scale: 4 }] }] }));
  } else if (req.url.startsWith("/tiles/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    // A 1x1 PNG is the railway provider's "missing tile" sentinel.
    res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=", "base64"));
  } else { res.writeHead(404); res.end(); }
});
async function bind(server) {
  server.listen(0, loopback);
  await once(server, "listening");
  return server.address().port;
}
const source = "http://" + loopback + ":" + await bind(map) + "/";
const sockets = [createServer(), createServer()];
const [visitor, admin] = await Promise.all(sockets.map(bind));
await Promise.all(sockets.map(s => new Promise(resolve => s.close(resolve))));
const data = join(tmp.path, "data");
mkdirSync(data);
const env = { ...process.env, NODE_ENV: "production", MGIS_BIND: loopback, BILICRAFT_DATA: data,
  GIS_WEB_ADMIN_PASSWORD_FILE: secretFile, GIS_WEB_VISITOR_PORT: String(visitor), GIS_WEB_ADMIN_PORT: String(admin),
  MGIS_TRUSTED_PROXY: loopback, MGIS_PUBLIC_ORIGIN: origin };
const address = p => "http://" + loopback + ":" + p;
const api = (path, body) => fetch(address(admin) + "/api/" + path, {
  headers: { ...auth, "Content-Type": "application/json", Origin: address(admin) },
  method: body ? "POST" : "GET", body: body && JSON.stringify(body)
});
function run(command, status = 0, overrides = {}) {
  const result = spawnSync(process.execPath, ["dist/deploy.cjs", command],
    { env: { ...env, ...overrides }, encoding: "utf8", timeout: 12000 });
  assert.equal(result.status, status, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(secret));
  return result.stdout.trim();
}
function viaProxy(port, path, extra = {}) {
  return new Promise((resolve, reject) => {
    get(address(port) + path, { headers: { ...headers, ...extra } }, res => {
      const buf = [];
      res.on("data", chunk => buf.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, data: Buffer.concat(buf), headers: res.headers }));
    }).on("error", reject);
  });
}
async function waitFor(test) {
  for (let i = 0; i < 160; i++) {
    if (await test()) return;
    await delay(100);
  }
  throw Error("Timed out waiting for fixture");
}
let child, exit, messages = "";
const windows = process.platform === "win32";
async function start(extra = {}) {
  // Windows TerminateProcess skips signal handlers. Dispatch the same Node
  // events over test-only IPC. On Linux send real OS signals to the entrypoint.
  const args = windows ? ["-e", 'process.on("message", s=>{process.disconnect();process.emit(s)});require("./dist/deploy.cjs")'] :
    ["dist/deploy.cjs"];
  child = spawn(process.execPath, args, { env: { ...env, ...extra }, windowsHide: true,
    stdio: windows ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"] });
  exit = once(child, "exit");
  messages = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", d => { messages += d; });
  await waitFor(async () => {
    assert.equal(child.exitCode, null, messages);
    return fetch(address(visitor) + "/healthz").then(r => r.ok, () => false);
  });
  run("health");
}
async function stop(signal) {
  if (windows) child.send(signal);
  else child.kill(signal);
  await waitFor(() => child.exitCode !== null || child.signalCode !== null);
  assert.equal((await exit)[0], 0, messages);
  assert.match(messages, /MGIS 已关闭数据库/);
  assert.ok(!messages.includes(secret) && !messages.includes(source));
  child = undefined;
}

try {
  assert.equal(run("--version", 0, { BILICRAFT_DATA: "", GIS_WEB_ADMIN_PASSWORD_FILE: "" }), pkg.version);
  run("serve", 1);
  assert.deepEqual(readdirSync(data), []);
  run("init");
  run("init", 1);
  run("check");
  run("serve", 1, { GIS_WEB_ADMIN_PASSWORD_FILE: "" });
  const bad = join(tmp.path, "bad");
  mkdirSync(bad);
  for (const bytes of ["", "invalid"]) {
    const path = join(bad, "tracker.sqlite");
    writeFileSync(path, bytes);
    run("serve", 1, { BILICRAFT_DATA: bad });
    assert.equal(readFileSync(path, "utf8"), bytes);
  }
  const store = new Store(join(data, "tracker.sqlite"));
  store.configure({ ...store.cfg, autoTrack: true, pollIntervalSec: 1, targetUrl: source, railwayUrl: source });
  store.set("backupStart", Date.now() - 3 * 86400000);
  new Library(store, data).open();
  store.db.close();
  await start();
  await waitFor(() => polls >= 2);
  assert.ok((await (await api("status")).json()).status.totalDataPoints >= 1);
  assert.equal((await fetch(address(admin) + "/")).status, 401);
  assert.equal((await fetch(address(admin) + "/", { headers: auth })).status, 200);
  assert.equal((await fetch(address(visitor) + "/api/settings", { headers: auth })).status, 404);
  assert.equal((await fetch(address(visitor) + "/api/clear", { method: "POST" })).status, 405);
  assert.equal((await viaProxy(admin, "/", auth)).status, 403);
  for (const wrong of [{ origin: "https://other.invalid" }, { host: "other.invalid" }, { "x-forwarded-proto": "http" },
    { "x-forwarded-host": "other.invalid" }]) assert.equal((await viaProxy(visitor, "/", wrong)).status, 403);
  const page = await viaProxy(visitor, "/");
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.data.toString(), /@vite|localhost|127\.0\.0\.1/);
  const asset = page.data.toString().match(/src="(\/assets\/[^"]+\.js)"/)[1];
  assert.equal((await viaProxy(visitor, asset)).status, 200);
  assert.equal((await viaProxy(visitor, "/api/database/export")).status, 404);
  assert.equal((await viaProxy(visitor, "/api/railway/lines")).data.toString(), '[{"id":42}]');
  assert.equal((await viaProxy(visitor, "/api/railway/trains")).status, 404);
  assert.equal((await api("railway/trains")).status, 404);
  const spec = JSON.parse((await viaProxy(visitor, "/api/basemap?world=Paralon")).data).sources[0];
  const tile = await viaProxy(visitor, "/api/tiles/" + spec.key + "/0/0/0");
  assert.equal(tile.headers["content-type"], "image/png");
  const live = await viaProxy(visitor, "/api/heatmap/live?world=Paralon");
  assert.equal(live.headers["content-type"], "application/octet-stream");
  const auto = join(data, "backups", "auto");
  await waitFor(() => existsSync(auto) && readdirSync(auto).some(n => n.endsWith(".json")));
  assert.ok((await api("settings", { autoTrack: false })).ok);
  const saved = await (await api("backups/trigger", {})).json();
  const backup = JSON.parse(readFileSync(join(data, "backups", saved.filename), "utf8"));
  assert.equal(backup.schemaVersion, 2);
  const before = (await (await api("status")).json()).status.totalDataPoints;
  assert.ok(before >= 2 && before === backup.trajectories.Fixture.length);
  assert.equal((await api("database/export")).status, 200);
  await stop("SIGTERM");
  run("check");
  const restore = join(tmp.path, "restore");
  cpSync(data, restore, { recursive: true, force: false, errorOnExist: true });
  run("check", 0, { BILICRAFT_DATA: restore });
  await start({ BILICRAFT_DATA: restore, MGIS_TRUSTED_PROXY: "192.0.2.1" });
  assert.equal((await viaProxy(visitor, "/")).status, 403);
  const status = await (await api("status")).json();
  assert.equal(status.status.totalDataPoints, before);
  assert.equal(status.settings.targetUrl, source);
  assert.equal(status.settings.autoTrack, false);
  assert.ok((await api("database/import", backup)).ok);
  assert.equal((await (await api("status")).json()).status.totalDataPoints, before);
  await stop("SIGINT");
  // Exercise the packaged worker in a separate process, including its
  // sibling entry file. The extended run reproduces the 500k-point audit.
  const large=process.argv.includes("--statistics");
  const count=large?100:5,at=Date.now()-5100*10000;
  const db=new Store(join(restore,"tracker.sqlite"));
  try{
    const players=Array.from({length:count},(_,i)=>({name:"Synth"+i,world:"Paralon",
      x:8000+i*10,y:65.17,z:1000.23,timestamp:at,endTime:at}));
    db.poll(players);
    db.tx(()=>{
      const insert=db.sql("INSERT INTO points(name,world,x,y,z,timestamp,endTime,repeatCount,isBreak,sessionStart,ver) VALUES(?,'Paralon',?,65.17,1000.23,?,?,0,0,?,1)");
      for(let i=1;i<5000;i++)for(const p of players){
        const time=at+10000*i;
        insert.run(p.name,p.x+i,time,time,at);
      }
      for(const player of players){
        const p=db.find(player.name);
        db.sql("UPDATE sessions SET durationSeconds=49990,distance=4999 WHERE playerName=?").run(p.name);
        db.put({...p,pointsCount:5000,lastSeen:at+49990000,onlineMs:49990000,totalOnlineSeconds:49990,
          lastX:p.lastX+4999,totalDistanceTraveled:4999});
      }
      db.stopAll(false);
    });
  }finally{db.db.close()}
  await start({BILICRAFT_DATA:restore});
  async function stats(){
    const t=performance.now();
    const response=await viaProxy(visitor,"/api/statistics?timeRange=7d");
    assert.equal(response.status,200,response.data.toString().slice(0,200));
    const users=JSON.parse(response.data).players.filter(p=>p.name.startsWith("Synth"));
    assert.equal(users.length,count);
    assert.ok(users.every(p=>p.totalDistanceTraveled===4999));
    return Math.round(performance.now()-t);
  }
  const cold=stats();
  await delay(230);
  const started=performance.now();
  assert.equal((await viaProxy(visitor,"/api/public/status")).status,200);
  const concurrent=Math.round(performance.now()-started);
  const first=await cold,second=await stats();
  console.log("Statistics worker (ms)",{points:count*5000,cold:first,warm:second,status:concurrent});
  if(large && first>1000)assert.ok(concurrent<first/2,"status blocked by a cold statistics query");
  await stop("SIGTERM");
  console.log("Deployment bundle OK: isolated init, storage, proxy, maps, auth, no-browser polling, backups, restore, health and shutdown.");
} finally {
  if (child && child.exitCode === null) { child.kill(); await exit; }
  map.closeAllConnections();
  map.close();
  tmp.remove();
}
