// Opt-in integration test. Serve the built UI on an ephemeral port with a new
// database and fresh browser context. Never opens the application's data path.
import {chromium} from "playwright-core";
import express from "express";
import {mkdtempDisposableSync,readFileSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import assert from "node:assert/strict";
import {createApp} from "../server/app.ts";
import {settings} from "../server/validation.ts";
import {railwayTileOrigin} from "../src/mapSource.ts";

const {DYNMAP_URL:targetUrl, RAILWAY_URL:railwayUrl, CHROME_PATH:executablePath} = process.env;
assert.ok(targetUrl && railwayUrl,"Set DYNMAP_URL and RAILWAY_URL to run the real-source benchmark");
const dir=mkdtempDisposableSync(join(tmpdir(),"tracker-map-test-"));
const service=createApp(dir.path);
const {store,poller,app}=service;
app.use(express.static("dist/public"));
const http=app.listen(0,"127.0.0.1");
await once(http,"listening");
const url="http://127.0.0.1:"+http.address().port;
let browser,page;
try {
  store.configure(settings({targetUrl,railwayUrl,autoTrack:false}));
  await poller.run();
  poller.cancel();
  console.log("Temporary database, sampled observations",store.pointCount);
  browser=await chromium.launch({executablePath,channel:executablePath?undefined:"chrome",headless:true});
  page=await browser.newPage({timezoneId:"Europe/Berlin",viewport:{width:1366,height:850},deviceScaleFactor:1});
  page.setDefaultTimeout(25000);
  const errors=[],pending=new Set();
  let requests=0,direct=0,native=0,heat=0,last=0,live=0;
  const responses=[];
  const isTile=u=>u.startsWith(url+"/api/tiles/") || u.startsWith(railwayTileOrigin+"/");
  page.on("response",r=>{
    const path=new URL(r.url()).pathname;
    if(isTile(r.url()))responses.push({path,status:r.status(),proxy:r.url().startsWith(url+"/")});
    if(path==="/api/heatmap/live")live++;
  });
  page.on("pageerror",e=>{errors.push(e.message);console.error("Page error",e.message)});
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if(isTile(r.url())){
      requests++;
      if(r.url().startsWith(railwayTileOrigin+"/"))direct++;
      else if(path.split("/")[4]==="0")native++;
      pending.add(r);
      last=Date.now();
    }
    if(path==="/api/heatmap/live")heat++;
  });
  const done=r=>{if(pending.delete(r))last=Date.now()};
  page.on("requestfinished",done);
  page.on("requestfailed",done);
  const metric=async()=> (await (await fetch(url+"/api/performance")).json()).tiles;
  const idle=async()=>{
    const start=Date.now();
    do {
      await page.waitForTimeout(100);
      if(Date.now()-start>60000)throw Error("Waiting for tiles: "+pending.size);
    }while(pending.size || Date.now()-last<350 || Date.now()-start<550);
    return last-start;
  };
  const button=(name)=>page.getByRole("button",{name,exact:true});
  const snapshot=page.locator(".frameButton.is-heat[title^='数据时间 ']:visible").filter({hasNotText:"动态预览"});
  const help=async label=>{
    const trigger=button(label+"说明");
    const note=page.locator(".helpNote:popover-open");
    await trigger.hover();
    assert.equal(await note.count(),0);
    await trigger.click();
    await note.waitFor();
    assert.ok((await note.innerText()).length>10);
    await page.keyboard.press("Escape");
    await note.waitFor({state:"hidden"});
  };
  async function checkWorldOutline(){
    // Measure rendered pixels, including stroke width, at the reset view.
    await page.waitForFunction(()=>{
      const canvas=document.querySelector(".snapshot-boundary canvas");
      if(!canvas)return false;
      const {width:w,height:h}=canvas;
      const pixels=canvas.getContext("2d").getImageData(0,0,w,h).data;
      let left=w,right=0,top=h,bottom=0;
      for(let i=3;i<pixels.length;i+=4)if(pixels[i]>40){
        const x=(i>>2)%w,y=Math.floor((i>>2)/w);
        left=Math.min(left,x);right=Math.max(right,x);
        top=Math.min(top,y);bottom=Math.max(bottom,y);
      }
      const height=h*.88,width=height*20000/22400;
      return Math.abs(left-(w-width)/2)<2 && Math.abs(right-(w+width)/2)<2 &&
        Math.abs(top-(h-height)/2)<2 && Math.abs(bottom-(h+height)/2)<2;
    },undefined,{timeout:3500});
  }
  const map=page.locator(".mapTarget:visible");
  const tiles=page.locator(".live-base:visible canvas");
  async function checkPixels() {
    const count=await tiles.first().evaluate(canvas=>{
      const ctx=canvas.getContext("2d");
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let count=0;
      for(let i=3;i<pixels.length;i+=64)if(pixels[i])count++;
      return count;
    });
    assert.ok(count>0,"visible map contains painted tile pixels");
  }
  const start=Date.now();
  await page.goto(url);
  assert.equal(await page.title(),"Minecraft GIS");
  await page.locator(".brand img").evaluate(img=>img.decode());
  assert.equal(await page.getByLabel("侧栏搜索").count(),0);
  await page.getByRole("searchbox",{name:"地图搜索"}).waitFor();
  await tiles.first().waitFor();
  if(!responses.some(r=>r.status===200))await page.waitForResponse(r=>isTile(r.url()) && r.status()===200,{timeout:10000}).catch(()=>{});
  await idle();
  assert.ok(requests>0);
  await checkPixels();
  console.log("Overview",{ms:last-start,requests,direct,cache:await metric()});
  const sidebar=page.locator("aside:visible");
  assert.equal(await sidebar.locator(".sideContent > details[open]").count(),0);
  for(const name of ["世界与时间","地图图层","在线玩家"])await sidebar.locator(".sideContent > details > summary").filter({hasText:name}).click();
  const checkboxes=sidebar.getByRole("checkbox");
  const readLayerToggles=()=>checkboxes.evaluateAll(list=>list.map(el=>[el.labels[0].innerText,el.checked]));
  const initial=await readLayerToggles();
  assert.deepEqual(initial.map(v=>v[0]),["允许铁路底图直连","坐标网格","在线玩家雷达","地标与星门","铁路与站名"]);
  await help("地图图层");
  for(const [name] of initial)await help(name);
  assert.deepEqual(await readLayerToggles(),initial);
  const appearance=sidebar.locator("summary").filter({hasText:"热力图外观"});
  await appearance.click();
  await sidebar.locator(".heatMapping summary").click();
  await help("热力映射方式");
  await sidebar.locator(".heatMapping summary").click();
  await help("扩散半径");
  await help("热力强度");
  await appearance.click();
  console.log("Click-only sidebar notes and independent controls verified");
  const network=page.waitForResponse(r=>r.url().endsWith("/api/railway/geojson"));
  await sidebar.getByRole("checkbox",{name:"铁路与站名"}).click();
  await button("铁路线路").waitFor();
  await button("铁路线路").click();
  const routes=page.locator(".railList button");
  await routes.first().waitFor();
  console.log("Selectable lines",await routes.count());
  const logo=page.locator(".railList .systemLogo img").first();
  await logo.scrollIntoViewIfNeeded();
  await logo.evaluate(el=>el.decode());
  assert.ok(await logo.evaluate(el=>el.naturalWidth>0));
  assert.equal(await page.locator(".railList .lineSwatch").count(),await routes.count());
  assert.equal(await page.locator(".railInfo").getByRole("checkbox").count(),0);
  await button("关闭铁路详情").click();
  const toggle=(label)=>page.getByRole("checkbox",{name:label,exact:true});
  const markers=page.waitForResponse(r=>r.url().includes("/api/markers?"));
  await toggle("地标与星门").click();
  const markerSet=await (await markers).json();
  assert.ok(markerSet.markers.length>0);
  for(const name of ["星门","地标"]){
    await toggle(name).click();
    assert.equal(await toggle(name).isChecked(),false);
    await toggle(name).click();
  }
  await toggle("地标与星门").click();
  const hasHeat=store.counts().total>0;
  async function autoHeat(action,range){
    const count=heat;
    const job=page.waitForResponse(r=>r.url().includes("/api/heatmap/live?") && r.ok());
    await action();
    const response=await job;
    const query=new URL(response.url()).searchParams;
    assert.equal(query.get("timeRange"),range);
    await page.locator('.heatForce[aria-busy="false"]').waitFor();
    await snapshot.waitFor();
    assert.equal(heat,count+1);
  }
  if(hasHeat) {
    await snapshot.waitFor();
    await checkWorldOutline();
    assert.equal(heat,1);
  }
  const box=await map.boundingBox();
  const x=box.x+box.width*.55,y=box.y+box.height*.52;
  async function drag(){
    await page.mouse.move(x,y);
    await page.mouse.down();
    const result=await page.evaluate(async()=>{
      const deltas=[];
      let start=0,last=0;
      const map=document.querySelector("main section:not([hidden]) .ol-viewport");
      const rect=map.getBoundingClientRect();
      // Real mouse input is supplied concurrently by the driver.
      await new Promise(resolve=>requestAnimationFrame(function tick(t){
        if(!start)start=t;
        if(last)deltas.push(t-last);
        last=t;
        if(t-start<2500)requestAnimationFrame(tick);else resolve();
      }));
      deltas.sort((a,b)=>a-b);
      return {viewport:[rect.width,rect.height],frames:deltas.length,fps:Math.round(1000*deltas.length/(last-start)),
        p95ms:+deltas[Math.floor(deltas.length*.95)].toFixed(1),over50:deltas.filter(t=>t>50).length};
    });
    await page.mouse.up();
    return result;
  }
  async function measure(){
    const sample=drag();
    await page.waitForTimeout(55);
    const begin=Date.now();
    while(Date.now()-begin<2410){
      const t=(Date.now()-begin)/2400*Math.PI*4;
      await page.mouse.move(x+Math.sin(t)*165,y+Math.sin(t*2)*55);
    }
    return sample;
  }
  console.log("Overview drag with railway",await measure());
  assert.equal(heat,hasHeat?1:0);
  // Inspect grid labels before pointer-up, while the interaction is still active.
  await page.evaluate(()=>{
    const p=CanvasRenderingContext2D.prototype, draw=p.fillText;
    const labels=new Set();
    p.fillText=function(text,...args){
      if(/^X -?\d/.test(text))labels.add(text);
      return draw.call(this,text,...args);
    };
    window.readGrid=(done=false)=>{
      if(done)p.fillText=draw;
      const result=[...labels];labels.clear();return result;
    };
  });
  await page.mouse.move(box.x+box.width*.15,y);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.25,y,{steps:5});
  await page.waitForTimeout(120);
  const oldGrid=await page.evaluate(()=>window.readGrid());
  await page.mouse.move(box.x+box.width*.9,y,{steps:14});
  await page.waitForTimeout(120);
  const newGrid=await page.evaluate(()=>window.readGrid(true));
  await page.mouse.up();
  console.log("New grid labels while dragging",newGrid.filter(v=>!oldGrid.includes(v)).length);
  assert.ok(oldGrid.length && newGrid.some(v=>!oldGrid.includes(v)));
  const home=()=>page.getByTitle("重置视图").first().click();
  if(hasHeat) {
    await autoHeat(()=>button("7 天").click(),"7d");
    await home();
    await checkWorldOutline();
    assert.equal(heat,2);
    await autoHeat(()=>button("24 小时").click(),"24h");
    await checkWorldOutline();
    console.log("Range loads (home reuses coordinates)",heat-1);
  } else await home();
  const search=page.getByRole("searchbox",{name:"地图搜索"});
  const stations=(await (await network).json()).features.filter(f=>f.properties?.type==="station" && f.properties.world==="Paralon");
  const target=stations.find(s=>s.properties.name===process.env.STATION_NAME)??stations[0];
  assert.ok(target,"a live station is needed for the pick test");
  const [sx,sz]=target.geometry.coordinates;
  await search.fill(sx+" "+sz);
  await search.press("Enter");
  await page.waitForTimeout(500);
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await button("定位车站").waitFor();
  await button("关闭铁路详情").click();
  await search.fill(target.properties.name);
  await search.press("Enter");
  await button("定位车站").waitFor();
  assert.ok(await routes.count()>0);
  assert.match(await page.locator(".serviceCount").innerText(),/条线路 · \d+ 个铁路系统/);
  const lineNames=await routes.locator(".lineName").allTextContents();
  assert.deepEqual(lineNames,lineNames.slice().sort(new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"}).compare));
  await routes.first().click();
  await button("查看整条线路").waitFor();
  await button("关闭铁路详情").click();
  await search.fill(process.env.TEST_COORDS || "10429 -5697");
  await search.press("Enter");
  await page.waitForTimeout(470);
  await page.mouse.move(x,y);
  for(let i=0;i<3;i++){await page.mouse.wheel(0,-420);await page.waitForTimeout(420)}
  await idle();
  assert.ok(native>0,"native tiles should be visible");
  await checkPixels();
  console.log("Native zoom",{native,requests,cache:await metric()});
  console.log("Native drag with railway",await measure());
  await idle();
  assert.equal(heat,hasHeat?3:0);
  if(hasHeat){
    await page.getByTitle("框选区域").first().click();
    await page.mouse.move(x-100,y-70);
    await page.mouse.down();
    await page.mouse.move(x+100,y+70,{steps:10});
    await page.mouse.up();
    const area=page.waitForResponse(r=>r.url().includes("/api/heatmap/area?"));
    await button("区域统计").click();
    const work=await (await area).json();
    assert.ok(work.workMs>=0 && Array.isArray(work.players));
    await page.locator(".areaWork strong").filter({hasText:"秒"}).waitFor();
    await help("区域累计在线时长");
    assert.ok(await page.getByRole("dialog",{name:"区域统计"}).isVisible());
    await button("关闭").click();
    await button("导出选区图片").click();
    const download=page.waitForEvent("download");
    await button("生成并下载").click();
    const file=await download;
    const bytes=readFileSync(await file.path());
    assert.equal(bytes.toString("ascii",1,4),"PNG");
    console.log("Selected export",file.suggestedFilename(),bytes.length);
  }
  const before=heat;
  assert.equal(live,heat);
  const hot=Date.now();
  await page.reload();
  if(hasHeat)await snapshot.waitFor();
  await tiles.first().waitFor();
  await idle();
  await checkPixels();
  console.log("Warm reload ms to last tile",last-hot);
  const world=page.locator("main section:not([hidden]) aside select").first();
  const firstVoid=responses.length;
  await world.selectOption("HyperionVoid");
  await page.waitForTimeout(700);
  await idle();
  await checkPixels();
  if(hasHeat)await snapshot.waitFor();
  assert.equal(heat,before+(hasHeat?2:0));
  await page.getByTitle("缩小").first().click();
  await page.waitForTimeout(400);
  await idle();
  await checkPixels();
  const cells=responses.slice(firstVoid);
  const gaps=cells.filter(r=>r.status===204 || r.status===404);
  const overview=cells.filter(r=>r.path.endsWith("/6/131/128") || r.path.endsWith("/6/3/0") || r.path.endsWith("/5/6/0"));
  console.log("HyperionVoid missing and fallback",gaps.length,overview);
  assert.ok(cells.some(r=>r.status===200));
  await button("轨迹回放").click();
  const headers=sidebar.locator(".sideContent > details > summary");
  const sections=await headers.evaluateAll(items=>items.map(h=>h.firstChild.nextSibling.textContent.trim()));
  assert.deepEqual(sections,["世界与时间","回放玩家","地图图层","轨迹显示"]);
  for(const header of await headers.all()){
    assert.equal(await header.evaluate(el=>el.parentElement.open),false);
    await header.click();
    assert.equal(await header.evaluate(el=>el.parentElement.open),true);
  }
  const picker=sidebar.locator(".playerPicker");
  assert.equal(await picker.locator("select").count(),1);
  assert.equal(await picker.getByRole("searchbox").count(),1);
  const names=store.all().filter(p=>p.pointsCount>0).slice(0,5).map(p=>p.name);
  if(names.length>=2){
    const select=picker.getByLabel("选择玩家");
    await button("按海拔").click();
    for(const name of names){
      await picker.getByRole("searchbox").fill(name);
      await select.selectOption(name);
    }
    const labels=page.locator(".laneLabels span");
    await labels.nth(names.length-1).waitFor();
    assert.deepEqual(await labels.allTextContents(),names);
    assert.equal(await picker.locator(".rosterPlayer .avatar").count(),names.length);
    assert.equal(await sidebar.locator(".trackModes:visible").count(),0);
    const colors=loc=>loc.evaluateAll(items=>items.map(el=>getComputedStyle(el).color));
    const swatches=await colors(picker.locator(".rosterPlayer"));
    assert.deepEqual(await colors(labels),swatches);
    assert.equal(new Set(swatches).size,names.length);
    const exported=page.waitForEvent("download");
    await button("导出 GPX").click();
    const xml=readFileSync(await (await exported).path(),"utf8");
    const world=await sidebar.getByLabel("世界",{exact:true}).inputValue();
    const count=store.all().filter(p=>names.includes(p.name)&&p.currentWorld===world).length;
    assert.equal(xml.match(/<trk>/g)?.length,count);
    for(const [i,name] of names.slice(0,-1).entries()){
      await button("移除 "+name).click();
      if(names.length-i>2){
        await labels.nth(names.length-i-2).waitFor();
        assert.deepEqual(await colors(labels),swatches.slice(i+1));
      }
    }
    await sidebar.locator(".trackLegend").waitFor();
    assert.equal(await button("按海拔").getAttribute("aria-pressed"),"true");
    assert.equal(await labels.count(),0);
    console.log("Collapsible replay groups, roster, lane colours and GPX verified",names.length);
  }
  await help("地图图层");
  await tiles.first().waitFor();
  await button("热力图").click();
  await world.selectOption("Paralon");
  if(hasHeat)await snapshot.waitFor();
  await idle();
  assert.equal(heat,before+(hasHeat?3:0));
  assert.deepEqual(errors,[]);
  await button("系统设置").click();
  assert.ok(await toggle("自动获取时区").isChecked());
  assert.equal(await page.locator(".zoneName").innerText(),"Europe/Berlin");
  await toggle("自动获取时区").click();
  await page.getByLabel("手动选择时区").selectOption("Asia/Shanghai");
  assert.match(await page.locator(".displayZone output").innerText(),/UTC\+08:00/);
  const statsReq=hasHeat && page.waitForRequest(r=>r.url().includes("/api/statistics/activity?"));
  await button("玩家统计").click();
  if(hasHeat){
    assert.equal(new URL((await statsReq).url()).searchParams.get("timeZone"),"Asia/Shanghai");
    await help("每日累计在线时长");
    await button("玩家列表").click();
    await page.locator(".playersTable .link").first().click();
    await help("上线时段");
    await button("关闭").click();
  }
  await page.reload();
  await page.locator(".group .zone:visible").filter({hasText:"Asia/Shanghai"}).waitFor();
  console.log("New brand, map search, area stats and saved display zone verified");
  if (hasHeat) {
    const point=store.sql("SELECT * FROM points WHERE world IN ('Paralon','HyperionVoid') ORDER BY id DESC LIMIT 1").get();
    if(point){
      const beforeRows=store.sql("SELECT * FROM points ORDER BY id").all();
      await button("系统设置").click();
      await button("异常位置告警").click();
      const world=String(point.world);
      await page.locator(".limitWorld .toggle").filter({hasText:world}).click();
      const edge=Number(point.x)+10;
      await page.getByLabel(world+" X 最小值").fill(String(edge));
      await page.getByLabel(world+" X 最大值").fill(String(edge+20));
      await button("保存告警范围").click();
      const alert=page.locator(".alertTable tbody tr").first();
      await alert.waitFor();
      assert.equal(await alert.locator("td").first().innerText(),point.name);
      const eventTime=await alert.locator("td").nth(1).innerText();
      assert.match(eventTime,/UTC\+08:00/);
      await alert.getByRole("button",{name:"回放",exact:true}).click();
      await page.locator(".locationPulse").waitFor();
      assert.equal(await page.locator(".playerStrip b").first().innerText(),eventTime);
      assert.equal(await sidebar.locator(".rosterPlayer b").innerText(),point.name);
      assert.ok((await page.locator(".playerStrip").innerText()).includes(world));
      assert.deepEqual(store.sql("SELECT * FROM points ORDER BY id").all(),beforeRows);
      await button("系统设置").click();
      await alert.waitFor();
      assert.equal(await page.getByLabel(world+" X 最小值").inputValue(),String(edge));
      console.log("Position alert, replay instant and unchanged records verified");
      await alert.getByRole("button",{name:"删除此点"}).click();
      await alert.getByRole("button",{name:"确认删除"}).waitFor();
      await page.waitForTimeout(4250);
      assert.equal(store.pointCount,beforeRows.length);
      await button("取消删除").click();
      assert.deepEqual(store.sql("SELECT * FROM points ORDER BY id").all(),beforeRows);
      const deletion=page.waitForResponse(r=>r.request().method()==="DELETE" && r.url().endsWith("/api/position-alerts/"+point.id));
      await alert.getByRole("button",{name:"删除此点"}).click();
      assert.equal(store.pointCount,beforeRows.length);
      await alert.getByRole("button",{name:"确认删除"}).click();
      const confirmation=await (await deletion).json();
      assert.equal(confirmation.deleted,point.id);
      assert.equal(existsSync(join(dir.path,"backups")),false);
      assert.deepEqual(store.sql("SELECT * FROM points ORDER BY id").all(),beforeRows.filter(p=>p.id!==point.id));
      console.log("Deletion cancellation, second-click confirmation and single-row removal without backup verified");
      await button("常规设置").click();
      await toggle("自动获取时区").click();
      assert.equal(await page.locator(".zoneName").innerText(),"Europe/Berlin");
    }
  }
  assert.equal(heat,before+(hasHeat?3:0));
  assert.deepEqual(errors,[]);
  const sample=responses.find(r=>r.proxy && r.status===200);
  if(sample){
    const lastCache=await metric();
    const r=await fetch(url+sample.path);
    await r.arrayBuffer();
    const after=await metric();
    assert.ok(after.hits>lastCache.hits && after.bytes<=after.limit);
  }
  console.log("Reload and page/world changes",{automaticHeatQueries:heat-before,errors,cache:await metric()});
} catch(error) {
  console.error("Visible alert",await page?.locator(".toast,dialog .warning").allTextContents());
  throw error;
} finally {
  await browser?.close();
  http.close();
  http.closeAllConnections();
  service.close();
  dir.remove();
}
