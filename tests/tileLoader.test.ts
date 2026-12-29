import test from "node:test";
import assert from "node:assert/strict";
import {fetchTile,TileMissing,TilePause} from "../src/map/tileLoader.ts";
import {setDirect} from "../src/map/railLink.ts";
import {railwayTileOrigin} from "../src/mapSource.ts";

const address=(n:number)=>({url:"/api/tiles/test/0/"+n+"/0",direct:railwayTileOrigin+"/World/8/"+n+"/0.png"});
const signal=new AbortController().signal;
const image=()=>new Response(new Uint8Array(32),{headers:{"Content-Type":"image/png"}});

test("shared railway reads merge crops, cancel independently, limit concurrency and avoid retrying gaps",async t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,"createImageBitmap");
  Object.defineProperty(globalThis,"createImageBitmap",{configurable:true,value:async()=>({width:256,height:256,close(){}})});
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,"createImageBitmap",original);
    else Reflect.deleteProperty(globalThis,"createImageBitmap");
  });
  const calls:string[]=[];
  let active=0,peak=0;
  t.mock.method(globalThis,"fetch",async (url:string,options:RequestInit)=>{
    calls.push(url);
    if(url.startsWith("https:")){
      assert.equal(options.credentials,"omit");
      assert.equal(options.referrerPolicy,"no-referrer");
      assert.equal(options.mode,"cors");
      assert.equal(options.redirect,"error");
    }
    active++;
    peak=Math.max(peak,active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    options.signal!.throwIfAborted();
    if(url===address(12).direct)return new Response(null,{status:404});
    if(url===address(13).direct)throw new TypeError("CORS");
    return image();
  });
  const controller=new AbortController();
  const first=fetchTile(address(0),controller.signal);
  const next=fetchTile(address(0),signal);
  controller.abort();
  await assert.rejects(first,{name:"AbortError"});
  await next;
  await fetchTile(address(0),signal);
  assert.deepEqual(calls,[address(0).direct]);
  const start=Date.now();
  let now=start+1200000;
  const clock=t.mock.method(Date,"now",()=>now);
  await fetchTile(address(0),signal);
  assert.equal(calls.length,1);
  now=start+1801000;
  await fetchTile(address(0),signal);
  assert.equal(calls.length,2);
  clock.mock.restore();
  await Promise.all(Array.from({length:10},(_,i)=>fetchTile(address(i+1),signal)));
  assert.equal(peak,4);
  for(let i=0;i<2;i++)await assert.rejects(fetchTile(address(12),signal),TileMissing);
  assert.equal(calls.length,13);
  await assert.rejects(fetchTile({...address(12),direct:null},signal),TileMissing);
  await fetchTile(address(13),signal);
  await fetchTile(address(14),signal);
  assert.deepEqual(calls.slice(13),[address(13).direct,address(13).url,address(14).url]);
});

test("proxy-only mode and Dynmap never send a direct request",async t=>{
  const now=Date.now()+120000;
  t.mock.method(Date,"now",()=>now);
  setDirect(false);
  t.after(()=>setDirect(true));
  const calls:string[]=[];
  t.mock.method(globalThis,"fetch",async (url:string)=>{
    calls.push(url);
    return new Response(null,{status:503});
  });
  await assert.rejects(fetchTile({url:address(20).url},signal),TilePause);
  await assert.rejects(fetchTile(address(21),signal),TilePause);
  assert.deepEqual(calls,[address(20).url,address(21).url]);
});

test("railway rate limits suppress further requests without routing them through MGIS",async t=>{
  const now=Date.now()+240000;
  t.mock.method(Date,"now",()=>now);
  const calls:string[]=[];
  t.mock.method(globalThis,"fetch",async (url:string)=>{
    calls.push(url);
    return new Response(null,{status:429});
  });
  await assert.rejects(fetchTile(address(30),signal),TilePause);
  await assert.rejects(fetchTile(address(31),signal),TilePause);
  assert.deepEqual(calls,[address(30).direct]);
});
