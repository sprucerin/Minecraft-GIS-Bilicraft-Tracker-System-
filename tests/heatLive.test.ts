import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createApp} from "../server/app.ts";
import {decodeFeed,type FeedHeader} from "../src/heatFeed.ts";
import {heatPlan,sameCamera,liveRenderer} from "../src/utils/liveHeat.ts";
import {density,heatCurves,heatLevel,fullHeatDepth,heatMapper,curvePoints,heatInput,type HeatMapping} from "../src/utils/density.ts";
import {hoverFor} from "../src/utils/frames.ts";
import {HeatTable} from "../src/utils/heatTable.ts";

test("the live feed preserves repeated visits, stationary updates, AFK removals and history resets",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-heat-test-"));
  const app=createApp(dir);
  const srv=app.app.listen(0,"127.0.0.1");
  t.after(()=>{srv.close();srv.closeAllConnections();app.close();rmSync(dir,{recursive:true,force:true})});
  await once(srv,"listening");
  const info=srv.address();
  if(!info || typeof info==="string")throw Error();
  const url="http://127.0.0.1:"+info.port+"/api/heatmap/live?world=Paralon&";
  async function get(header?:FeedHeader,range="timeRange=all"){
    const cursor=header?"&since="+header.revision+"&generation="+header.generation+"&snapshotId="+header.snapshotId:"";
    const response=await fetch(url+range+cursor);
    assert.ok(response.ok);
    return decodeFeed(await response.arrayBuffer());
  }
  const db=app.store;
  const p=(name:string,x:number,sec:number,world="Paralon")=>({name,world,x,z:-39.25,y:55,timestamp:1000*sec,endTime:1000*sec});
  db.poll([p("A",1200,1),p("B",1200,1),p("C",4500,1,"HyperionVoid")]);
  const first=await get();
  assert.equal(first.header.delta,false);
  const table=new HeatTable(first);
  assert.deepEqual([...table.read(1000)!.xy],[1200,-39.25,1200,-39.25]);
  db.poll([p("A",1200,10),p("B",1210,10)]);
  const changed=await get(table.header);
  assert.ok(changed.header.delta);
  assert.equal(table.update(changed)!.points.length,9);
  db.poll([p("A",1200,40),p("B",1210,40)]);
  db.poll([p("A",1200,61),p("B",1210,61)]);
  const points=table.update(await get(table.header))!;
  assert.deepEqual([...points.xy],[1200,-39.25,1210,-39.25]);
  assert.equal(points.names[points.points[2]],"B");
  assert.deepEqual(hoverFor(points,points.buckets)(1210,-39.25),{nearby:2,name:"B"});
  assert.equal(table.update(await get(table.header)),undefined);
  const custom=await get(undefined,"timeRange=custom&customStartTime=10000&customEndTime=10000");
  assert.equal(custom.rows.length,4);
  const timed=await get(first.header,"timeRange=custom&customStartTime=10000&customEndTime=10000&timestamps=1");
  assert.equal(timed.header.timed,true);
  assert.equal(timed.header.delta,false);
  assert.equal(timed.header.rolling,false);
  assert.equal(timed.rows.length,6);
  assert.deepEqual([...timed.rows.slice(4)],[10000,61000]);
  assert.equal((await fetch(url+"timeRange=custom")).status,400);
  db.cfg.maxHistoryPointsPerPlayer=2;
  db.poll([p("B",1220,62)]);
  assert.deepEqual([...table.update(await get(table.header))!.xy],[1210,-39.25,1220,-39.25]);
  for(let i=0;i<121;i++)db.poll([]);
  const idle=await get(table.header);
  assert.equal(idle.header.revision,table.header.revision);
  assert.equal(idle.header.delta,true);
  assert.equal(idle.rows.length,0);
  for(let i=0;i<121;i++)db.poll([p("B",1230+i*10,63+i)]);
  assert.equal((await get(table.header)).header.delta,false);
  const latest=await get();
  db.remove("B","delete");
  const reset=await get(latest.header);
  assert.equal(reset.header.delta,false);
  assert.equal(reset.rows.length,0);
  assert.notEqual(reset.header.snapshotId,latest.header.snapshotId);
});

test("rolling heat changes at inclusive edges without waiting for another poll",()=>{
  const header:FeedHeader={names:["A"],snapshotId:"abc",generation:1,revision:1,delta:false,rolling:true,from:100,to:200,at:200};
  const table=new HeatTable({header,rows:new Float64Array([1,4,5,0,95,100,2,7,9,0,203,205])});
  assert.deepEqual([...table.read(200)!.xy],[4,5]);
  assert.equal(table.read(201,false)!.xy.length,0);
  assert.equal(table.read(202,false),undefined);
  assert.deepEqual([...table.read(203,false)!.xy],[7,9]);
  table.update({header:{...header,delta:true,revision:2,at:206},rows:new Float64Array([2,7,9,0,203,215])});
  assert.equal(table.read(306,false)!.xy.length,2);
  assert.equal(table.read(316,false)!.xy.length,0);
});

