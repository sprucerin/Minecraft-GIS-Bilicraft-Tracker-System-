import express from "express";
import {chromium} from "playwright-core";
import {mkdtempDisposableSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import assert from "node:assert/strict";
import {createApp} from "../server/app.ts";
const dir=mkdtempDisposableSync(join(tmpdir(),"gis-heat-trial-"));
const service=createApp(dir.path);
const {store:s,app}=service;
const world="Paralon", first=Date.now()-1e8;
let http,browser,seed=109;
try{
  // Only the disposable SQLite file is seeded. Keep the viewport, geography and
  // sample distribution fixed so successive runs are comparable.
  const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const users=Array.from({length:100},(_,i)=>({name:"Bench"+i,world,x:11000,y:64,z:-5600,timestamp:first,endTime:first}));
  s.poll(users);
  s.tx(()=>{
   const q=s.sql("INSERT INTO points(name,world,x,y,z,timestamp,endTime,repeatCount,isBreak,sessionStart,ver) VALUES(?,'Paralon',?,64,?,?,?,0,0,?,1)");
   const round=t=>Math.round(t*100)/100;
   for(let k=1;k<5000;k++)for(let i=0;i<100;i++){
     const t=first+10000*k;
     const a=k*.016+.15*i;
     const x=i<60?Math.sin(a*.5)*1100+Math.cos(a*1.1)*190:Math.cos(a*.073)*9600;
     const z=i<60?Math.cos(a)*850+Math.sin(a*.65)*200:Math.sin(a*.091)*10900;
     q.run(users[i].name,round(11000+x+(rng()-.5)*140),round(-5600+z+(rng()-.5)*140),t,t,first);
   }
   s.pointCount=500000;
   s.sql("UPDATE sessions SET durationSeconds=49990").run();
   for(const p of s.all()){p.pointsCount=5000;p.lastSeen=first+49990000;s.put(p)}
   s.stopAll(false);
  });
  app.use(express.static("dist/public"));
  http=app.listen(0,"127.0.0.1");
  await once(http,"listening");
  const url="http://127.0.0.1:"+http.address().port;
  const executablePath=process.env.CHROME_PATH;
  browser=await chromium.launch({executablePath,channel:executablePath?undefined:"chrome",headless:true});
  const page=await browser.newPage({viewport:{width:2560,height:1260},deviceScaleFactor:1});
  page.setDefaultTimeout(20000);
  const p=(a,f=.5)=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length*f)];
  const med=(rows)=>Object.fromEntries(Object.keys(rows[0]).map(k=>[k,+p(rows.map(r=>r[k])).toFixed(1)]));
  const wait=ms=>page.waitForTimeout(ms);
  // Count actual heat layer replacements separately from animation frames.
  const reads=[],started=new Map();
  page.on("request",r=>{if(r.url().includes("/api/heatmap/live?"))started.set(r,performance.now())});
  const measureResponse=async request=>{
   if(!started.has(request))return;
   const query=performance.now()-started.get(request);
   if(!(await request.response())?.ok())return;
   const bytes=(await request.sizes()).responseBodySize;
   reads.push({query,bytes});
  };
  page.on("requestfinished",measureResponse);
  const requests=[],errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.url().includes("/api/heatmap/"))requests.push(r.url().slice(url.length))});
  await page.addInitScript(()=>{
   window.paints=[];
   const draw=CanvasRenderingContext2D.prototype.drawImage;
   CanvasRenderingContext2D.prototype.drawImage=function(...args){
     if(this.canvas.closest(".snapshot-heat"))window.paints.push({at:performance.now(),size:this.canvas.width});
     return draw.call(this,...args);
   };
  });
  const btn=name=>page.getByRole("button",{name,exact:true});
  const layer=page.locator(".snapshot-heat canvas:visible");
  const control=page.locator(".heatActions");
  const paints=()=>page.evaluate(()=>window.paints);
  const map=page.locator(".mapTarget:visible");
  const ready=()=>page.waitForFunction(()=>
    document.querySelector(".heatForce")?.getAttribute("aria-busy")==="false" &&
    !document.querySelector(".frameButton.is-heat")?.innerText.includes("预览") &&
    document.querySelector(".snapshot-heat canvas")?.width===document.querySelector(".mapTarget")?.clientWidth
  );
  await page.goto(url);
  await page.locator("aside:visible").getByText("世界与时间",{exact:true}).click();
  await btn("全部").click();
  const width=await map.evaluate(el=>el.clientWidth);
  await layer.waitFor();
  await ready();
  await wait(700);
  console.log("Viewport",await map.boundingBox());
  const box=await map.boundingBox();
  const x=box.x+box.width*.5,y=box.y+box.height*.52;
  async function pan(){
   await page.mouse.move(x,y);await page.mouse.down();
   const result=page.evaluate(async ()=>{
    const before=window.paints.length;
    const long=[],times=[];
    const observer=new PerformanceObserver(list=>{for(const t of list.getEntries())long.push(t.duration)});
    observer.observe({type:"longtask"});
    let start=0,last=0;
    await new Promise(resolve=>requestAnimationFrame(function tick(){
     const t=performance.now();if(!start)start=t;
     if(last)times.push(t-last);last=t;
     if(t-start<4200)requestAnimationFrame(tick);else resolve();
    }));
    observer.disconnect();
    times.sort((a,b)=>a-b);
    return {fps:+(1000*times.length/(last-start)).toFixed(1),p95:+times[Math.floor(times.length*.95)].toFixed(1),maximum:Math.round(times.at(-1)),longest:Math.max(0,...long),over50:times.filter(t=>t>=50).length,loads:window.paints.length-before};
   });
   await wait(60);
   const start=Date.now();
   while(Date.now()-start<3980){
     const t=(Date.now()-start)/3980*Math.PI*4;
     await page.mouse.move(x+Math.sin(t)*155,y+Math.sin(t*2)*28);
   }
   await page.mouse.move(x,y);
   const stopped=await page.evaluate(()=>performance.now());
   const r=await result;await page.mouse.up();
   await wait(380);
   await ready();
   const settled=(await paints()).find(p=>p.at>=stopped && p.size===width);
   return {...r,settledMs:settled?Math.round(settled.at-stopped):null};
  }
  const full=async()=>{
   const start=await page.evaluate(()=>performance.now());
   await btn("立即刷新热力图").click();
   await page.waitForFunction(([t,w])=>window.paints.some(p=>p.size===w && p.at>t),[start,width]);
   const first=(await paints()).filter(f=>f.at>start);
   const res=reads.at(-1);
   const server=(await (await fetch(url+"/api/performance")).json()).last;
   return {...res,first:first[0].at-start,total:first.at(-1).at-start,server:server?.name==="动态热力图"?server.ms:-1};
  };
  const samples=[];
  for(let i=0;i<5;i++)samples.push(await full());
  console.log("Full reload medians (ms, bytes)",med(samples));
  assert.ok(samples.every(row=>Number.isFinite(row.bytes) && row.bytes>0));
  const stationary=requests.length;
  // With half a million points, animating the OL canvas dimensions for each
  // frame would cause a burst of expensive heat renders on the same data.
  const drawer=page.locator("aside:visible .sideHandle");
  for(const expanded of [false,true]){
    await map.evaluate(el=>{
      const widths=new Set([el.clientWidth]);
      const observer=new ResizeObserver(()=>widths.add(el.clientWidth));
      observer.observe(el);
      window.slideTest={widths,observer};
    });
    await drawer.click();
    await page.locator("aside:visible:not(.sliding)").waitFor();
    await page.waitForFunction(([initial,expanded])=>{
      const target=document.querySelector(".mapTarget");
      return target.clientWidth===(expanded?initial:innerWidth) &&
        document.querySelector(".snapshot-heat canvas")?.width===target.clientWidth;
    },[width,expanded]);
    await ready();
    const sizes=await page.evaluate(()=>{
      window.slideTest.observer.disconnect();
      return [...window.slideTest.widths];
    });
    assert.equal(sizes.length,2,JSON.stringify(sizes));
    assert.equal(requests.length,stationary);
    console.log("Heat sidebar widths",sizes,"no extra heat queries");
  }
  await page.getByText("热力图外观",{exact:true}).click();
  await page.locator(".heatMapping summary").click();
  const histogram=page.locator(".curveHistogram");
  const distribution=await histogram.getAttribute("d");
  assert.ok(distribution.length>0);
  const alpha=()=>layer.evaluate(c=>{
    const data=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    let sum=0;
    for(let i=3;i<data.length;i+=4)sum+=data[i];
    return sum;
  });
  const original=await alpha(),levels={};
  async function editCurve(action){
    const start=await page.evaluate(()=>performance.now());
    await action();
    await page.waitForFunction(([t,w])=>window.paints.some(p=>p.at>t && p.size===w),[start,width]);
    assert.equal(await histogram.getAttribute("d"),distribution);
  }
  for(const [key,name] of Object.entries({linear:"线性映射",log:"对数映射",sqrt:"平方根映射",smoothstep:"S 形映射",square:"平方映射",exponential:"指数饱和"})){
    await editCurve(()=>btn(name).click());
    levels[key]=await alpha();
  }
  assert.equal(levels.exponential,original);
  assert.equal(new Set(Object.values(levels)).size,6);
  assert.ok(levels.log>levels.linear && levels.linear>levels.square);
  await editCurve(()=>btn("添加控制点").click());
  await editCurve(()=>page.locator(".curvePlot").press("Shift+ArrowDown"));
  assert.notEqual(await alpha(),original);
  await editCurve(()=>btn("恢复当前预设").click());
  assert.equal(await alpha(),original);
  assert.equal(requests.length,stationary);
  await page.locator(".heatMapping summary").click();
  await page.getByText("热力图外观",{exact:true}).click();
  console.log("Six distinct color mappings, no extra heat requests",levels);
  const overview=await pan();
  assert.ok(overview.loads>1,JSON.stringify(overview));
  console.log("Overview",overview);
  await page.mouse.move(x,box.y+box.height/2);
  for(const step of [510,510,510,510,155]){
   await page.mouse.wheel(0,-step);await wait(300);
  }
  await wait(2300);
  await ready();
  console.log("zoom",await page.locator(".pointerReadout:visible").getAttribute("data-zoom"));
  const dense=await pan();
  assert.ok(dense.loads>1,JSON.stringify(dense));
  console.log("Dense",dense);
  assert.equal(requests.length,stationary);
  await btn("暂停自动更新").click();
  const frozen=await pan();
  console.log("frozen",frozen);
  assert.equal(frozen.loads,0);
  await btn("7 天").click();await wait(360);
  assert.equal(requests.length,stationary);
  await btn("立即刷新热力图").click();
  await ready();
  await wait(150);
  assert.equal(requests.length,stationary+1);
  assert.ok(requests.at(-1).includes("timeRange=7d"));
  await btn("恢复自动更新").click();
  await page.getByTitle("重置视图").first().click();await wait(650);
  assert.equal(requests.length,stationary+1);
  await ready();
  // New positions should produce a delta instead of a second full download.
  const tick=Date.now();
  const sync=page.waitForResponse(r=>r.url().includes("heatmap/live?")&&r.url().includes("since="));
  s.poll(users.slice(0,20).map((u,i)=>({...u,timestamp:tick,endTime:tick,x:8000+20*i,z:-6500})));
  await btn("刷新状态").click();
  await sync;
  await wait(850);await ready();
  assert.ok(reads.at(-1).bytes<4096);
  console.log("delta",reads.at(-1));
  // Later reloads deliberately interrupt worker requests. Stop collecting
  // byte sizes after the last performance assertion.
  page.off("requestfinished",measureResponse);
  assert.equal(requests.length,stationary+2);
  assert.deepEqual(errors,[]);

  // A selected export has its own bounds and does not replace the live layer.
  const from=await paints();
  await page.getByTitle("框选区域").first().click();
  await page.mouse.move(x-15,y-15);
  await page.mouse.down();
  await page.mouse.move(x+15,y+15,{steps:10});
  await page.mouse.up();
  await btn("导出选区图片").click();
  const download=page.waitForEvent("download");
  await btn("生成并下载").click();
  const file=await download;
  const bytes=readFileSync(await file.path());
  assert.equal(bytes.toString("ascii",1,4),"PNG");
  assert.ok(requests.some(r=>r.includes("/heatmap/view?")));
  assert.equal((await paints()).length,from.length);
  console.log("Export",file.suggestedFilename(),bytes.length);
  const prior=requests.length;
  await btn("系统设置").click();
  await wait(300);
  await btn("热力图").click();
  await wait(900);await ready();
  assert.equal(requests.length,prior);
  // Verify recovery even when the new feed is unavailable on reload.
  const block="**/api/heatmap/live?*";
  await page.context().route(block,r=>r.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"测试暂时断开"})}));
  await page.reload();
  await control.getByText("保留上次结果").waitFor();
  await layer.waitFor();
  assert.ok((await paints()).some(p=>p.size===width));
  await btn("暂停自动更新").click();
  await btn("立即刷新热力图").click();
  await control.getByText("保留上次结果").waitFor();
  await page.context().unrouteAll();
  const recovered=page.waitForResponse(r=>r.url().includes("/api/heatmap/live?") && r.ok());
  await btn("立即刷新热力图").click();
  await recovered;
  await ready();
  assert.equal(await btn("恢复自动更新").getAttribute("aria-pressed"),"true");
  assert.ok((await paints()).length>=2);
  console.log("Page reuse, offline snapshot and frozen retry verified");
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  if(http){http.close();http.closeAllConnections()}
  service.close();
  dir.remove();
}
