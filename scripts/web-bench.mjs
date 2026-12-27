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
import { adminAccess } from "../server/web/admin.ts";
import pkg from "../package.json" with { type: "json" };

const hidden = /系统设置|采集设置|标注这段|标注这次传送|传送识别(?!灵敏度)|传送分析|模型训练|传送过滤|SHAP 贡献|模型解释|速度突变|删除记录|删除该玩家全部历史记录|停止采集并清除历史记录|黑名单|导入 JSON|导入并替换数据|导出 GPX|备份|database\/import|export\/csv|learning\/|application\/gpx/;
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
  await button("查看 SampleA 的轨迹").click();
  await page.getByLabel("选择玩家").selectOption("SampleB");
  await page.locator('input[aria-label="时长"]:enabled').fill("1");
  await checkVisitor();
  const sensitivity = page.getByRole("slider", { name: "传送识别灵敏度", exact: true });
  assert.equal(await sensitivity.inputValue(), "50");
  await button("最高").click();
  assert.equal(await sensitivity.inputValue(), "100");
  const second = await context.newPage();
  await second.route("https://**", route => route.abort());
  await second.goto(visitor);
  await second.getByRole("button", { name: "轨迹回放", exact: true }).click();
  assert.equal(await second.getByRole("slider", { name: "传送识别灵敏度", exact: true }).inputValue(), "50");
  const reused=second.waitForResponse(r=>r.url().includes("/api/players/SampleA?"));
  await second.getByLabel("选择玩家").selectOption("SampleA");
  const replay=await reused;
  assert.ok(new URL(replay.url()).searchParams.has("cursor"));
  assert.ok((await replay.json()).patchFrom);
  await second.locator('input[aria-label="时长"]:enabled').waitFor();
  await second.close();
  assert.equal(await sensitivity.inputValue(), "100");
  await page.getByLabel("显示传送连线").check();
  const details = page.getByRole("region", { name: "传送详情" });
  await page.locator(".playArea .mapTarget").click();
  await details.getByText("附近传送 1 / 4").waitFor();
  assert.equal(await details.locator(".jumpEnd").count(), 2);
  assert.equal(await page.locator(".jumpPin").count(), 2);
  assert.equal(await details.locator(".scoreGroup").count(), 0);
  assert.match(await details.textContent(), /速度与突变/);
  assert.match(await details.textContent(), /判定阈值 30 分/);
  await button("下一条传送").click();
  await details.getByText("附近传送 2 / 4").waitFor();
  await button("上一条传送").click();
  await details.getByText("附近传送 1 / 4").waitFor();
  await checkVisitor();
  await button("关闭传送详情").click();
  await button("恢复默认").click();
  assert.equal(await sensitivity.inputValue(), "50");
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
  await manager.getByRole("button",{name:"运行监控"}).click();
  await manager.locator(".traffic table").getByText("GET /api/statistics/replay",{exact:true}).first().waitFor();
  await manager.locator(".traffic summary").click();
  await manager.locator(".traffic dd").first().waitFor();
  assert.doesNotMatch(await manager.locator(".traffic").innerText(),/SampleA|SampleB/);
  await manager.locator("nav").getByText("轨迹回放").click();
  await manager.getByRole("button", { name: "导出 GPX" }).waitFor();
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
  mock.get("/tiles/_markers_/marker_Paralon.json",(_,res)=>res.json({sets:{markers:{
    areas:{_worldborder_Paralon:{x:[-4096,18000,18000,-4096],z:[-12000,-12000,0,0]}}
  }}}));
  // The published border extends into a missing strip west of the rendered map.
  mock.get("/tiles/*",(req,res)=>req.path.includes("/flat/-4_")?res.status(204).end():res.type("png").end(tile));
  const map=await serve(mock);
  service.store.configure({...service.store.cfg,targetUrl:map+"/"});
  for(const client of [manager,page]){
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
          g.drawImage(video,0,0);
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
      await client.getByLabel("选择玩家").selectOption("SampleA");
      await client.locator('input[aria-label="时长"]:enabled').fill("2");
      await btn("导出视频").click();
      const replay=await decoded(await record(true));
      assert.ok(replay.every(f=>f.labels>200 && f.corners.every(v=>v>46)),JSON.stringify(replay));
    }
  }
  // Keep the static railway layer interactive in both views without contacting a real map.
  mock.get("/api/v1/config",(_,res)=>res.json({}));
  mock.get("/api/v1/systems",(_,res)=>res.json([{id:"city",name:"市区线网"}]));
  mock.get("/api/v1/lines",(_,res)=>res.json([{id:"1",name:"环城线",systemId:"city"}]));
  mock.get("/api/v1/stations",(_,res)=>res.json({}));
  mock.get("/api/v1/geojson",(_,res)=>res.json({features:[
    {properties:{lineId:"1"},geometry:{type:"LineString",coordinates:[[6000,-5600],[6100,-5400]]}},
    {properties:{type:"station",name:"中央站",lineIds:["1"]},geometry:{type:"Point",coordinates:[6000,-5600]}}
  ]}));
  service.store.configure({...service.store.cfg,railwayUrl:map+"/"});
  for(const client of [manager,page]){
    await client.reload();
    const side=client.locator("aside:visible");
    const button=name=>client.getByRole("button",{name,exact:true});
    for(const replay of [false,true]){
      if(replay)await client.locator("nav").getByText("轨迹回放").click();
      const players=side.locator(replay?".playerPicker":".radarList");
      await players.waitFor();
      assert.match(await players.locator("summary").innerText(),replay?/回放玩家/:/在线玩家/);
      assert.match(await players.evaluate(n=>n.nextElementSibling.querySelector("summary").innerText),/地图图层/);
      await side.getByRole("checkbox",{name:"铁路与站名"}).check();
      if(replay){
        const next=client===page?".visitorSensitivity":".travelDisclosure";
        await side.locator(".trackSettings .strokeControl + "+next).waitFor();
        await side.getByRole("checkbox",{name:"计算铁路匹配度"}).waitFor();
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
      await mobile.click();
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
  assert.deepEqual(errors, []);
  console.log("Visitor and administrator checks passed.");
} finally {
  await browser?.close();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  service.close();
  temp.remove();
}