test("preview covers the view plus a buffer, final uses the exact camera and high DPI budget",()=>{
  const style={radius:18,colorPalette:"thermal",intensity:20} as const;
  const c={world:"Paralon",width:1600,height:900,resolution:.5,view:{x:-100,z:0,zoom:25},
    bounds:{minX:-500,maxX:300,minZ:-225,maxZ:225}};
  const preview=heatPlan(c,style,true,2),fine=heatPlan(c,style,false,2);
  assert.deepEqual(preview.bounds,{minX:-548,maxX:348,minZ:-273,maxZ:273});
  assert.equal(preview.options.radius,fine.options.radius);
  assert.equal(Math.round(preview.options.radius/preview.options.blocksPerPixel),5);
  assert.deepEqual(fine.bounds,c.bounds);
  assert.equal(fine.options.blocksPerPixel,.25);
  const larger=heatPlan({...c,width:5000,height:3000},style,false,3);
  const scale=c.resolution/larger.options.blocksPerPixel;
  assert.ok(Math.round(5000*scale)<=4096 && Math.round(5000*3000*scale**2)<=9e6);
  assert.equal(sameCamera(c,{...c}),true);
  assert.equal(sameCamera(c,{...c,world:"HyperionVoid"}),false);
  assert.equal(sameCamera(c,{...c,view:{...c.view,x:-101}}),false);
});

test("a slow heat preview survives a queued final pass and continued dragging",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let started=0,stopped=0;
  class SlowWorker{
    postMessage(){started++}
    terminate(){stopped++}
  }
  for(const [key,value] of Object.entries({window:globalThis,Worker:SlowWorker,OffscreenCanvas:class {}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)});
  }
  const c={world:"Paralon",width:1600,height:900,resolution:.5,view:{x:-100,z:0,zoom:25},
    bounds:{minX:-500,maxX:300,minZ:-225,maxZ:225}};
  const renderer=liveRenderer(new Float32Array([1,1]),{radius:18,colorPalette:"thermal",intensity:20},()=>{},()=>{});
  renderer.move(c);
  t.mock.timers.tick(250);
  assert.equal(started,1);
  renderer.move({...c,view:{...c.view,x:-101}});
  assert.equal(stopped,0);
  renderer.stop();
  assert.equal(stopped,1);
});

test("heat curves preserve the original default, stay monotone and map the same heat differently",()=>{
  const xy=new Float32Array([3.5,3.5,3.5,3.5,3.5,3.5]);
  const depth=-3*Math.log(.9);
  for(const curve of heatCurves){
    let previous=0;
    for(let i=0;i<=1000;i++){
      const d=i*fullHeatDepth/500;
      const level=heatLevel(d,curve);
      assert.equal(heatLevel(d),Math.round(-Math.expm1(-d)*255));
      assert.ok(Number.isInteger(level) && level>=previous && level<=255);
      previous=level;
    }
    assert.equal(heatLevel(0,curve),0);
    assert.equal(heatLevel(1e6,curve),255);
    const field=density(xy,0,0,1,1,12,12,4,20,curve);
    assert.equal(field.count,3);
    assert.equal(field.alpha(3,3),heatLevel(depth,curve));
    assert.equal(field.alpha(10,10),0);
  }
  assert.equal(heatLevel(1,"linear"),64);
  assert.equal(heatLevel(1,"sqrt"),128);
  assert.equal(heatLevel(1,"square"),16);
  assert.equal(heatLevel(1,"smoothstep"),40);
  assert.equal(heatLevel(1,"log"),Math.round(255*Math.log10(25.75)/2));
  assert.ok(heatLevel(3,"smoothstep")>heatLevel(3,"linear"));
});

test("custom curves pass through their handles without overshooting or painting empty pixels",()=>{
  assert.equal(heatInput(0),0);
  assert.equal(heatInput(fullHeatDepth/2),128);
  assert.equal(heatInput(300),255);
  for(const preset of heatCurves){
    const points=[{x:0,y:50},{x:1,y:12},{x:46,y:188},{x:98,y:188},{x:253,y:15},{x:254,y:240},{x:255,y:176}];
    const map=heatMapper({preset,points});
    assert.equal(map(0),0);
    assert.equal(map(1e-5),50);
    assert.equal(map(100),176);
    for(let i=1;i<points.length;i++){
      const {x,y}=points[i],previous=points[i-1];
      assert.equal(map(x*fullHeatDepth/255),y);
      for(let j=previous.x*16+1;j<x*16;j++){
        const out=map(j*fullHeatDepth/4080);
        assert.ok(out>=Math.min(y,previous.y) && out<=Math.max(y,previous.y));
      }
    }
    const unchanged=heatMapper({preset,points:curvePoints(preset)});
    for(let i=0;i<256;i++){
      const d=i*fullHeatDepth/255;
      assert.ok(Math.abs(unchanged(d)-heatLevel(d,preset))<=1);
    }
  }
});

test("density at the edges matches the same region cropped out of a larger raster",()=>{
  const xy=new Float32Array([-8,0,0,0,1.25,4,27,30,30,31,37,35,38,38]);
  const custom:HeatMapping={preset:"linear",points:[{x:0,y:0},{x:40,y:180},{x:255,y:245}]};
  for(const curve of [...heatCurves,custom])for(const r of [1,5,19,24,48]){
    const crop=density(xy,0,0,1,1,32,32,r,30,curve);
    const wide=density(xy,-64,-64,1,1,160,160,r,30,curve);
    for(let y=0;y<32;y++)for(let x=0;x<32;x++)assert.equal(crop.alpha(x,y),wide.alpha(x+64,y+64));
  }
});
