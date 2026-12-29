import test from "node:test";
import assert from "node:assert/strict";
import {createServer,type Server} from "node:http";
import {once} from "node:events";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {setImmediate as tick} from "node:timers/promises";
import {Store} from "../server/store.ts";
import {restore,snapshot} from "../server/backup.ts";
import {selection} from "../server/exportSelection.ts";
import {personalActivity,serverActivity} from "../server/activity.ts";
import {playersIn,sessionsIn} from "../server/statistics.ts";
import {playbackAxis} from "../src/utils/track.ts";
import {sessionEnd} from "../src/sessionTime.ts";
import {MapStorage} from "../server/mapStorage.ts";
import {TileCache} from "../server/tileCache.ts";
import {Maps} from "../server/tiles.ts";
import {createApp} from "../server/app.ts";
import {SourceMetrics} from "../server/sourceMetrics.ts";
import {Poller} from "../server/poll.ts";

const player=(t:number,x:number)=>({name:"Sample",world:"Paralon",x,y:64,z:100,timestamp:t,endTime:t});
function temp(){
  const path=mkdtempSync(join(tmpdir(),"mgis-source-"));
  return {path,remove:()=>rmSync(path,{recursive:true,force:true})};
}
function latch(){
  let resolve!:()=>void;
  const promise=new Promise<void>(r=>{resolve=r});
  return {resolve,promise};
}
const addr=async(server:Server)=>{
  if(!server.listening)server.listen(0,"127.0.0.1");
  if(!server.address())await once(server,"listening");
  const a=server.address();if(!a||typeof a==="string")throw Error("loopback");
  return "http://127.0.0.1:"+a.port+"/";
};
const stop=(server:Server)=>{server.close();server.closeAllConnections()};
const save=async(file:string,filter=selection())=>{
  let text="";
  for await(const part of snapshot(file,false,filter))text+=part;
  return JSON.parse(text);
};

test("outages split coverage, not a short same-player visit, including filters, charts and v2 backups",async t=>{
  const dir=temp();const file=join(dir.path,"tracker.sqlite");
  const store=new Store(file);
  t.after(()=>{store.db.close();dir.remove()});
  const base=1700000000000;
  const poll=(sec:number,x:number,recovery=false)=>store.poll([player(base+sec*1000,x)],recovery);
  poll(0,20);poll(10,30);poll(85,300,true);poll(95,310);
  poll(160,310,true);poll(175,310);
  const check=()=>{
    const p=store.find("Sample")!;
    assert.equal(p.onlineMs,35000);
    assert.equal(p.idleMs,0);
    assert.equal(p.totalDistanceTraveled,20);
    const all=sessionsIn(store,p.name,0,Number.MAX_SAFE_INTEGER);
    assert.equal(all.length,1);
    assert.equal(sessionEnd(all[0]),base+175000);
    assert.equal(all[0].durationSeconds,35);
    const axis=playbackAxis(base,base+175000,all,true);
    assert.equal(axis.length,35000);
    assert.equal(axis.online(base+45000),false);
    assert.equal(axis.interrupted(base+45000,"Sample"),true);
    assert.equal(axis.interrupted(base+85000),false);
    assert.equal(axis.interrupted(base+45000,"Another"),false);
    assert.equal(playersIn(store,base+20000,base+75000).length,0);
    assert.equal(playersIn(store,base+5000,base+90000)[0].onlineMs,10000);
    assert.equal(personalActivity(store,p.name,0,Number.MAX_SAFE_INTEGER,"UTC").activity.days[0].onlineMs,35000);
    assert.equal(serverActivity(store,0,Number.MAX_SAFE_INTEGER,"UTC").days[0].onlineMs,35000);
  };
  check();
  const full=await save(file);
  const exportRange=(a:number,b:number)=>save(file,selection({timeRange:"custom",customStartTime:String(base+a*1000),customEndTime:String(base+b*1000)}));
  assert.equal((await exportRange(20,75)).sessions.length,0);
  const partial=await exportRange(5,90);
  const clipped=await exportRange(20,95);
  assert.equal(partial.sessions[0].durationSeconds,10);
  restore(store,partial);
  assert.equal(store.find("Sample")?.onlineMs,10000);
  restore(store,clipped);
  assert.equal(clipped.sessions[0].startTime,base+85000);
  assert.equal(store.find("Sample")?.firstSeen,base+85000);
  assert.equal(store.last("Sample")?.sessionStart,base+85000);
  assert.equal(store.find("Sample")?.onlineMs,10000);
  assert.equal(sessionsIn(store,"Sample",base+90000,base+95000)[0].distance,10);
  restore(store,full);
  check();
  full.sessions[0].gaps=[[base+3000,base+1000]];
  assert.throws(()=>restore(store,full),/会话缺失/);
  check();
});

