import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store.ts";
import { observations } from "../server/poll.ts";
import { restore, Backups } from "../server/backup.ts";
import { heatmap, trajectory, statistics } from "../server/queries.ts";
import { createApp } from "../server/app.ts";
import { frame, metrics, gpx } from "../src/utils/track.ts";
import { HoverIndex } from "../src/utils/frames.ts";
const obs = (timestamp: number, x = 10, world = "A") => ({
  name: "test",
  timestamp,
  endTime: timestamp,
  x,
  y: 0,
  z: 30,
  world
});

function memory(t: import("node:test").TestContext) {
  const s = new Store(":memory:");
  t.after(() => s.db.close());
  return s;
}

function folder(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bilicraft-test-"));
  t.after(() => rmSync(dir, {
    recursive: true,
    force: true
  }));
  return dir;
}
test("period statistics clip sessions and AFK, count arrivals and exclude teleports", t => {
  const s = memory(t);
  for (const time of [0,15000,30000,45000,60000]) s.poll([obs(time)]);
  s.poll([obs(70000,15)]);
  s.poll([obs(80000,3000)]);
  s.poll([]);
  const q = {timeRange:"custom",customStartTime:"50000",customEndTime:"75000"};
  const [player] = statistics(s,q).players;
  assert.equal(player.totalOnlineSeconds,25);
  assert.equal(player.totalAfkSeconds,10);
  assert.equal(player.pointsCount,2);
  assert.equal(player.lastX,15);
  assert.equal(player.totalDistanceTraveled,5);
  const [session] = trajectory(s,"test",{...q,view:"sessions"}).sessions;
  assert.deepEqual([session.startTime,session.endTime,session.durationSeconds,session.distance],[50000,75000,25,5]);
  assert.equal(statistics(s,{...q,customEndTime:"80000"}).players[0].totalDistanceTraveled,5);
  assert.equal(statistics(s,{...q,customStartTime:"82000",customEndTime:"83000"}).players.length,0);
  assert.deepEqual(statistics(s,{}).players,s.all());
  assert.equal(s.find("test")?.totalAfkSeconds,60);
  assert.throws(() => statistics(s,{...q,customEndTime:"40000"}));
});
test("zero altitude, health and explicit empty player list", () => {
  const [p] = observations({
    players: [{
      ...obs(0),
      health: 0
    }]
  }, 0);
  assert.equal(p.y, 0);
  assert.equal(p.health, 0);
  assert.throws(() => observations({}, 0));
  assert.deepEqual(observations({
    players: []
  }, 0), []);
});
test("AFK uses observed time, even at irregular intervals and after config changes", t => {
  const s = memory(t);
  for (const time of [0, 4000, 16000, 25000, 28000, 29000, 30000, 59000]) s.poll([obs(time)]);
  assert.equal(s.find("test")!.isAfk, false);
  const old = heatmap(s, {
    world: "A"
  });
  s.poll([obs(60000)]);
  assert.equal(s.find("test")!.totalAfkSeconds, 60);
  const delta = heatmap(s, {
    world: "A",
    since: String(old.revision),
    generation: String(old.generation)
  });
  assert.equal(delta.delta, true);
  assert.equal(delta.points.length, 0);
  assert.equal(delta.removed.length, 1);
  s.configure({
    ...s.cfg,
    pollIntervalSec: 30
  });
  assert.equal(s.find("test")!.totalAfkSeconds, 60);
  assert.equal(s.find("test")!.isOnline, false);
});
test("teleport and world changes break lines, not sessions. Pauses and outages do not accrue", t => {
  const s = memory(t);
  s.poll([obs(0)]);
  s.poll([obs(5000, 15)]);
  s.poll([obs(10000, 3000)]);
  s.poll([obs(15000, 3, "B")]);
  assert.equal(s.find("test")!.totalDistanceTraveled, 5);
  assert.equal(s.find("test")!.sessionCount, 1);
  const path = trajectory(s, "test", {}).trajectory;
  assert.deepEqual(path.map(p => p.isBreak), [true, false, false, true]);
  assert.equal(frame(path, 8000, 50)?.gap, true);
  assert.equal(metrics(path, 50).dist, 5);
  s.poll([]);
  s.poll([obs(18000)]);
  s.poll([obs(200000)]);
  assert.equal(s.find("test")!.sessionCount, 3);
  assert.equal(s.find("test")!.totalOnlineSeconds, 15);
});
test("custom windows clip compressed points, exclude bogus coordinates, separate worlds", t => {
  const s = memory(t);
  s.poll([obs(100)]);
  s.poll([obs(20100)]);
  s.poll([obs(30100, 20, "B")]);
  s.poll([obs(35100, 10, "bogus")]);
  const q = {
    timeRange: "custom",
    customStartTime: "1000",
    customEndTime: "9000",
    world: "A"
  };
  const [p] = trajectory(s, "test", q).trajectory;
  assert.equal(p.timestamp, 1000);
  assert.equal(p.endTime, 9000);
  assert.equal(heatmap(s, q).count, 1);
  assert.equal(heatmap(s, {
    world: "B"
  }).count, 1);
  assert.equal(heatmap(s, {}).count, 2);
  assert.throws(() => heatmap(s, {
    timeRange: "custom"
  }));
});
test("retention never shrinks totals or firstSeen", t => {
  const s = memory(t);
  s.configure({
    ...s.cfg,
    maxHistoryPointsPerPlayer: 100
  });
  for (let i = 0; i < 150; i++) s.poll([obs(i * 5000, i)]);
  const p = s.find("test")!;
  assert.equal(p.firstSeen, 0);
  assert.equal(p.pointsCount, 100);
  assert.equal(p.totalOnlineSeconds, 745);
  assert.equal(p.totalDistanceTraveled, 149);
  assert.equal(s.pointCount, 100);
});
test("restart seals open sessions, JSON backup restores even after detail eviction", async t => {
  const dir = folder(t),
    file = join(dir, "test.db");
  let s = new Store(file);
  s.configure({
    ...s.cfg,
    maxHistoryPointsPerPlayer: 100
  });
  for (let i = 0; i <= 120; i++) s.poll([obs(10000 * i, i)]);
  const backups = new Backups(s, file, dir);
  const name = await backups.save("manual");
  s.db.close();
  s = new Store(file);
  assert.equal(s.find("test")!.isOnline, false);
  assert.equal(s.find("test")!.totalOnlineSeconds, 1200);
  s.poll([obs(90000000)]);
  assert.equal(s.find("test")!.totalOnlineSeconds, 1200);
  const json = JSON.parse(readFileSync(join(dir, "backups", name), "utf8"));
  restore(s, json);
  assert.equal(s.find("test")!.totalDistanceTraveled, 120);
  assert.equal(s.find("test")!.pointsCount, 100);
  assert.equal(s.find("test")!.isOnline, false);
  assert.equal(s.find("test")!.sessionCount, 1);
  s.db.close();
});
test("corrupt file is not replaced", t => {
  const path = join(folder(t), "bad.db");
  writeFileSync(path, "broken");
  assert.throws(() => new Store(path));
  assert.equal(readFileSync(path, "utf8"), "broken");
});
test("API starts empty, no fixture endpoint, import replaces records, delete and clear", async t => {
  const instance = createApp(folder(t));
  const server = instance.app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(r => server.on("listening", r));
    const a = server.address();
    if (!a || typeof a === "string") throw Error();
    const api = (path: string, data?: unknown) => fetch("http://127.0.0.1:" + a.port + "/api/" + path, data ? {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data)
    } : {});
    assert.equal((await (await api("status")).json()).status.totalDataPoints, 0);
    await api("players");
    const perf=await (await api("performance")).json();
    assert.ok(perf.disk>0 && perf.current>0);
    assert.equal(perf.last.name,"玩家列表");
    assert.equal(perf.attempts,0);
    assert.equal(perf.added,0);
    assert.equal(perf.queries,1);
    assert.equal((await api("seed", {})).status, 404);
    instance.store.poll([obs(0)]);
    assert.equal((await api("database/import", {
      trajectories: {}
    })).status, 400);
    assert.equal(instance.store.pointCount, 1);
    const saved = await (await api("database/export")).json();
    assert.equal(saved.schemaVersion, 2);
    assert.ok((await api("database/import", saved)).ok);
    assert.ok((await api("clear", {})).ok);
    assert.deepEqual(await (await api("players")).json(), []);
  } finally {
    server.close();
    instance.close();
  }
});
test("restoring an older backup preserves local map settings and listed players' history without restarting collection", async t => {
  const dir = folder(t),
    file = join(dir, "test.db");
  const s = new Store(file);
  try {
    s.poll([obs(1000)]);
    s.poll([]);
    const name = await new Backups(s, file, dir).save("manual");
    const saved = JSON.parse(readFileSync(join(dir, "backups", name), "utf8"));
    saved.settings.targetUrl = "https://backup.test/";
    saved.settings.railwayUrl = "https://backup.test/rail/";
    delete saved.settings.mapBlocksPerPixel;
    saved.settings.blacklist = ["TEST"];
    saved.settings.autoTrack = true;
    const local = {
      targetUrl: "https://example.test/one/",
      railwayUrl: "https://example.test/two/",
      mapBlocksPerPixel: 8 as const
    };
    s.configure({
      ...s.cfg,
      ...local
    });
    restore(s, saved);
    assert.equal(s.cfg.targetUrl, local.targetUrl);
    assert.equal(s.cfg.railwayUrl, local.railwayUrl);
    assert.equal(s.cfg.mapBlocksPerPixel, local.mapBlocksPerPixel);
    assert.equal(s.cfg.autoTrack, false);
    assert.equal(s.find("test")!.pointsCount, 1);
    s.poll([obs(40000, 50)]);
    assert.equal(s.find("test")!.lastSeen, 1000);
    assert.equal(s.pointCount, 1);
  } finally {
    s.db.close();
  }
});
test("real-time playback and GPX retain stops, speed changes, gaps, and separate dimensions", t => {
  const s = memory(t);
  for (const sample of [obs(0), obs(30000), obs(60000), obs(70000, 30), obs(71000, 100), obs(73000, 120, "B")]) s.poll([sample]);
  const rows = trajectory(s, "test", {}).trajectory;
  assert.equal(frame(rows, 40000, 50)?.idle, true);
  assert.equal(frame(rows, 65000, 50)?.x, 20);
  assert.equal(frame(rows, 70500, 50)?.gap, true);
  assert.equal(frame(rows, 70500, 100)?.x, 65);
  assert.equal(frame(rows, 72000, 100)?.gap, true);
  assert.equal(metrics(rows, 50).dist, 20);
  assert.equal(metrics(rows, 100).dist, 90);
  const xml = gpx([{rows,name:"a&b"}], 50);
  assert.equal(xml.match(/<trkseg>/g)?.length, 3);
  assert.equal(xml.match(/<trkpt /g)?.length, 5);
  assert.match(xml, /a&amp;b/);
});
test("eviction is reported through the map cursor and blocking clears every dependent row", t => {
  const s = memory(t);
  s.configure({
    ...s.cfg,
    maxHistoryPointsPerPlayer: 100
  });
  for (let i = 0; i < 100; i++) s.poll([obs(i * 5000, i)]);
  const first = heatmap(s, {
    world: "A"
  });
  s.poll([obs(500000, 100)]);
  const q = {
    world: "A",
    since: String(first.revision),
    generation: String(first.generation)
  };
  const result = heatmap(s, q);
  assert.equal(result.count, 1);
  assert.deepEqual(result.removed, [first.points[0].id]);
  s.remove("TEST", "block");
  s.poll([obs(510000, 150)]);
  assert.equal(heatmap(s, q).delta, false);
  assert.equal(s.pointCount, 0);
  assert.equal(s.find("test"), undefined);
  assert.equal(trajectory(s, "test", {}).sessions.length, 0);
  s.remove("test", "unblock");
  s.poll([obs(520000, 200)]);
  assert.equal(s.pointCount, 1);
  assert.equal(s.online().length, 1);
});
test("hover index handles signed cells and expired snapshot points", () => {
  const idx = new HoverIndex(new Float64Array([-129,127,0,1000,127,0]),["test"]);
  assert.deepEqual(idx.hover(-128,127), { nearby: 1, name: "test" });
  const next = new HoverIndex(new Float64Array([1000,127,0]),["test"]);
  assert.equal(next.hover(-128,127).nearby,0);
  assert.equal(next.hover(1000,127).nearby,1);
});
