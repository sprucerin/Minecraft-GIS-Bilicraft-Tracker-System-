import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {createHash} from "node:crypto";
import type {Duplex} from "node:stream";
import {setTimeout as wait} from "node:timers/promises";
import {Store} from "../server/store.ts";
import {Remote,railway} from "../server/remote.ts";
import {Poller} from "../server/poll.ts";
import {RideMonitor} from "../server/rideMonitor.ts";
import {railStats} from "../server/travelStats.ts";
import {trajectory} from "../server/queries.ts";
import {rideReplay} from "../src/utils/rideReplay.ts";
import {metrics,playbackAxis} from "../src/utils/track.ts";

const world="Paralon", t=1700000000000;
const point=(name:string,at:number,x=100)=>({name,world,x,y:64,z:100,timestamp:at,endTime:at});
const train=(name:string,x:number,age:number,id="t")=>({
  world,head:{x,z:100},trainId:id,speedKph:36,secondsLived:age,passengers:[{name}]
});
const read=(s:Store,name="Alice")=>rideReplay({name,...trajectory(s,name,{sync:"1"},1,"visitor")});
const count=(s:Store)=>s.sql("SELECT count(*) n FROM rail_fixes").get()!.n;
async function until(check:()=>boolean,ms=2000){
  const limit=Date.now()+ms;
  while(!check()){
    if(Date.now()>limit)throw Error("Timed out waiting for "+check);
    await wait(10);
  }
}

