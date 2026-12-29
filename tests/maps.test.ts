import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { settings } from "../server/validation.ts";
import { dynRoot, railRoot, playerURL, site } from "../server/addresses.ts";
import { flatProvider, railwayProvider, Maps } from "../server/tiles.ts";
import { landmarks, railway } from "../server/remote.ts";
import { sourceGrid, tileRequest, tilePlan } from "../src/map/tileGrid.ts";
import { railwayTileOrigin, publicRailURL } from "../src/mapSource.ts";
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
test("public railway XYZ tiles agree with the proxy, live grid and export plan at a nonzero minimum zoom", () => {
  const template=railwayTileOrigin+"/Paralon_19th/{z}/{x}/{y}.png";
  const p=railwayProvider(rail,"Paralon",{worldTiles:{Paralon:{
    tileUrl:template,mapOffset:[-17407,480],maxNativeZoom:8,minNativeZoom:2,tileSize:256,mapScale:2
  }}});
  const grid=sourceGrid(p.spec);
  const coord=grid.getTileCoordForCoordAndResolution([10429,5697],4);
  assert.deepEqual(coord,[3,9,10]);
  const expected=railwayTileOrigin+"/Paralon_19th/5/9/10.png";
  assert.equal(p.url(3,9,10),expected);
  const request=tileRequest(p.spec,coord);
  assert.equal(request.direct,expected);
  assert.equal(request.url,"/api/tiles/"+p.spec.key+"/3/9/10");
  assert.deepEqual(tilePlan(p.spec,grid.getTileCoordExtent(coord),4,4).request(9,10),request);
  assert.equal(tileRequest(p.spec,[0,3,3]).direct,railwayTileOrigin+"/Paralon_19th/2/3/3.png");
  assert.equal(tileRequest(p.spec,[0,4,0]).direct,null);
  assert.throws(()=>p.url(6,-1,0),{status:404});
  assert.equal(railwayProvider(rail,"A",train).spec.direct,undefined);
  assert.equal(tileRequest({...p.spec,kind:"dynmap"},coord).direct,undefined);
  assert.equal(publicRailURL({...p.spec.direct!,directory:"../private"},0,1,1),null);
});

test("the approved third-party railway pyramid is discoverable and its proxy merges and caches requests",async t=>{
  const m=new Maps();
  t.after(()=>m.remote.close());
  const requests:string[]=[];
  const template=railwayTileOrigin+"/World_B/{z}/{x}/{y}.png";
  t.mock.method(globalThis,"fetch",async (url:string,options:RequestInit)=>{
    requests.push(url);
    assert.equal(options.redirect,"error");
    if(url===rail+"api/v1/config")return Response.json({worldTiles:{A:{...train.worldTiles.A,tileUrl:template}}});
    return new Response(new Uint8Array(32),{headers:{"content-type":"image/png"}});
  });
  const cfg={targetUrl:"",railwayUrl:rail};
  const {sources:[spec]}=await m.describe(cfg,"A");
  assert.equal(spec.direct?.directory,"World_B");
  assert.equal(requests.length,1);
  const read=()=>m.image(cfg,spec.key,5,260,255);
  await Promise.all([read(),read(),read()]);
  await read();
  assert.deepEqual(requests,[rail+"api/v1/config",railwayTileOrigin+"/World_B/9/260/255.png"]);
});

test("railway direct and proxy URLs cannot escape the specific public bucket or expose signed links", () => {
  const path="/Other_world/{z}/{x}/{y}.png";
  const provider=(tileUrl:string)=>railwayProvider(rail,"A",{worldTiles:{A:{...train.worldTiles.A,tileUrl}}});
  for (const tpl of [
    "https://another.r2.dev"+path,railwayTileOrigin+".invalid"+path,railwayTileOrigin+"@example.org"+path,
    railwayTileOrigin.replace("https:","http:")+path,railwayTileOrigin.replace("//","//user:password@")+path,
    railwayTileOrigin+"/a/.."+path,railwayTileOrigin+"/%2e%2e"+path,
    railwayTileOrigin+path+"?token=hidden",railwayTileOrigin+path+"#hidden",railwayTileOrigin+path+".html"
  ]) assert.throws(()=>provider(tpl));
  const legacy=provider("/private/{z}/{x}/{y}?token=hidden");
  assert.equal(legacy.spec.direct,undefined);
  assert.doesNotMatch(JSON.stringify(legacy.spec),/hidden|example\.test/);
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