test("recovery requires plausible identity, time and position; successful empty roster closes the session",t=>{
  const s=new Store(":memory:");
  t.after(()=>s.db.close());
  s.poll([player(1000,0)]);
  s.poll([player(80000,20000)],true);
  s.poll([player(350000,20000)],true);
  s.poll([{...player(390000,20000),account:"another"}],true);
  assert.equal(s.find("Sample")!.sessionCount,4);
  s.poll([],true);
  assert.equal(s.find("Sample")!.isOnline,false);
  assert.equal(s.find("Sample")!.onlineMs,0);
});

test("concurrent polls collapse, HTTP failure backs off, recovery reports the actual interval",async t=>{
  let calls=0;
  const server=createServer((_,r)=>{
    if(!calls++){r.writeHead(429,{"retry-after":"30"});return r.end()}
    r.end(JSON.stringify({players:[player(0,2)]}));
  });
  const s=new Store(":memory:"),p=new Poller(s);
  t.after(()=>{p.cancel();stop(server);s.db.close()});
  s.configure({...s.cfg,autoTrack:true,targetUrl:await addr(server)});
  await Promise.all([p.run(),p.run(),p.run()]);
  assert.equal(calls,1);
  assert.equal(p.metrics.report().incidents[0].status,429);
  assert.equal(p.feed().state,"delayed");
  p.start();
  await tick();
  assert.equal(p.controller,undefined);
  assert.equal(p.feed().state,"delayed");
  assert.equal(calls,1);
  await p.run();
  assert.ok(p.metrics.report().incidents[0].end);
  assert.equal(p.feed().state,"ok");
  assert.equal(s.find("Sample")?.isOnline,true);
});

const tile=(n=32)=>({bytes:Buffer.alloc(n,1),mime:"image/jpeg"});
test("bounded persistent tile cache, stale response without waiting and one background renewal",async t=>{
  const dir=temp();
  let disk=new MapStorage(dir.path,96);
  t.after(()=>{disk.close();dir.remove()});
  let cache=new TileCache(4096,10,6,disk);
  let calls=0;
  const read=async()=>{calls++;return tile()};
  await Promise.all(Array.from({length:50},()=>cache.get("same",read)));
  assert.equal(calls,1);
  disk.close();
  disk=new MapStorage(dir.path,96);
  cache=new TileCache(4096,10,6,disk);
  await cache.get("same",read);
  assert.equal(calls,1);
  assert.equal(cache.report().diskHits,1);
  disk.write("old",{...tile(),expires:1});
  const open=latch();
  const slow=async()=>{calls++;await open.promise;return tile(33)};
  const result=await Promise.all(Array.from({length:30},()=>cache.get("old",slow)));
  assert.equal(result[0].bytes.length,32);
  assert.equal(calls,2);
  open.resolve();await tick();
  assert.equal((await cache.get("old",read)).bytes.length,33);
  for(let i=0;i<8;i++)await cache.get("new"+i,read);
  assert.ok(disk.report().bytes<=96 && disk.report().entries<=3);
});

test("a whole stale viewport renders immediately, then refreshes serially without blocking foreground tiles",async t=>{
  const dir=temp(),disk=new MapStorage(dir.path),open=latch();
  const cache=new TileCache(4096,64,6,disk);
  t.after(()=>{open.resolve();disk.close();dir.remove()});
  const ids=Array.from({length:16},(_,i)=>"expired-"+i);
  for(const id of ids)disk.write(id,{...tile(),expires:1});
  let running=0,peak=0,calls=0;
  const refresh=async()=>{
    calls++;peak=Math.max(peak,++running);
    await open.promise;
    running--;
    return tile(33);
  };
  const hits=await Promise.all(Array.from({length:10},()=>ids.map(id=>cache.get(id,refresh))).flat());
  assert.ok(hits.every(x=>x.bytes.length===32));
  assert.equal(calls,1);
  assert.equal(cache.report().queued,15);
  assert.equal((await cache.get("new",async()=>tile(40))).bytes.length,40);
  open.resolve();await tick();
  assert.equal(calls,16);
  assert.equal(peak,1);
  assert.equal(cache.report().queued,0);
  assert.ok((await Promise.all(ids.map(id=>cache.get(id,refresh)))).every(x=>x.bytes.length===33));
  assert.equal(calls,16);
});