// Minimal local server fixture. The client under test is Node's real WebSocket.
function send(socket:Duplex,frame:object){
  const data=Buffer.from(JSON.stringify(frame));
  const size=data.length;
  const header=size<126?[129,size]:[129,126,size>>8,size&255];
  socket.write(Buffer.concat([Buffer.from(header),data]));
}
test("a single public socket survives a Dynmap outage, applies deltas and falls back on disconnect",async ctx=>{
  let http=0,ws=0;
  let socket:Duplex|undefined;
  const connections=new Set<Duplex>();
  const server=createServer((req,res)=>{
    res.setHeader("Content-Type","application/json");
    switch(req.url){
      case "/api/v1/meta":return res.end(JSON.stringify({geoVersion:"R1",online:true,serverTime:Date.now()}));
      case "/api/v1/config":return res.end('{"realtimeWsPath":"/custom/feed"}');
      case "/api/v1/lines":return res.end("[]");
      case "/api/v1/geojson":return res.end('{"features":[]}');
      case "/api/v1/trains":http++;return res.end(JSON.stringify([train("Bob",100,2,"b")]));
      default:res.writeHead(522);res.end();
    }
  });
  const frame=(type:string,data?:unknown)=>send(socket!,{type,data,ts:Date.now()});
  server.on("upgrade",(req,s)=>{
    if(req.url!=="/custom/feed")return s.destroy();
    connections.add(s);
    s.once("close",()=>connections.delete(s));
    const key=createHash("sha1").update(req.headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    s.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: "+key+"\r\n\r\n");
    socket=s;
    ws++;
    frame("snapshot",ws===1?[train("Alice",100,1),train("Bob",100,1,"b")]:[train("Bob",100,3,"b")]);
  });
  const s=new Store(":memory:"),remote=new Remote(),poller=new Poller(s,remote);
  ctx.after(()=>{
    poller.cancel();remote.close();s.db.close();
    for(const c of connections)c.destroy();
    server.closeAllConnections();server.close();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const a=server.address();
  if(!a || typeof a==="string")throw Error();
  const url="http://127.0.0.1:"+a.port+"/";
  s.configure({...s.cfg,targetUrl:url,railwayUrl:url,autoTrack:true});
  s.poll([point("Alice",Date.now()-40000),point("Bob",Date.now()-40000)]);
  await poller.run();
  assert.equal(poller.lastPollStatus,"warning");
  poller.rides.start();
  const status=()=>poller.rides.status;
  await until(()=>status().mode==="ws" && status().riders===2 && !!status().metaAt);
  assert.equal(status().pluginOnline,true);
  assert.equal(status().geoVersion,"R1");
  assert.equal(ws,1);
  assert.equal(http,0);
  assert.equal(count(s),2);
  frame("update",[train("Alice",100,1.1)]);
  await until(()=>count(s)===3);
  assert.equal(read(s,"Bob").trips.length,1);
  assert.equal(read(s,"Bob").trips[0].last.end,undefined);
  frame("ping");
  send(socket!,{type:"remove",data:["b"],ts:Date.now()-3000});
  await until(()=>status().rejected===1);
  assert.equal(status().riders,2);
  frame("update",[{...train("Alice",100,1.2),passengers:[]}]);
  await until(()=>status().riders===1);
  assert.equal(read(s).trips[0].last.end,"left");
  frame("remove",["t"]);
  await until(()=>status().trains===1);
  assert.equal(count(s),3);
  socket!.destroy();
  await until(()=>status().mode==="http" && count(s)===4);
  assert.equal(http,1);
  await until(()=>ws===2 && status().mode==="ws",6000);
  assert.equal(read(s,"Bob").trips.length,1);
  assert.equal(count(s),5);
  const stopped=http;
  await wait(2200);
  assert.equal(http,stopped);
  assert.equal(ws,2);
  poller.cancel();
  assert.equal(status().mode,"idle");
  assert.equal(read(s,"Bob").trips[0].last.end,"lost");
});

test("rail samples survive stale Dynmap and recovery without inventing logins or covering unknown time",ctx=>{
  const s=new Store(":memory:"),monitor=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([point("Alice",t)]);
  s.sourceStale=true;
  for(let n=0;n<10;n++)monitor.observe([train("Alice",110+10*n,5+n)],t+20000+n*1000);
  assert.equal(s.pointCount,1);
  assert.equal(s.find("Alice")!.lastSeen,t);
  assert.equal(count(s),10);
  s.poll([point("Alice",t+30000,210)],true);
  s.sourceStale=false;
  monitor.observe([train("Alice",220,16)],t+31000);
  monitor.observe([],t+32000);
  const {record,trips}=read(s);
  assert.equal(trips.length,1);
  assert.equal(metrics(record.trajectory,1).railDistance,110);
  assert.equal(railStats(s,t,t+40000).total.count,1);
  assert.equal(s.find("Alice")!.onlineMs,0);
  const axis=playbackAxis(t,t+31000,record.sessions,true);
  assert.equal(axis.online(t+5000),false);
  assert.equal(axis.online(t+24000),true);
  const clip=trajectory(s,"Alice",{sync:"1",timeRange:"custom",customStartTime:String(t+22000),customEndTime:String(t+26000)},1,"visitor");
  assert.equal(rideReplay({name:"Alice",...clip}).trips[0].last.time,t+26000);
  assert.equal(s.pointCount,2);
});

test("repeated cached snapshots do not restart an expired run or move a passenger",ctx=>{
  const s=new Store(":memory:"),m=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([point("Alice",t)]);
  for(let n=0;n<16;n++)m.observe([train("Alice",100,120)],t+n*2000);
  assert.equal(count(s),1);
  assert.equal(read(s).trips[0].last.end,"lost");
  assert.equal(m.status.riders,0);
  m.observe([train("Alice",120,122)],t+32000);
  assert.equal(read(s).trips.length,2);
});

test("a long Dynmap outage splits raw sessions but not a continuously observed train run",ctx=>{
  const s=new Store(":memory:"),m=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([point("Alice",t)]);
  s.sourceStale=true;
  for(let n=1;n<40;n++)m.observe([train("Alice",100+50*n,n*5)],t+n*5000);
  s.poll([point("Alice",t+199000,2090)],true);
  s.sourceStale=false;
  m.observe([train("Alice",2100,200)],t+200000);
  const {record,trips}=read(s);
  assert.equal(s.find("Alice")!.sessionCount,2);
  assert.equal(s.find("Alice")!.onlineMs,0);
  assert.equal(trips.length,1);
  assert.equal(metrics(record.trajectory,1).railDistance,1950);
  assert.equal(railStats(s,t,t+210000).total.meters,1950);
  assert.ok(playbackAxis(t,t+200000,record.sessions,true).online(t+50000));
});

test("during an outage, previously offline players need a matching UUID; hidden and unknown players stay unlinked",ctx=>{
  const s=new Store(":memory:"),m=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  const uuid="0".repeat(32);
  s.poll([{...point("Alice",t),uuid},{...point("Bob",t),uuid:"1".repeat(32)}]);
  s.poll([{...point("Bob",t+1000),hidden:true}]);
  s.sourceStale=true;
  assert.equal(s.counts().online,1);
  m.observe([train("Alice",102,1),train("Bob",103,1,"b"),train("New",104,1,"c")],t+2000);
  assert.equal(count(s),0);
  s.poll([]);
  const vehicle={...train("Alice",110,2),passengers:[{uuid,name:"Alias"}]};
  m.observe([vehicle],t+3000);
  assert.equal(count(s),1);
  assert.equal(s.counts().online,0);
  assert.equal(s.find("New"),undefined);
  s.remove("Alice","block");
  m.observe([{...vehicle,secondsLived:3}],t+4000);
  assert.equal(count(s),0);
});

test("an explicit offline plugin signal blocks old snapshots; recovery honors version changes and cancels all timers",async ctx=>{
  const s=new Store(":memory:"),remote=new Remote(),m=new RideMonitor(s,remote);
  ctx.after(()=>{m.cancel();remote.close();s.db.close()});
  s.configure({...s.cfg,autoTrack:true,targetUrl:"https://dyn.test/",railwayUrl:"https://rail.test/"});
  s.poll([point("Alice",t)]);
  let version="v1",online=false,graphs=0,checks=0;
  ctx.mock.timers.enable({apis:["Date","setTimeout"],now:t+100});
  ctx.mock.method(globalThis,"WebSocket",function(){throw Error("unsupported")});
  ctx.mock.method(globalThis,"fetch",async (url:string)=>{
    if(url.endsWith("/meta")){
      checks++;
      return Response.json({serverTime:Date.now()+1000,online,geoVersion:version});
    }
    if(url.endsWith("/geojson")){
      graphs++;
      return Response.json({features:[]},{headers:{"X-Geo-Version":version}});
    }
    if(url.endsWith("/trains"))return Response.json([train("Alice",105,Date.now()/1000)]);
    return Response.json(url.endsWith("/lines")?[]:{});
  });
  const tick=async (ms=0)=>{
    ctx.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  m.start();
  await tick();await tick();
  assert.equal(m.status.pluginOnline,false);
  assert.equal(m.status.clockOffset,1000);
  assert.equal(count(s),0);
  assert.equal(graphs,1);
  online=true;
  await tick(15000);await tick(2200);
  assert.equal(m.status.pluginOnline,true);
  assert.ok(Number(count(s))>0);
  assert.equal(graphs,1);
  version="v2";
  await tick(60000);
  assert.equal(m.status.geoVersion,"v2");
  assert.equal(graphs,2);
  m.cancel();
  const n=checks;
  await tick(120000);
  assert.equal(checks,n);
  assert.equal(m.status.mode,"idle");
});

test("source clocks discard duplicate, reversed and impossible samples without overwriting the last good fix",ctx=>{
  const s=new Store(":memory:"),m=new RideMonitor(s);
  ctx.after(()=>s.db.close());
  s.poll([point("Alice",t)]);
  m.observe([train("Alice",100,300)],t+1000);
  m.observe([train("Alice",100,300)],t+2000);
  m.observe([train("Alice",102,299)],t+3000);
  m.observe([train("Alice",220,300.1)],t+4000);
  m.observe([train("Alice",130,303)],t+4500);
  assert.equal(count(s),2);
  assert.equal(m.status.rejected,2);
  assert.equal(read(s).trips[0].last.x,130);
  m.observe([train("Alice",140,313)],t+5500);
  assert.equal(read(s).trips.length,2);
});

test("metadata version pins only GeoJSON, refreshes on change and uses conditional validation",async ctx=>{
  const remote=new Remote(),base="https://rail.test/",root=base+"api/v1/";
  ctx.after(()=>remote.close());
  let n=0;
  ctx.mock.method(globalThis,"fetch",async (_url:string,opts:RequestInit)=>{
    n++;
    if(n===1)return Response.json({features:[1]},{headers:{ETag:'"1"'}});
    assert.equal(new Headers(opts.headers).get("If-None-Match"),'"1"');
    return Response.json({features:[2]},{headers:{ETag:'"2"'}});
  });
  const read=()=>railway("geojson",base,false,remote);
  remote.railVersion(root,"1");
  await read();
  const clock=Date.now();
  ctx.mock.method(Date,"now",()=>clock+1800000);
  remote.railVersion(root,"1");
  await read();
  assert.equal(n,1);
  remote.railVersion(root,"2");
  assert.deepEqual(await read(),{features:[2]});
  assert.equal(n,2);
});
