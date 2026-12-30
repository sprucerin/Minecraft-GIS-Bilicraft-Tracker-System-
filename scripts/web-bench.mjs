// Run after npm run build. A single temporary database serves both interfaces.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { chromium } from "playwright-core";
import { ALL_FORMATS, BufferSource, Input, EncodedPacketSink } from "mediabunny";
import { createApp } from "../server/app.ts";
import { railwayProvider } from "../server/tiles.ts";
import { railwayTileOrigin } from "../src/mapSource.ts";
import { adminAccess } from "../server/web/admin.ts";
import pkg from "../package.json" with { type: "json" };

const hidden = /系统设置|采集设置|标注这段|标注这次传送|传送识别|传送分析|模型训练|传送过滤|SHAP 贡献|模型解释|速度突变|删除记录|删除该玩家全部历史记录|停止采集并清除历史记录|黑名单|导入 JSON|导入并替换数据|导出 GPX|备份|database\/import|export\/csv|learning\/|application\/gpx/;
for (const name of readdirSync("dist/visitor/assets").filter(name => name.endsWith(".js"))) {
  const found = readFileSync(join("dist/visitor/assets", name), "utf8").match(hidden);
  assert.ok(!found, name + " includes " + found?.[0]);
}
const temp = mkdtempDisposableSync(join(tmpdir(), "gis-web-browser-"));
const service = createApp(temp.path);
const servers = [];
async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