test("outages suppress stale Dynmap work and reduce cold concurrency; aggregate history and missing tiles survive restart",async t=>{
  const dir=temp();
  let disk=new MapStorage(dir.path);
  t.after(()=>{disk.close();dir.remove()});
  const metrics=new SourceMetrics();
  metrics.attach(disk);
  const cache=new TileCache(4096,64,6,disk,metrics);
  disk.write("old",{...tile(),expires:1});
  let missing=0;
  const blank=async()=>{missing++;throw Object.assign(Error("absent"),{status:404})};
  await assert.rejects(cache.get("empty",blank));
  metrics.record("poll",performance.now(),"http",503);
  metrics.record("poll",performance.now(),"timeout");
  let running=0,peak=0,calls=0;
  const slow=async()=>{calls++;peak=Math.max(peak,++running);await tick();running--;return tile()};
  await cache.get("old",slow);
  await Promise.all(Array.from({length:12},(_,i)=>cache.get("cold"+i,slow)));
  assert.equal(calls,12);
  assert.equal(peak,1);
  metrics.record("poll",performance.now());
  await Promise.all(Array.from({length:12},(_,i)=>cache.get("next"+i,slow)));
  assert.ok(peak>=3 && peak<=6);
  disk.close();
  disk=new MapStorage(dir.path);
  const after=new SourceMetrics();
  after.attach(disk);
  const history=after.report();
  assert.equal(history.incidents[0].failures,2);
  assert.ok(history.incidents[0].end);
  assert.equal(history.pollHours.reduce((sum,h)=>sum+h.attempts,0),3);
  assert.equal(history.pollHours.reduce((sum,h)=>sum+h.ok,0),1);
  const restarted=new TileCache(4096,64,6,disk,after);
  await assert.rejects(restarted.get("empty",blank));
  assert.equal(missing,1);
});

test("rate limit pauses just that provider, including queued jobs; cached data still works",async()=>{
  const metrics=new SourceMetrics(),cache=new TileCache(4096,64,6,undefined,metrics);
  let calls=0;
  const busy=async()=>{calls++;throw Object.assign(Error(),{status:429,statusCode:429})};
  await cache.get("ok",async()=>tile());
  await Promise.allSettled(Array.from({length:48},(_,i)=>cache.get("item"+i,busy)));
  assert.ok(calls<=4);
  assert.equal(cache.report().queued,0);
  assert.equal((await cache.get("ok",busy)).bytes.length,32);
  assert.equal((await cache.get("other",async()=>tile(),undefined,undefined,"railway")).bytes.length,32);
  const bySource=metrics.report().sources;
  assert.ok(bySource.find(x=>x.channel==="dynmapTiles")!.throttled>=44);
  assert.equal(bySource.find(x=>x.channel==="railwayTiles")!.ok,1);
});

test("Dynmap refresh windows persist on disk without fetching unvisited tiles",async t=>{
  const dir=temp(),disk=new MapStorage(dir.path),m=new Maps(disk);
  const paths:string[]=[];
  const source=createServer((req,r)=>{
    if(req.url?.includes("dynmap_config"))return r.end(JSON.stringify({worlds:[{
      name:"A",maps:[{prefix:"flat",scale:4,mapzoomout:7}]}]}));
    paths.push(req.url!);
    r.writeHead(200,{"content-type":"image/png"});
    r.end(tile().bytes);
  });
  t.after(()=>{stop(source);m.remote.close();disk.close();dir.remove()});
  const targetUrl=await addr(source),cfg={targetUrl,railwayUrl:""};
  const {sources}=await m.describe(cfg,"A");
  assert.equal(paths.length,0);
  for (const [depth,days] of [[0,1],[1,1],[2,3],[4,3],[5,7],[7,7]]) {
    const earliest=Date.now();
    await m.image(cfg,sources[0].key,depth,0,0);
    const expires=disk.read(new URL(paths.at(-1)!,targetUrl).href)!.expires;
    assert.ok(expires>=earliest+days*86400000 && expires<=Date.now()+days*86400000);
    m.cache.clear();
    await m.image(cfg,sources[0].key,depth,0,0);
  }
  assert.equal(paths.length,6);
});

