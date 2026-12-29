import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { Poller } from "../server/poll.ts";
import { Store } from "../server/store.ts";
import { viewport, areaCounts, areaStats } from "../server/view.ts";
import { density } from "../src/utils/density.ts";
import { HoverIndex } from "../src/utils/frames.ts";
import { trajectory } from "../server/queries.ts";
const sample = (t: number, x: number, z = 12, world = "A") => ({
  world,
  name: "local-test",
  x,
  z,
  y: 0,
  timestamp: t,
  endTime: t
});
test("area work clips through-trips in both space and time, separately from AFK-filtered counts",async t=>{
  const db=new Store(":memory:");
  t.after(()=>db.db.close());
  for(const time of [0,10000,20000,30000,40000,50000,60000]){
    db.poll([sample(time,time/1000-5),{...sample(time,4),name:"idle"},
      {...sample(time,5),name:"blocked"},{...sample(time,6,12,"B"),name:"other"}]);
  }
  db.configure({...db.cfg,blacklist:["Blocked"]});
  const q={world:"A",minX:"0",maxX:"10",minZ:"10",maxZ:"20"};
  const all=await areaStats(db,q);
  assert.equal(all.workMs,70000);
  assert.equal(all.players.length,1);
  const clipped=await areaStats(db,{...q,timeRange:"custom",customStartTime:"6000",customEndTime:"9000"});
  assert.equal(clipped.workMs,6000);
  assert.equal(clipped.players.length,0);
  const narrow=await areaStats(db,{...q,minX:"1",maxX:"2"});
  assert.equal(narrow.workMs,1000);
  assert.equal(narrow.players.length,0);
});
test("area work never draws through a teleport, a world switch, a break or an offline gap",async t=>{
  const db=new Store(":memory:");
  t.after(()=>db.db.close());
  db.poll([sample(1000,-1000)]);
  db.poll([sample(2000,1000)]);
  db.poll([sample(3000,5,12,"B")]);
  db.poll([sample(4000,5)]);
  db.poll([{...sample(5000,8),isBreak:true}]);
  db.poll([]);
  db.poll([sample(7000,2)]);
  const q={world:"A",minX:"0",maxX:"10",minZ:"10",maxZ:"20"};
  assert.equal((await areaStats(db,q)).workMs,0);
});
test("viewport is strict, inclusive and isolated by dimension and timestamp", t => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const id = db.snapshotId;
  db.poll([sample(1000, -10, 10)]);
  db.poll([sample(2000, 0, 20)]);
  db.poll([sample(3000, -1, 20.01)]);
  db.poll([sample(4000, -10.01, 18)]);
  db.poll([sample(5000, -5, 18, "B")]);
  const q = {
    world: "A",
    minX: "-10",
    maxX: "0",
    minZ: "10",
    maxZ: "20"
  };
  const r = viewport(db, q);
  assert.deepEqual(r.triples, [-10, 10, 0, 0, 20, 0]);
  assert.equal(r.snapshotId, id);
  assert.equal(r.names.length, 1);
  assert.deepEqual(viewport(db, {
    ...q,
    timeRange: "custom",
    customStartTime: "1800",
    customEndTime: "2400"
  }).triples, [0, 20, 0]);
  assert.throws(() => viewport(db, {
    world: "A"
  }));
  assert.throws(() => viewport(db, {
    ...q,
    maxX: "Infinity"
  }));
  assert.throws(() => viewport(db, {
    ...q,
    minZ: "21"
  }));
  const [a] = areaCounts(db, q);
  assert.equal(a.n, 2);
  assert.equal(a.total, 4);
  const hover = new HoverIndex(new Float64Array(r.triples), r.names);
  assert.deepEqual(hover.hover(-1, 15), {
    nearby: 2,
    name: "local-test"
  });
  db.remove("local-test", "block");
  assert.notEqual(db.snapshotId, id);
  assert.equal(viewport(db, q).triples.length, 0);
});
test("coincident points keep source-over intensity and preserve pixel boundaries", () => {
  const bake = (xy: number[]) => density(new Float32Array(xy), 0, 0, 1, 1, 100, 100, 5, 20);
  const single = bake([10.5, 20.5]);
  assert.equal(single.count, 1);
  assert.ok(Math.abs(single.alpha(10, 20) - 25.5) < 1);
  assert.equal(single.alpha(16, 20), 0);
  const pair = bake([10.5, 20.5, 10.5, 20.5]);
  assert.equal(pair.count, 2);
  assert.ok(Math.abs(pair.alpha(10, 20) - 255 * (1 - .9 ** 2)) < 1);
  assert.equal(bake([0, 40]).alpha(99, 39), 0);
  assert.equal(bake([99, 99]).alpha(0, 0), 0);
});
test("manual pause seals the previous session without bridging a short gap or AFK threshold", t => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const on = {
    ...db.cfg,
    autoTrack: true,
    targetUrl: "https://example.test/"
  };
  db.configure(on);
  for (const time of [0, 10000, 20000, 30000, 40000]) db.poll([sample(time, 4)]);
  db.configure({
    ...on,
    autoTrack: false
  });
  db.configure(on);
  db.poll([sample(50000, 8)]);
  db.poll([sample(60000, 12)]);
  const p = db.find("local-test")!;
  assert.equal(p.onlineMs, 50000);
  assert.equal(p.totalDistanceTraveled, 4);
  assert.equal(p.idleMs, 0);
  assert.equal(p.sessionCount, 2);
  const data = trajectory(db, p.name, {});
  assert.equal(data.sessions[1].endTime, 40000);
  assert.equal(data.trajectory[1].isBreak, true);
});
test("a gap exactly at the limit counts, exceeding it starts a new session", t => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  db.poll([sample(0, 4)]);
  db.poll([sample(45000, 5)]);
  db.poll([sample(90001, 10)]);
  const p = db.find("local-test")!;
  assert.equal(p.onlineMs, 45000);
  assert.equal(p.sessionCount, 2);
  assert.equal(p.totalDistanceTraveled, 1);
});
test("third failed poll preserves the last observations, recovery excludes the gap", async t => {
  const db = new Store(":memory:");
  const endpoint = createServer((_, response) => {
    response.writeHead(503);
    response.end();
  });
  const timer = new Poller(db);
  t.after(() => {
    timer.cancel();
    endpoint.close();
    db.db.close();
  });
  endpoint.listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  const address = endpoint.address();
  if (!address || typeof address === "string") throw Error("No port");
  db.configure({
    ...db.cfg,
    autoTrack: true,
    targetUrl: "http://127.0.0.1:" + address.port + "/"
  });
  db.poll([sample(0, 4)]);
  db.poll([sample(10000, 5)]);
  for (let i = 1; i <= 3; i++) {
    await timer.run();
    clearTimeout(timer.timer);
    assert.equal(db.find("local-test")?.isOnline,true);
    assert.equal(timer.feed().state,i<3?"delayed":"lost");
  }
  db.poll([sample(40000, 10)],true);
  assert.equal(db.find("local-test")?.onlineMs, 10000);
  assert.equal(db.find("local-test")?.totalDistanceTraveled, 1);
  const {sessions,trajectory:points}=trajectory(db,"local-test",{});
  assert.equal(sessions.length,1);
  assert.equal(sessions[0].durationSeconds,10);
  assert.deepEqual(sessions[0].gaps,[[10000,40000]]);
  assert.ok(points.at(-1)?.isBreak);
  assert.equal(timer.metrics.report().pollHours[0].http,3);
});