let browser;
try {
  const visitor = await serve(service.visitor());
  const entry=await fetch(visitor);
  assert.equal(entry.headers.get("cache-control"),"no-cache");
  const script=(await entry.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(script);
  assert.match((await fetch(visitor+script)).headers.get("cache-control"),/private, max-age=31536000, immutable/);
  assert.equal((await fetch(visitor+"/api/public/status")).headers.get("cache-control"),"no-store");
  const access = adminAccess();
  const admin = await serve(express().use(access.check, service.app, express.static("dist/public")));
  for (const path of ["/", "/api/status", "/api/database/export", "/api/learning"]) {
    assert.equal((await fetch(admin + path)).status, 401);
  }
  const executablePath = process.env.CHROME_PATH;
  browser = await chromium.launch({ executablePath, channel: executablePath ? undefined : "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 },timezoneId:"Asia/Kathmandu" });
  async function expand(client,...groups){
    for(const title of groups){
      const summary=client.locator("aside:visible .sideContent > details > summary").filter({hasText:title});
      if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
    }
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  // Sample names and avatar requests stay local.
  await page.route("https://**", route => route.abort());
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => {
    if (r.url().startsWith(visitor + "/api/") && !r.ok()) errors.push(r.status() + " " + r.url());
    if (r.url().startsWith(visitor + "/api/") && /threshold=|sensitivity=|learning\//.test(r.url())) errors.push(r.url());
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const nav = page.locator("nav button");
  const modal = page.getByRole("dialog");
  async function checkVisitor() {
    assert.deepEqual(await nav.allTextContents(), ["热力图", "轨迹回放", "玩家统计"]);
    assert.doesNotMatch(await page.locator("body").textContent(), hidden);
    assert.equal(await page.locator('input[type="file"]').count(), 0);
  }
  async function download(buttonName) {
    const pending = page.waitForEvent("download", { timeout: 45000 });
    await button(buttonName).click();
    const file = await pending;
    const bytes = readFileSync(await file.path());
    console.log(file.suggestedFilename(), bytes.length, "bytes");
    return bytes;
  }
  await page.goto(visitor);
  await button("热力图").waitFor();
  assert.equal(await page.locator(".brand small").innerText(), "v" + pkg.version);
  await checkVisitor();
  const first = Date.now() - 180000;
  for (let i = 0; i < 10; i++) {
    const timestamp = first + i * 10000;
    service.store.poll(["SampleA", "SampleB"].map((name, j) => ({
      name, world: "Paralon", x: (i === 1 ? 16000 : 6000) + i * 24 + j * 40, y: 64, z: -5600 + i * i,
      timestamp, endTime: timestamp, uuid: "00000000-0000-4000-8000-00000000000" + j
    })));
  }
  const revision = service.store.revision;
  await button("刷新状态").click();
  await page.locator(".snapshot-heat canvas:visible").waitFor();
  await page.getByText("热力图外观",{exact:true}).click();
  const panel=page.locator(".heatMapping");
  await panel.locator("summary").click();
  const png=async ()=>{
    await button("导出图片").click();
    await modal.getByLabel("地图精度（米/像素）").fill("32");
    const bytes=await download("生成并下载");
    assert.equal(bytes.toString("ascii",1,4),"PNG");
    return bytes;
  };
  await button("线性映射").click();
  const linear=await png();
  const plot=panel.locator(".curvePlot"),curveInput=panel.getByLabel("输入",{exact:true}),output=panel.getByLabel("输出",{exact:true});
  await plot.scrollIntoViewIfNeeded();
  const b=await plot.boundingBox();
  await page.mouse.click(b.x+b.width*.36,b.y+b.height*.48);
  assert.equal(await plot.locator("circle").count(),3);
  const from=await output.inputValue();
  await page.mouse.down();
  await page.mouse.move(b.x+b.width*.44,b.y+b.height*.23,{steps:10});
  await page.mouse.up();
  assert.ok(+await output.inputValue()>+from);
  await button("撤销曲线调整").click();
  assert.equal(await output.inputValue(),from);
  await curveInput.fill("20");await curveInput.press("Enter");
  await output.fill("215");await output.press("Enter");
  await plot.press("ArrowUp");
  assert.equal(await curveInput.inputValue(),"20");
  assert.equal(await output.inputValue(),"216");
  assert.ok(!linear.equals(await png()));
  await button("删除控制点").click();
  assert.equal(await button("线性映射").getAttribute("aria-pressed"),"true");
  await button("添加控制点").click();
  await button("恢复当前预设").click();
  assert.equal(await plot.locator("circle").count(),2);
  await panel.locator("summary").click();
  await page.getByText("热力图外观",{exact:true}).click();
  await expand(page,"在线玩家");
  await button("查看 SampleA 的轨迹").click();
  await expand(page,"回放玩家","轨迹显示");
  assert.equal(await page.getByLabel("镜头跟随").inputValue(),"SampleA");
  await page.getByLabel("选择玩家").selectOption("SampleB");
  await page.locator('input[aria-label="时长"]:enabled').fill("1");
  await checkVisitor();
  const sensitivity = page.getByRole("slider", { name: "传送识别灵敏度", exact: true });
  assert.equal(await sensitivity.count(),0);
  const second = await context.newPage();
  await second.route("https://**", route => route.abort());
  await second.goto(visitor);
  await second.getByRole("button", { name: "轨迹回放", exact: true }).click();
  await expand(second,"回放玩家","轨迹显示");
  assert.equal(await second.getByRole("slider", { name: "传送识别灵敏度", exact: true }).count(),0);
  const reused=second.waitForResponse(r=>r.url().includes("/api/players/SampleA?"));
  await second.getByLabel("选择玩家").selectOption("SampleA");
  const replay=await reused;
  assert.ok(new URL(replay.url()).searchParams.has("cursor"));
  assert.ok((await replay.json()).patchFrom);
  await second.locator('input[aria-label="时长"]:enabled').waitFor();
  assert.equal(await second.getByLabel("镜头跟随").inputValue(),"SampleA");
  const mapTarget=second.locator(".playArea .mapTarget");
  await mapTarget.hover();
  const center=(await second.locator(".playArea .pointerReadout").innerText()).match(/X (-?\d+)\s+Z (-?\d+)/);
  assert.ok(center && Math.hypot(+center[1]-6216,+center[2]+5519)<60,"selected player should be in the map center: "+center);
  const viewport=await mapTarget.boundingBox();
  await second.mouse.down();
  await second.mouse.move(viewport.x+viewport.width/2+85,viewport.y+viewport.height/2,{steps:5});
  await second.mouse.up();
  assert.equal(await second.getByLabel("镜头跟随").inputValue(),"");
  await second.getByLabel("镜头跟随").selectOption("SampleA");
  await second.getByLabel("镜头跟随").selectOption("");
  await second.getByRole("button",{name:"速度图"}).click();
  await second.getByRole("button",{name:"海拔图"}).click();
  assert.equal(await second.getByLabel("镜头跟随").inputValue(),"");
  const graph=second.locator(".profilePlot canvas");
  await graph.hover();
  assert.match(await second.locator(".profileReadout").innerText(),/UTC[\s\S]*速度[\s\S]*米\/秒[\s\S]*海拔 64 米/);
  await second.getByLabel("选择玩家").selectOption("SampleB");
  await second.getByLabel("曲线玩家").selectOption("SampleB");
  await second.getByLabel("SampleB 的回放曲线").waitFor();
  for(const width of [1440,390]){
    await second.setViewportSize({width,height:844});
    await second.waitForFunction(()=>{
      const a=document.querySelector(".profilePlot").getBoundingClientRect();
      const b=document.querySelector(".timeCanvas").getBoundingClientRect();
      return a.width>80 && Math.abs(a.x-b.x)<1 && Math.abs(a.width-b.width)<1 && a.right<=innerWidth;
    });
  }
  await second.close();
  await page.getByLabel("显示传送连线").check();
  const details = page.getByRole("region", { name: "传送详情" });
  await page.locator(".playArea .mapTarget").click();
  await details.getByText("附近传送 1 / 4").waitFor();
  assert.equal(await details.locator(".jumpEnd").count(), 2);
  assert.equal(await page.locator(".jumpPin").count(), 2);
  assert.equal(await details.locator(".scoreGroup").count(), 0);
  assert.match(await details.textContent(), /速度与突变/);
  assert.match(await details.textContent(), /判定阈值 60 分/);
  await button("下一条传送").click();
  await details.getByText("附近传送 2 / 4").waitFor();
  await button("上一条传送").click();
  await details.getByText("附近传送 1 / 4").waitFor();
  await checkVisitor();
  await button("关闭传送详情").click();
  await button("导出视频").click();
  await modal.getByLabel("分辨率").selectOption("720");
  await modal.getByLabel("帧率").selectOption("15");
  const video = await download("开始导出");
  const input = new Input({ source: new BufferSource(video), formats: ALL_FORMATS });
  assert.equal((await input.getPrimaryVideoTrack()).displayHeight, 720);
  assert.ok(Math.abs((await input.computeDuration()) - 1) < 0.1);
  input.dispose();
  await page.clock.install();
  await button("玩家统计").click();
  const presence=page.locator(".trend.presence");
  await presence.locator(".plot").waitFor();
  assert.equal(await presence.locator("svg > path[stroke]").count(),2);
  await presence.locator(".dayBoundaries path[stroke-dasharray]").waitFor({state:"attached"});
  assert.equal(await page.locator(".statsRange .zone").innerText(),await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone));
  assert.ok((await presence.locator(".axis span").allTextContents()).every(t=>/^\d\d(-\d\d|:00)$/.test(t)));
  assert.match(await presence.locator(".chartReadout").innerText(),/在线 2 人[\s\S]*活跃 2 人[\s\S]*挂机 0 人/);
  assert.deepEqual(await page.locator(".statsTabs button").allTextContents(),["全服统计","玩家列表","铁路统计","传送统计"]);
  assert.equal(await page.locator(".boards .board").count(),4);
  assert.equal(await page.locator(".playersTable").count(),0);
  await button("传送统计").click();
  await page.locator(".recentTravel table").waitFor();
  assert.equal(await page.locator(".recentTravel tbody tr").count(),4);
  await page.getByText(/暂无传送网络/).waitFor();
  assert.equal(await page.locator(".networkPlot canvas").count(),0);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.locator(".statsPage").evaluate(n=>n.scrollWidth<=n.clientWidth));
  await page.setViewportSize({width:1440,height:900});
  await button("按位移").click();
  assert.match(await page.locator(".travelRanking").first().innerText(),/速度与突变/);
  await button("铁路统计").click();
  await page.getByText("所选时段没有乘车记录").waitFor();
  await checkVisitor();
  await button("玩家列表").click();
  await page.locator(".playersTable button.link").filter({ hasText: "SampleA" }).click();
  await button("回放轨迹").waitFor();
  assert.equal(await page.getByLabel("玩家排序").inputValue(),"status");
  assert.equal(await page.locator(".playersTable th[aria-sort=descending]").innerText(),"状态");
  const mode=modal.locator(".calendar").getByRole("button",{name:"活跃时长"});
  await mode.click();
  const scroll=await modal.evaluate(d=>{d.scrollTop=180;return d.scrollTop});
  assert.ok(scroll>0);
  const updated=page.waitForResponse(r=>r.url().includes("/api/statistics/activity?") && r.url().includes("player=SampleA"));
  const grid=await modal.locator(".calendar").elementHandle();
  // Fast forwarding the tab doesn't age the server's 15-second cache. Add
  // one real synthetic collection cycle and verify that it invalidates reads.
  assert.equal(service.store.revision,revision);
  service.store.poll(["SampleA","SampleB"].map((name,j)=>({
    name,world:"Paralon",x:6240+j*40,y:64,z:-5500,timestamp:first+100000,endTime:first+100000
  })));
  await page.clock.fastForward(31000);
  await (await updated).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.ok(await grid.evaluate(node=>node.isConnected));
  assert.equal(await mode.getAttribute("aria-pressed"),"true");
  assert.equal(await modal.evaluate(d=>d.scrollTop),scroll);
  const polls=[];
  const record=r=>{if(/\/api\/(public\/status|players|statistics|events|heatmap)/.test(r.url()))polls.push(r.url())};
  page.on("request",record);
  const visibility=hidden=>page.evaluate(value=>{
    Object.defineProperty(document,"hidden",{value,configurable:true});
    document.dispatchEvent(new Event("visibilitychange"));
  },hidden);
  await visibility(true);
  await page.clock.fastForward(61000);
  assert.deepEqual(polls,[]);
  const awake=page.waitForResponse(r=>r.url().includes("/api/public/status"));
  await visibility(false);
  await awake;
  page.off("request",record);
  assert.ok(await grid.evaluate(node=>node.isConnected));
  assert.equal(await modal.evaluate(d=>d.scrollTop),scroll);
  console.log("Rolling refresh preserved dialog, calendar mode and scroll position.");
  await checkVisitor();
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await button("全服统计").click();
  await button("生成排行榜图片").click();
  assert.equal((await download("保存 PNG")).toString("ascii", 1, 4), "PNG");
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("热力图").click();
  await checkVisitor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(service.store.revision, revision+1);
  const manager = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await manager.route("https://**", route => route.abort());
  manager.on("pageerror", e => errors.push(e.message));
  await manager.goto(admin);
  await manager.getByLabel("密码", { exact: true }).fill(access.password);
  await manager.getByRole("button", { name: "登录", exact: true }).click();
  await manager.getByRole("button", { name: "系统设置", exact: true }).waitFor();
  assert.equal(await manager.locator(".brand small").innerText(), "v" + pkg.version);
  assert.deepEqual(await manager.locator("nav button").allTextContents(), ["热力图", "轨迹回放", "玩家统计", "传送识别", "系统设置"]);
  await manager.locator("nav").getByText("系统设置").click();
  await manager.route("**/api/performance",async route=>{
    const response=await route.fetch();
    const railMonitor={...service.poller.rides.status,mode:"ws",pluginOnline:true,metaAt:Date.now(),
      geoVersion:"track-version-"+"f".repeat(60),geometry:true,trains:3,riders:2};
    await route.fulfill({response,json:{...await response.json(),railMonitor}});
  });
  await manager.getByRole("button",{name:"运行监控"}).click();
  const railPanel=manager.locator(".perf section").filter({hasText:"铁路采集"});
  await railPanel.getByText("实时推送",{exact:true}).waitFor();
  assert.match(await railPanel.innerText(),/在线/);
  assert.ok(await railPanel.evaluate(p=>p.scrollWidth<=p.clientWidth+1));
  await manager.unroute("**/api/performance");
  await manager.locator(".traffic table").getByText("GET /api/statistics/replay",{exact:true}).first().waitFor();
  await manager.getByText("Dynmap 玩家位置",{exact:true}).waitFor();
  await manager.locator(".traffic summary").filter({hasText:"每分钟流量"}).click();
  await manager.getByRole("columnheader",{name:"秒峰值",exact:true}).waitFor();
  await manager.locator(".traffic summary").filter({hasText:"每小时发送量"}).click();
  await manager.locator(".traffic dd").first().waitFor();
  assert.doesNotMatch((await manager.locator(".traffic").allInnerTexts()).join(" "),/SampleA|SampleB/);
  await manager.locator("nav").getByText("轨迹回放").click();
  await manager.getByRole("button", { name: "导出 GPX" }).waitFor();
  await expand(manager,"回放玩家","轨迹显示");
  await manager.getByLabel("选择玩家").selectOption("SampleA");
  await manager.locator('input[aria-label="时长"]:enabled').waitFor();
  await manager.getByLabel("显示传送连线").check();
  await manager.locator(".playArea .mapTarget").click();
  await manager.getByRole("button", { name: "标注这次传送" }).waitFor();
  assert.ok(await manager.locator(".jumpInfo .scoreGroup").count() > 0);
  assert.equal(await manager.locator('input[type="file"]').count(), 1);
  // A synthetic rectangular world exercises the same full-map route as the
  // public map, without using player feeds or external tile services.
  const tile=Buffer.from(await manager.evaluate(()=>{
    const c=document.createElement("canvas");
    c.width=c.height=128;
    const g=c.getContext("2d");
    g.fillStyle="#49f570";
    g.fillRect(0,0,128,128);
    return c.toDataURL().split(",")[1];
  }),"base64");
  const mock=express();
  mock.get("/standalone/dynmap_config.json",(_,res)=>res.json({worlds:[{
    name:"Paralon",maps:[{prefix:"flat",scale:1,mapzoomout:7}]
  }]}));
  mock.get("/tiles/_markers_/marker_Paralon.json",(_,res)=>res.json({sets:{
    stargates:{markers:{pier:{x:5970,z:-5600,label:"新站名"}}},markers:{
    areas:{_worldborder_Paralon:{x:[-4096,18000,18000,-4096],z:[-12000,-12000,0,0]}}
  }}}));
  // The published border extends into a missing strip west of the rendered map.
  mock.get("/tiles/*",(req,res)=>req.path.includes("/flat/-4_")?res.status(204).end():res.type("png").end(tile));
  const map=await serve(mock);
  const sampler=service.poller.rides;
  sampler.network({features:[{properties:{world:"Paralon",lineId:"demo",from:"a",to:"b"},
    geometry:{type:"LineString",coordinates:[[6240,-5500],[6550,-5500],[6550,-5080],[6800,-5080]]}}]});
  for(const [ms,x,z] of [[101000,6240,-5500],[104000,6550,-5480],[107000,6550,-5140],[109000,6700,-5080]]){
    sampler.observe([{world:"Paralon",trainId:"demo",lineId:"demo",lineName:"折线快线",head:{x,z},speedKph:360,
      passengers:ms<109000?[{name:"SampleA"}]:[]}],first+ms);
  }
  service.store.poll(["SampleA","SampleB"].map((name,j)=>({
    name,world:"Paralon",x:6550+j*40,y:64,z:-5140,timestamp:first+110000,endTime:first+110000
  })));
  assert.equal(service.store.sql("SELECT count(*) n FROM rail_fixes").get().n,3);
  service.store.configure({...service.store.cfg,targetUrl:map+"/"});
  // The actual server only knows about the loopback mock. Inject public metadata
  // at the browser boundary so even a failed test cannot reach the real bucket.
  const railSpec=railwayProvider(map+"/","Paralon",{worldTiles:{Paralon:{
    tileUrl:railwayTileOrigin+"/Test_map/{z}/{x}/{y}.png",tileSize:128,
    mapScale:1,maxNativeZoom:10,minNativeZoom:3,mapOffset:[-32768,-32640]
  }}}).spec;
  const directCounts=new Map(),proxyCounts=new Map();
  for(const client of [manager,page]){
    directCounts.set(client,0);
    proxyCounts.set(client,0);
    await client.route("**/api/basemap?**",async route=>{
      const response=await route.fetch();
      const data=await response.json();
      await route.fulfill({response,json:{...data,sources:[...data.sources,railSpec]}});
    });
    await client.route(railwayTileOrigin+"/**",async route=>{
      const headers=await route.request().allHeaders();
      if(headers.cookie || headers.referer || headers.authorization)errors.push("unexpected credentials");
      directCounts.set(client,directCounts.get(client)+1);
      if(client===manager)return route.abort();
      await route.fulfill({status:200,body:tile,contentType:"image/png",headers:{"access-control-allow-origin":"*"}});
    });
    await client.route("**/api/tiles/**",async route=>{
      const [, , ,key,depth]=new URL(route.request().url()).pathname.split("/");
      if(key===railSpec.key){
        proxyCounts.set(client,proxyCounts.get(client)+1);
        return route.fulfill({status:200,body:tile,contentType:"image/png"});
      }
      // Keep the mock's real world border. Force video and map cells to use
      // the public fallback at all finer levels, including the visitor export.
      if(client===page && Number(depth)<7)return route.fulfill({status:204});
      return route.continue();
    });
    await client.setViewportSize({width:1440,height:900});
    await client.reload();
    const modal=client.getByRole("dialog");
    const btn=name=>client.getByRole("button",{name,exact:true});
    await client.getByText("热力图外观",{exact:true}).click();
    const mapping=client.locator(".heatMapping");
    await mapping.locator("summary").click();
    assert.equal(await btn("指数饱和").getAttribute("aria-pressed"),"true");
    assert.equal(await mapping.locator(".curvePresets button").count(),6);
    await btn(client===page?"平方根映射":"对数映射").click();
    const guide=client.locator(".curveGuide");
    assert.equal(await guide.isVisible(),false);
    await btn("热力映射方式说明").click();
    await guide.waitFor();
    assert.equal(await guide.locator(".curveExample").count(),6);
    assert.match(await guide.locator('[aria-current=true]').innerText(),client===page?/平方根映射/:/对数映射/);
    await client.keyboard.press("Escape");
    await guide.waitFor({state:"hidden"});
    await btn("添加控制点").click();
    await mapping.locator(".curvePlot").press("ArrowUp");
    assert.match(await mapping.locator("summary").innerText(),/自定义/);
    await mapping.locator("summary").click();
    await client.getByLabel("配色方案").selectOption("flame");
    await client.getByRole("slider",{name:"扩散半径",exact:true}).press("End");
    await client.getByRole("slider",{name:"热力强度",exact:true}).press("End");
    if(client===page)await png();
    await btn("导出视频").click();
    await modal.getByLabel("首张开始时间").fill(await client.evaluate(t=>{
      const d=new Date(t);
      return new Date(t-d.getTimezoneOffset()*60000).toISOString().slice(0,23);
    },first));
    await modal.getByLabel("每张覆盖时长").fill("0.5");
    await modal.getByLabel("热力图张数").fill("4");
    await modal.getByLabel("视频时长").fill("1");
    assert.equal(await modal.getByLabel("播放倍速").inputValue(),"120");
    await modal.getByLabel("播放倍速").fill("60");
    assert.equal(await modal.getByLabel("视频时长").inputValue(),"2");
    const full=client===page;
    async function record(isFull){
      if(isFull)await modal.getByLabel("全图范围").check();
      await modal.getByLabel("分辨率").selectOption("720");
      await modal.getByLabel("帧率").selectOption("15");
      const download=client.waitForEvent("download",{timeout:45000});
      await btn("开始导出").click();
      const file=await Promise.race([download,modal.getByRole("alert").waitFor({timeout:45000}).then(async()=>{throw Error(await modal.innerText())})]);
      const bytes=readFileSync(await file.path());
      const input=new Input({source:new BufferSource(bytes),formats:ALL_FORMATS});
      const track=await input.getPrimaryVideoTrack();
      assert.equal(track.displayHeight,720);
      assert.equal(track.displayWidth,1280);
      assert.equal((await Array.fromAsync(new EncodedPacketSink(track).packets())).length,30);
      input.dispose();
      console.log(file.suggestedFilename(),bytes.length,"bytes, 30 frames,",isFull?"full map":"viewport");
      return bytes;
    }
    const heat=await record(full);
    if(full){
      const decoded=async bytes=>client.evaluate(async base64=>{
        const video=document.createElement("video");
        video.muted=true;
        const wait=name=>new Promise((resolve,reject)=>{
          video.addEventListener(name,resolve,{once:true});video.onerror=()=>reject(Error(video.error.message));
        });
        const ready=wait("loadeddata");
        video.src=URL.createObjectURL(new Blob([Uint8Array.fromBase64(base64)]));
        await ready;
        const c=document.createElement("canvas");
        c.width=video.videoWidth;c.height=video.videoHeight;
        const g=c.getContext("2d",{willReadFrequently:true});
        const samples=[];
        for(const t of [.01,.34,.68,1.98]){
          const seek=wait("seeked");
          video.currentTime=t;await seek;
          // As in video-bench, allow Chrome to present the decoded frame after
          // seeking, then sample that frame explicitly, including the first one.
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const frame=new VideoFrame(video);
          try{
            const pts=frame.timestamp/1e6;
            if(Math.abs(pts-Math.floor(t*15)/15)>.001)throw Error("Unexpected video timestamp "+pts+" at "+t);
            g.drawImage(frame,0,0);
          }finally{frame.close()}
          const green=(x,y)=>g.getImageData(x,y,1,1).data[1];
          const data=g.getImageData(940,368,40,40).data;
          let energy=0;
          for(let i=0;i<data.length;i+=4)energy+=data[i]+data[i+2];
          const bar=g.getImageData(1080,0,200,720).data;
          let labels=0;
          for(let i=0;i<bar.length;i+=4)if(bar[i]>175 && bar[i+1]>175 && bar[i+2]>175)labels++;
          samples.push({labels,corners:[green(4,4),green(1075,4),green(4,706),green(1075,706)],energy});
        }
        URL.revokeObjectURL(video.src);
        return samples;
      },bytes.toString("base64"));
      const samples=await decoded(heat);
      assert.ok(samples.every(f=>f.labels>200));
      assert.ok(samples.every(f=>f.corners.every(v=>v>46)),JSON.stringify(samples));
      assert.ok(samples[0].energy>samples[1].energy && samples[1].energy>samples[2].energy,JSON.stringify(samples));
      // The isolated visit in the eastern half is born ten seconds after first.
      for(const mode of ["持续累积","余辉拖尾"]){
        await btn("导出视频").click();
        await btn(mode).click();
        assert.notEqual(await modal.getByLabel("开始时间").inputValue(),await modal.getByLabel("结束时间").inputValue());
        assert.equal(await modal.getByRole("button",{name:"现在时刻"}).count(),2);
        await btn("使用地图时间范围").click();
        assert.notEqual(await modal.getByLabel("开始时间").inputValue(),await modal.getByLabel("结束时间").inputValue());
        for(const [label,t] of [["开始时间",first],["结束时间",first+120000]]){
          const value=await client.evaluate(t=>{
            const d=new Date(t);
            return new Date(t-d.getTimezoneOffset()*60000).toISOString().slice(0,23);
          },t);
          await modal.getByLabel(label).fill(value);
        }
        await modal.getByLabel("视频时长").fill("2");
        if(mode==="余辉拖尾")await modal.getByLabel("余辉半衰期").fill("12");
        const values=await decoded(await record(true));
        const [before,peak,after,last]=values.map(f=>f.energy);
        assert.ok(peak>before+1000,JSON.stringify(values));
        if(mode==="持续累积")assert.ok(Math.abs(last-peak)<(peak-before)*.2,JSON.stringify(values));
        else assert.ok(peak>after && after>last && Math.abs(last-before)<(peak-before)*.2,JSON.stringify(values));
      }
      console.log("Decoded crossfade, accumulation, point decay, side panel and corner coverage verified.");
      await btn("轨迹回放").click();
      await expand(client,"回放玩家","轨迹显示");
      await client.getByLabel("选择玩家").selectOption("SampleA");
      await client.locator('input[aria-label="时长"]:enabled').fill("2");
      const history=client.locator(".rideHistory");
      await history.locator("summary").click();
      assert.match(await history.innerText(),/途中离车/);
      assert.match(await history.locator(".rideShares").innerText(),/铁路替代率[\s\S]*[1-9][0-9]*\.\d%/);
      assert.match(await history.locator(".rideEntry").innerText(),/折线快线/);
      assert.equal(await history.locator(".rideEntry button").count(),2);
      await history.locator(".rideEntry button").last().click();
      await client.locator(".playerStrip").getByText(/6550.*-5140/).waitFor();
      await history.getByRole("checkbox").uncheck();
      await history.getByRole("checkbox").check();
      await history.locator("summary").click();
      await btn("导出视频").click();
      const replay=await decoded(await record(true));
      assert.ok(replay.every(f=>f.labels>200 && f.corners.every(v=>v>46)),JSON.stringify(replay));
    }
  }
  assert.ok(directCounts.get(page)>0 && proxyCounts.get(page)===0);
  assert.ok(directCounts.get(manager)>0 && directCounts.get(manager)<=4 && proxyCounts.get(manager)>0);
  console.log("Public railway tiles, readable video pixels and proxy recovery verified.",{
    direct:directCounts.get(page),blocked:directCounts.get(manager),fallback:proxyCounts.get(manager)
  });
  // Keep the static railway layer interactive in both views without contacting a real map.
  mock.get("/api/v1/config",(_,res)=>res.json({}));
  mock.get("/api/v1/systems",(_,res)=>res.json([{id:"city",name:"市区线网"}]));
  mock.get("/api/v1/lines",(_,res)=>res.json([{id:"1",name:"环城线",systemId:"city"},{id:"demo",name:"折线快线",systemId:"city"}]));
  mock.get("/api/v1/stations",(_,res)=>res.json({}));
  mock.get("/api/v1/geojson",(_,res)=>res.json({features:[
    {properties:{lineId:"1"},geometry:{type:"LineString",coordinates:[[6000,-5600],[6100,-5400]]}},
    {properties:{lineId:"contact",railwaySystemId:"contact",color:"#868686"},geometry:{type:"LineString",coordinates:[[6000,-5600],[5900,-5400]]}},
    {properties:{type:"station",name:"中央站",lineIds:["1","contact"]},geometry:{type:"Point",coordinates:[6000,-5600]}}
  ]}));
  service.store.configure({...service.store.cfg,railwayUrl:map+"/"});
  await manager.reload();
  await manager.locator("nav").getByText("轨迹回放").click();
  await expand(manager,"回放玩家");
  await manager.getByLabel("选择玩家").selectOption("SampleA");
  await manager.locator('input[aria-label="时长"]:enabled').fill("60");
  const gpx=manager.getByRole("button",{name:"导出 GPX",exact:true});
  assert.ok(await gpx.isEnabled());
  await manager.getByTitle("播放",{exact:true}).click();
  const pause=manager.getByTitle("暂停",{exact:true});
  await pause.waitFor();
  await manager.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.innerText.trim()==="导出 GPX" && !b.disabled));
  await manager.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  assert.ok(await pause.isVisible(),"history playback should not depend on railway initialization");
  await pause.click();
  console.log("History playback and GPX available independently of railway geometry.");
  for(const client of [manager,page]){
    await client.reload();
    const side=client.locator("aside:visible");
    const button=name=>client.getByRole("button",{name,exact:true});
    for(const replay of [false,true]){
      if(replay)await client.locator("nav").getByText("轨迹回放").click();
      const players=side.locator(replay?".playerPicker":".radarList");
      await players.waitFor();
      assert.equal(await side.locator(".sideContent > details[open]").count(),0);
      assert.equal(await side.locator(".sideHandle").getAttribute("aria-expanded"),"true");
      await expand(client,"地图图层",...(replay?["回放玩家","轨迹显示"]:["在线玩家"]));
      assert.match(await players.locator("summary").innerText(),replay?/回放玩家/:/在线玩家/);
      assert.match(await players.evaluate(n=>n.nextElementSibling.querySelector("summary").innerText),/地图图层/);
      const direct=side.getByRole("checkbox",{name:"允许铁路底图直连"});
      assert.equal(await direct.isChecked(),!replay);
      if(!replay)await direct.uncheck();
      await side.getByRole("checkbox",{name:"铁路与站名"}).check();
      if(replay){
        const next=client===page?"label":".travelDisclosure";
        await side.locator(".trackSettings .strokeControl + "+next).waitFor();
        assert.equal(await side.getByRole("checkbox",{name:"计算铁路匹配度"}).count(),0);
      }
      for(const control of await side.locator(".strokeControl").all()){
        const summary=control.locator("summary");
        await summary.locator("svg").waitFor();
        await summary.click();
        const pad=control.locator(".strokePad");
        const previous=await summary.innerText();
        await pad.press("ArrowRight");
        assert.notEqual(await summary.innerText(),previous);
        await pad.press("ArrowLeft");
        assert.equal(await summary.innerText(),previous);
        await summary.click();
      }
      await button("铁路线路").click();
      const info=client.getByRole("region",{name:"铁路详情"});
      assert.equal(await info.getByRole("checkbox").count(),0);
      assert.equal(await info.locator(".lineName").count(),1);
      assert.equal(await info.locator('option[value="contact"]').count(),0);
      await info.getByText("环城线",{exact:true}).click();
      await info.getByText("中央站",{exact:true}).click();
      await button("定位车站").waitFor();
      assert.deepEqual(await info.locator(".lineName").allTextContents(),["环城线"]);
      await button("关闭铁路详情").click();
      await button("铁路线路").click();
      await info.getByLabel("铁路系统").selectOption("city");
      await info.getByText("环城线",{exact:true}).click();
      await info.getByText("中央站",{exact:true}).click();
      await button("定位车站").waitFor();
      await info.getByText("环城线",{exact:true}).waitFor();
      await button("关闭铁路详情").click();
      if(replay){
        await side.getByLabel("选择玩家").selectOption("SampleA");
        await client.locator('input[aria-label="时长"]:enabled').waitFor();
        await button("回到起点").click();
      }
      const workspace=client.locator(".workbench:visible");
      const handle=side.locator(".sideHandle");
      const initial=await workspace.evaluate(el=>{
        const content=el.querySelector(".sideContent");
        content.scrollTop=80;
        const target=el.querySelector(".mapTarget");
        const widths=new Set([target.clientWidth]);
        const observer=new ResizeObserver(()=>widths.add(target.clientWidth));
        observer.observe(target);
        window.drawerResize={widths,observer};
        return {width:target.clientWidth,scroll:content.scrollTop,time:el.querySelector('[aria-label="播放时间"]')?.value};
      });
      await handle.press("Enter");
      await workspace.locator("aside.folded:not(.sliding)").waitFor({state:"attached"});
      assert.equal(await handle.getAttribute("aria-expanded"),"false");
      const folded=await workspace.evaluate(el=>{
        window.drawerResize.observer.disconnect();
        return {
          width:el.querySelector(".mapTarget").clientWidth,
          resizes:window.drawerResize.widths.size,
          inert:el.querySelector(".sideContent").inert && el.querySelector(".sideFoot").inert,
          strip:el.querySelector(".playerStrip")?.clientWidth
        };
      });
      assert.ok(folded.inert && folded.width>initial.width);
      assert.ok(folded.resizes<=2,JSON.stringify(folded));
      if(replay)assert.equal(folded.width,folded.strip);
      await handle.click();
      await workspace.locator("aside:not(.folded,.sliding)").waitFor({state:"attached"});
      assert.equal(await handle.getAttribute("aria-expanded"),"true");
      assert.equal(await workspace.locator(".mapTarget").evaluate(el=>el.clientWidth),initial.width);
      assert.equal(await side.locator(".sideContent").evaluate(el=>el.scrollTop),initial.scroll);
      assert.equal(await side.getByRole("checkbox",{name:"铁路与站名"}).isChecked(),true);
      if(replay)assert.equal(await client.getByLabel("播放时间",{exact:true}).inputValue(),initial.time);
      // The toolbar must remain separate from the search box as its map
      // crosses the compact layout breakpoint, even with rail controls open.
      for(const width of [980,850]){
        await client.setViewportSize({width,height:760});
        assert.ok(await workspace.evaluate(el=>{
          const box=s=>el.querySelector(s).getBoundingClientRect();
          return box(".frameControls").right<=box(".topSearch").left &&
            box(".topSearch").right<=box(".tools").left && el.scrollWidth<=el.clientWidth;
        }));
      }
      await client.setViewportSize({width:390,height:844});
      const mobile=side.locator(".mobileTitle");
      await side.locator(".sideFoot").waitFor();
      assert.equal(await mobile.getAttribute("aria-expanded"),"true");
      await mobile.click();
      await client.waitForFunction(()=>document.querySelector("section:not([hidden]) .workbench .mobileTitle")?.getBoundingClientRect().bottom>=innerHeight-1);
      assert.equal(await mobile.getAttribute("aria-expanded"),"false");
      await client.setViewportSize({width:1440,height:900});
      await client.emulateMedia({reducedMotion:"reduce"});
      await handle.click();
      assert.equal(await side.evaluate(el=>el.classList.contains("sliding") || el.getAnimations().length>0),false);
      await handle.click();
      await client.emulateMedia({reducedMotion:"no-preference"});
    }
  }
  console.log("Both sidebars, resize limits, mobile drawer, reduced motion, stroke controls and railways verified.");
  // Only the mock site is configured. Change status without starting another poll loop.
  service.store.configure({...service.store.cfg,autoTrack:true});
  service.poller.failures=3;
  service.poller.lastPollTime=Date.now()-96000;
  await button("刷新状态").click();
  await page.locator(".visitorStale").getByText(/显示上次记录/).waitFor();
  await button("玩家统计").click();
  await button("玩家列表").click();
  await page.locator(".presenceLabel").filter({hasText:"待确认"}).first().waitFor();
  service.poller.failures=0;
  service.poller.lastPollTime=Date.now();
  await button("刷新状态").click();
  await page.locator(".visitorOnline").filter({hasText:"在线"}).waitFor();
  const demoZones=["原站名","终点站"].map((name,i)=>({name,id:"test-"+i,world:"Paralon",
    minX:5990+10000*i,maxX:6150+10000*i,minZ:-5650,maxZ:-5550}));
  service.store.configure({...service.store.cfg,autoTrack:false,teleportZones:demoZones});
  const adminButton=name=>manager.getByRole("button",{name,exact:true});
  await adminButton("刷新状态").click();
  await adminButton("系统设置").click();
  await adminButton("传送区标记").click();
  await adminButton("重命名 原站名").click();
  const rename=manager.getByLabel("重命名传送区",{exact:true});
  assert.equal(await rename.inputValue(),"原站名");
  await rename.fill("  ");
  assert.ok(await adminButton("保存名称").isDisabled());
  await rename.press("Escape");
  await adminButton("重命名 原站名").click();
  await rename.fill("新站名");
  await rename.press("Enter");
  await adminButton("重命名 新站名").waitFor();
  assert.deepEqual(service.store.cfg.teleportZones,[{...demoZones[0],name:"新站名"},demoZones[1]]);
  await adminButton("返回系统设置").click();
  for(const client of [manager,page]){
    const btn=name=>client.getByRole("button",{name,exact:true});
    await btn("玩家统计").click();
    await btn("铁路统计").click();
    const recent=client.locator(".recentTravel");
    await recent.getByText("折线快线").waitFor();
    const system=client.locator(".systemStats details").filter({hasText:"市区线网"});
    await system.locator("summary").click();
    assert.match(await system.locator("summary").innerText(),/1 人次[\s\S]*6秒/);
    assert.equal(await system.locator(".systemLine").count(),2);
    assert.match(await system.locator(".systemLine").first().innerText(),/折线快线[\s\S]*1 人次/);
    assert.match(await client.locator(".reportTotals").innerText(),/1 人次[\s\S]*1 人[\s\S]*6秒/);
    await btn("按时长").click();
    assert.match(await client.locator(".travelRanking").first().innerText(),/6秒/);
    if(client===manager){
      await client.locator(".statsRange .travelDisclosure summary").click();
      await client.locator(".statsRange").getByRole("button",{name:"最高",exact:true}).click();
      await client.locator(".statsRange").getByLabel("启用传送区识别").check();
      const request=client.waitForRequest(r=>r.url().includes("/api/statistics/teleports?") && new URL(r.url()).searchParams.has("gateId"));
      await btn("传送统计").click();
      const params=new URL((await request).url()).searchParams;
      assert.equal(params.get("threshold"),"30");
      assert.ok(!params.has("gateRadius"));
      await recent.locator("tbody tr").getByText("星门传送",{exact:true}).first().waitFor();
      assert.equal(await recent.locator("tbody tr").getByText("星门传送",{exact:true}).count(),4);
      assert.match(await recent.innerText(),/新站名 → 终点站/);
      await recent.locator("tbody tr").first().waitFor();
      await client.locator(".networkPlot canvas").waitFor();
      await client.locator(".networkReadout").getByText("最常用连接").waitFor();
      assert.match(await client.locator(".networkReadout").innerText(),/新站名/);
      assert.match(await client.locator(".networkKey").innerText(),/2 个地点 · 1 条连接 · 4 次传送/);
      assert.doesNotMatch(await client.locator(".networkKey").innerText(),/其他落点/);
      await client.getByTitle("放大网络").click();
      await client.getByTitle("适应窗口").click();
      await client.setViewportSize({width:390,height:844});
      assert.ok(await client.locator(".statsPage").evaluate(n=>n.scrollWidth<=n.clientWidth));
      await client.setViewportSize({width:1440,height:900});
      await btn("铁路统计").click();
      await recent.getByText("折线快线").waitFor();
    }else{
      await checkVisitor();
      await client.setViewportSize({width:390,height:844});
      assert.ok(await client.locator(".statsPage").evaluate(n=>n.scrollWidth<=n.clientWidth));
      await client.setViewportSize({width:1440,height:900});
    }
    await recent.getByRole("button",{name:"回放",exact:true}).click();
    await client.locator(".rideHistory summary").filter({hasText:"铁路行程 · 1"}).waitFor();
  }
  console.log("Stats navigation, rail and teleport summaries, role checks and event replay verified.");
  const base=Date.now()-190000;
  service.store.poll([]);
  for(const [sec,x,y] of [[0,6100,60],[10,6120,65],[45,6120,65],[80,6120,65],[100,6180,95],[140,6200,64],[180,6250,100]]){
    if(sec===140)service.store.poll([]);
    service.store.poll([{name:"ProfileTest",world:"Paralon",x,y,z:-5600,timestamp:base+sec*1000,endTime:base+sec*1000}]);
  }
  await manager.reload();
  const action=name=>manager.getByRole("button",{name,exact:true});
  await expand(manager,"世界与时间");
  await action("自定义").click();
  const startField=manager.getByLabel("开始时间",{exact:true}).filter({visible:true}),endField=manager.getByLabel("结束时间",{exact:true}).filter({visible:true});
  const startValue=await startField.inputValue();
  assert.ok(startValue && startValue!==await endField.inputValue());
  const shift=async (group,label)=>manager.getByRole("group",{name:"快捷调整"+group}).getByRole("button",{name:label,exact:true}).click();
  const duration=async()=>Date.parse((await endField.inputValue())+"Z")-Date.parse((await startField.inputValue())+"Z");
  assert.equal(await duration(),86400000);
  await shift("起点","-0.5h");await shift("终点","+1h");
  assert.equal(await duration(),86400000+5400000);
  await shift("起点","+0.5h");await shift("终点","-1h");
  assert.equal(await duration(),86400000);
  await shift("起点","现在时刻");
  await shift("终点","现在时刻");
  assert.ok(await duration()>=0 && await duration()<30000);
  await shift("起点","-1h");
  assert.ok(await manager.locator(".timeShortcuts").first().evaluate(n=>n.scrollWidth<=n.clientWidth));
  await action("轨迹回放").click();
  await expand(manager,"回放玩家","轨迹显示");
  await manager.getByLabel("选择玩家").selectOption("ProfileTest");
  await manager.getByLabel("倍速",{exact:true}).fill("1");
  const seconds=manager.getByLabel("时长",{exact:true});
  const offline=manager.getByLabel("跳过离线时间",{exact:true}),idle=manager.getByLabel("跳过挂机时间",{exact:true});
  assert.ok(await offline.isChecked() && !(await idle.isChecked()));
  assert.equal(await seconds.inputValue(),"140");
  await idle.check();
  assert.equal(await seconds.inputValue(),"70");
  await action("导出视频").click();
  assert.match(await manager.locator("dialog .videoRange").innerText(),/70 秒 · 1×/);
  await manager.getByRole("dialog").getByRole("button",{name:"关闭",exact:true}).click();
  await offline.uncheck();
  assert.equal(await seconds.inputValue(),"110");
  await idle.uncheck();
  assert.equal(await seconds.inputValue(),"180");
  await action("速度图").click();
  await action("海拔图").click();
  const profile=manager.locator(".profilePlot canvas");
  await profile.hover();
  const reading=await manager.locator(".profileReadout").innerText();
  assert.match(reading,/速度 3\.4 米\/秒/);
  assert.ok(Math.abs(Number(reading.match(/海拔 ([\d.]+) 米/)?.[1])-80)<.3,reading);
  await action("速度图").click();
  await profile.hover();
  assert.doesNotMatch(await manager.locator(".profileReadout").innerText(),/速度/);
  await action("海拔图").click();
  assert.equal(await profile.count(),0);
  await expand(manager,"世界与时间");
  await action("自定义").click();
  assert.equal(await duration(),86400000);
  await action("玩家统计").click();
  await manager.locator(".periodReadout").waitFor();
  const rangeTexts=await manager.locator(".periodReadout time").allTextContents();
  await action("自定义").click();
  assert.equal(await duration(),7*86400000);
  await manager.locator(".periodReadout").waitFor();
  assert.deepEqual(await manager.locator(".periodReadout time").allTextContents(),rangeTexts);
  await action("系统设置").click();
  await action("导出数据").click();
  const exportDialog=manager.getByRole("dialog");
  await exportDialog.getByRole("button",{name:"1 小时",exact:true}).click();
  await exportDialog.getByRole("button",{name:"自定义",exact:true}).click();
  assert.equal(await duration(),3600000);
  await exportDialog.getByRole("button",{name:"关闭",exact:true}).click();
  console.log("Custom times, population readouts, speed and altitude, and independent skips verified.");
  const response=await manager.request.get(admin+"/api/performance");
  assert.ok(response.ok());
  const metrics=await response.json();
  assert.ok(metrics.traffic.activeTabs>=1);
  assert.ok(metrics.traffic.mapLoad.samples>=1);
  assert.ok(metrics.sources.find(s=>s.channel==="dynmapTiles").attempts>0);
  console.log("Visitor stale status, recovery and browser map-load reporting verified.");
  assert.deepEqual(errors, []);
  console.log("Visitor and administrator checks passed.");
} finally {
  await browser?.close();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  service.close();
  temp.remove();
}