test("expired Dynmap tiles reuse validators and keep working after 304 or a failed renewal",async t=>{
  const dir=temp(),disk=new MapStorage(dir.path),m=new Maps(disk);
  const checks:string[]=[];
  const source=createServer((req,r)=>{
    if(req.url?.includes("dynmap_config"))return r.end(JSON.stringify({worlds:[{name:"A",maps:[{prefix:"flat",scale:1}]}]}));
    checks.push(String(req.headers["if-none-match"]));
    r.writeHead(checks.length===1?304:503,{"retry-after":"90"});
    r.end();
  });
  t.after(()=>{stop(source);m.remote.close();disk.close();dir.remove()});
  const targetUrl=await addr(source),cfg={targetUrl,railwayUrl:""};
  const {sources}=await m.describe(cfg,"A");
  for(let i=0;i<2;i++){
    const path=targetUrl+"tiles/A/flat/0_0/"+i+"_0.png";
    disk.write(path,{...tile(),etag:'"v1"',expires:1});
    const results=await Promise.all(Array.from({length:10},()=>m.image(cfg,sources[0].key,0,i,0)));
    assert.ok(results.every(x=>x.bytes.length===32));
    const end=Date.now()+2500;
    while(m.cache.report().active && Date.now()<end)await tick();
    assert.equal(m.cache.report().active,0);
    if(!i)assert.ok(disk.read(path)!.expires>Date.now());
    assert.equal((await m.image(cfg,sources[0].key,0,i,0)).bytes.length,32);
  }
  assert.deepEqual(checks,['"v1"','"v1"']);
  assert.ok(m.cache.report().limits.dynmap.until-Date.now()>80000);
});

test("slow Dynmap doesn't hold up railway; both map config and markers survive a restart",async t=>{
  const dir=temp(),slow=latch();
  let count=0;
  const source=createServer(async(req,r)=>{
    count++;
    if(req.url?.includes("dynmap_config")){
      await slow.promise;
      return r.end(JSON.stringify({worlds:[{name:"A",maps:[{prefix:"flat",scale:1}]}]}));
    }
    if(req.url?.includes("marker_"))return r.end('{"sets":{}}');
    r.end(JSON.stringify({worldTiles:{A:{tileUrl:"/{z}/{x}/{y}",mapScale:4,mapOffset:[0,0],maxNativeZoom:5}}}));
  });
  const targetUrl=await addr(source),cfg={targetUrl,railwayUrl:targetUrl};
  let disk=new MapStorage(dir.path),m=new Maps(disk);
  t.after(()=>{slow.resolve();stop(source);m.remote.close();disk.close();dir.remove()});
  const fast=await m.describe(cfg,"A",false,true);
  assert.equal(fast.pending,true);
  assert.deepEqual(fast.sources.map(s=>s.kind),["railway"]);
  slow.resolve();
  assert.equal((await m.describe(cfg,"A")).sources.length,2);
  const {landmarks}=await import("../server/remote.ts");
  await landmarks("A",targetUrl,false,m.remote);
  m.remote.close();disk.close();
  disk=new MapStorage(dir.path);m=new Maps(disk);
  assert.equal((await m.describe(cfg,"A")).sources.length,2);
  assert.deepEqual((await landmarks("A",targetUrl,false,m.remote)).markers,[]);
  assert.equal(count,3);
});

test("cold history queries never request rail geometry, response compression and anonymous tab metrics are bounded",async t=>{
  const dir=temp(),pending=latch();
  let gets=0;
  const source=createServer(async(_,r)=>{gets++;await pending.promise;r.end('{"features":[]}')});
  const service=createApp(dir.path);
  service.store.configure({...service.store.cfg,railwayUrl:await addr(source)});
  for(let i=0;i<180;i++)service.store.poll([player(i*5000+100,10+i)]);
  const visitor=service.visitor().listen(0,"127.0.0.1"),admin=service.app.listen(0,"127.0.0.1");
  t.after(()=>{pending.resolve();stop(source);stop(visitor);stop(admin);service.close();dir.remove()});
  const url=await addr(visitor),manage=await addr(admin);
  const request=(p:string,encoding="gzip")=>fetch(url+"api/"+p,{headers:{"Accept-Encoding":encoding},signal:AbortSignal.timeout(2500)});
  const first=await request("players/Sample");
  assert.equal(first.headers.get("content-encoding"),"gzip");
  assert.deepEqual(await first.json(),await (await request("players/Sample","identity")).json());
  assert.equal((await request("statistics")).status,200);
  assert.equal(gets,0);
  pending.resolve();
  const id="a".repeat(32);
  for(let i=0;i<2;i++)await fetch(url+"api/public/status",{headers:{"X-MGIS-Tab":id,"X-MGIS-Map-Ms":i?"-2":"1523"}});
  const metrics=await (await fetch(manage+"api/performance")).json();
  assert.equal(metrics.traffic.activeTabs,1);
  assert.equal(metrics.traffic.mapLoad.p95,1523);
  assert.equal(metrics.traffic.mapLoad.samples,1);
  assert.ok(metrics.traffic.perMinute[0].requests>=5);
  assert.ok(metrics.traffic.peak>0);
  assert.ok(!JSON.stringify(metrics).includes(id));
  assert.equal((await request("performance")).status,404);
});
