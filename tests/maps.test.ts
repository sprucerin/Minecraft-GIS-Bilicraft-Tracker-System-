import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { settings } from "../server/validation.ts";
import { dynRoot, railRoot, playerURL, site } from "../server/addresses.ts";
import { flatProvider, railwayProvider, Maps } from "../server/tiles.ts";
import { landmarks, railway } from "../server/remote.ts";
import { sourceGrid } from "../src/map/tileGrid.ts";
import { toExtent } from "../src/map/coordinates.ts";
const dyn = "https://example.test/games/demo/";
const rail = "https://example.test/transit/";
const flat = {
  worlds: [{
    name: "A",
    extrazoomout: 2,
    maps: [{
      prefix: "perspective",
      worldtomap: [2, 0, -2, -1, 3, -1]
    }, {
      prefix: "flat",
      mapzoomout: 5,
      tilescale: 0,
      worldtomap: [4, 0, 0, 0, 0, -4],
      bigmap: true,
      "image-format": "jpg"
    }]
  }]
};
const train = {
  worldTiles: {
    A: {
      tileUrl: "/api/v1/tiles/A/{z}/{x}/{y}",
      tileSize: 128,
      minNativeZoom: 7,
      maxNativeZoom: 14,
      mapScale: 4,
      mapOffset: [0, 32]
    }
  }
};
test("settings accept website fragments, nested paths and direct data URLs", () => {
  const cfg = settings({
    targetUrl: dyn + "#map=foo",
    railwayUrl: rail + "api/v1",
    autoTrack: true
  });
  assert.equal(cfg.targetUrl, dyn);
  assert.equal(railRoot(cfg.railwayUrl), rail + "api/v1/");
  assert.equal(railRoot(rail), rail + "api/v1/");
  assert.equal(dynRoot(site(dyn + "index.html#", "test")), dyn);
  const poll = playerURL(dyn);
  assert.equal(poll, dyn + "standalone/dynmap_Paralon.json");
  assert.equal(dynRoot(poll), dyn);
  assert.equal(playerURL(poll), poll);
  assert.equal(settings({}).targetUrl, "");
  assert.equal(settings({}).railwayUrl, "");
  assert.throws(() => settings({
    autoTrack: true
  }));
  assert.throws(() => settings({
    railwayUrl: "file:///x"
  }));
  assert.throws(() => settings({
    targetUrl: "https://user:password@example.test/"
  }));
});
test("settings accept only bounded standard export resolutions and default older settings to 16", () => {
  assert.equal(settings({}).mapBlocksPerPixel, 16);
  for (const mapBlocksPerPixel of [32,16,8,4]) {
    const saved = settings({mapBlocksPerPixel});
    assert.equal(settings({}, saved).mapBlocksPerPixel, mapBlocksPerPixel);
  }
  for (const mapBlocksPerPixel of [0,.25,1,3,33,"4","native",null]) {
    assert.throws(() => settings({mapBlocksPerPixel}), /分辨率/);
  }
});
test("flat-map projection includes the one-tile Z offset and floors negative grid coordinates", () => {
  const p = flatProvider(dyn, "A", flat);
  assert.equal(p.spec.maxDepth, 7);
  assert.equal(p.url(5, 4, -1), dyn + "tiles/A/flat/4_1/zzzzz_128_32.jpg");
  assert.equal(p.url(0, -1, 1), dyn + "tiles/A/flat/-1_-1/-1_-1.jpg");
  const unit = sourceGrid(p.spec).getResolution(p.spec.maxDepth - 5) * p.spec.tileSize;
  assert.equal(unit, 1024);
  assert.equal(p.spec.originZ - unit, -1056);
  assert.throws(() => flatProvider(dyn, "B", flat));
  assert.throws(() => flatProvider(dyn, "A", {
    worlds: [{
      name: "A",
      maps: [flat.worlds[0].maps[0]]
    }]
  }));
});
test("railway XYZ and Dynmap tiles cover the same world location at each native level", () => {
  const p = flatProvider(dyn, "A", flat),
    q = railwayProvider(rail, "A", train);
  assert.equal(q.url(5, 260, 255), "https://example.test/api/v1/tiles/A/9/260/255");
  const b = {
    minX: 4116,
    maxX: 4118,
    minZ: -592,
    maxZ: -590
  };
  for (let d = 0; d <= 7; d++) {
    const extent = toExtent(b);
    const cells = [p.spec,q.spec].map(spec => {
      const grid = sourceGrid(spec);
      const extents: number[][] = [];
      grid.forEachTileCoord(extent,spec.maxDepth-d,coord => extents.push(grid.getTileCoordExtent(coord)));
      return extents;
    });
    assert.ok(cells[0].length);
    assert.deepEqual(cells[0],cells[1]);
  }
});
test("site selection follows the saved URLs, routes markers and railway data, and rejects invalid tiles", async t => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    const u = req.url!;
    paths.push(u);
    res.setHeader("Content-Type", "application/json");
    if (u === "/server/standalone/dynmap_config.json") res.end(JSON.stringify(flat));else if (u === "/server/tiles/_markers_/marker_A.json") res.end('{"sets":{}}');else if (u === "/network/api/v1/config") res.end(JSON.stringify(train));else if (u === "/network/api/v1/geojson") res.end('{"features":[]}');else {
      res.setHeader("Content-Type", "text/html");
      res.end("<html>Loading</html>");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  const base = "http://127.0.0.1:" + a.port + "/";
  const cfg = settings({
    targetUrl: base + "server/#",
    railwayUrl: base + "network/"
  });
  const m = new Maps(),
    first = await m.describe(cfg, "A");
  assert.deepEqual(first.sources.map(s => s.kind), ["dynmap", "railway"]);
  await assert.rejects(m.image(cfg, first.sources[0].key, 5, 4, -1));
  assert.ok(paths.includes("/server/tiles/A/flat/4_1/zzzzz_128_32.jpg"));
  assert.deepEqual((await landmarks("A", cfg.targetUrl)).markers, []);
  assert.deepEqual(await railway("geojson", cfg.railwayUrl), {
    features: []
  });
  const other = {
    ...cfg,
    targetUrl: base + "broken/"
  };
  assert.deepEqual((await m.describe(other, "A")).sources.map(s => s.kind), ["railway"]);
  await assert.rejects(m.image(other, first.sources[0].key, 5, 4, -1));
  assert.deepEqual((await m.describe(settings({}), "A")).sources, []);
});
