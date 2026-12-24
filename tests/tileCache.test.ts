import test from "node:test";
import assert from "node:assert/strict";
import {TileCache, missingTile} from "../server/tileCache.ts";
import {createServer} from "node:http";
import {once} from "node:events";
import {Maps} from "../server/tiles.ts";
import {railway} from "../server/remote.ts";

const picture = (size:number) => ({bytes:Buffer.alloc(size), mime:"image/jpeg"});

test("LRU limits bytes, entries and concurrent work, including empty cells",async () => {
  const cache = new TileCache(12,3,2);
  let live=0, peak=0;
  async function fetch() {
    live++;
    peak=Math.max(live,peak);
    await new Promise(resolve=>setTimeout(resolve,2));
    live--;
    return picture(6);
  }
  await Promise.all(["a","a","b","c","d"].map(k=>cache.get(k,fetch)));
  assert.equal(peak,2);
  assert.equal(cache.report().merged,1);
  assert.equal(cache.report().bytes,12);
  await cache.get("c",fetch);
  await cache.get("e",fetch);
  await cache.get("c",fetch);
  assert.equal(cache.report().hits,2);
  for(const key of ["m1","m2","m3","m4","m4"]) await assert.rejects(cache.get(key,async()=>{throw missingTile()}));
  assert.equal(cache.report().entries,3);
  assert.equal(cache.report().hits,3);
  assert.equal(cache.report().bytes,0);
  cache.clear();
  assert.equal(cache.report().entries,0);
});

test("abandoned queued requests are skipped, concurrent readers share the live request",async()=>{
  const cache=new TileCache(1024,10,1);
  const a=new AbortController();
  const first=cache.get("a",async()=>picture(2),a.signal);
  const shared=cache.get("a",async()=>picture(3));
  let called=false;
  const cancelled=cache.get("b",async()=>{called=true;return picture(1)},a.signal);
  a.abort();
  assert.equal(await first,await shared);
  await assert.rejects(cancelled);
  assert.equal(called,false);
});

test("HTTP 200 transparent placeholder is negative cached and railway JSON revalidates with ETag", async t=>{
  let tiles=0,conditional=0;
  const server=createServer((req,res)=>{
    if(req.url?.endsWith("/config")) return res.end(JSON.stringify({worldTiles:{A:{
      tileUrl:"/{z}/{x}/{y}",mapScale:4,mapOffset:[0,32],tileSize:128,maxNativeZoom:14
    }}}));
    if(req.url?.endsWith("/geojson")){
      if(req.headers["if-none-match"]==='"v1"'){conditional++;res.writeHead(304);return res.end()}
      res.setHeader("ETag",'"v1"');
      return res.end('{"features":[]}');
    }
    tiles++;
    res.setHeader("Content-Type","image/png");
    res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==","base64"));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const a=server.address();
  if(!a || typeof a==="string")throw Error();
  const site={railwayUrl:"http://127.0.0.1:"+a.port+"/",targetUrl:""};
  const maps=new Maps();
  const {sources}=await maps.describe(site,"A");
  for(let i=0;i<2;i++)await assert.rejects(maps.image(site,sources[0].key,0,1,1),{status:404});
  assert.equal(tiles,1);
  assert.deepEqual(await railway("geojson",site.railwayUrl),await railway("geojson",site.railwayUrl,true));
  assert.equal(conditional,1);
});
