// Run after npm run build. A single temporary database serves both interfaces.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { chromium } from "playwright-core";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { createApp } from "../server/app.ts";
import { adminAccess } from "../server/web/admin.ts";
import pkg from "../package.json" with { type: "json" };

const hidden = /系统设置|采集设置|标注这段|标注这次传送|传送识别(?!灵敏度)|传送分析|模型训练|传送过滤|SHAP 贡献|模型解释|速度突变|删除记录|黑名单|导入 JSON|导出 GPX|备份|database\/import|export\/csv|learning\/|application\/gpx/;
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
  await button("导出热力图").click();
  await modal.getByLabel("米 / 像素").fill("32");
  assert.equal((await download("生成并下载")).toString("ascii", 1, 4), "PNG");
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
  await button("玩家统计").click();
  await page.locator(".playersTable button.link").filter({ hasText: "SampleA" }).click();
  await button("回放本次").waitFor();
  await checkVisitor();
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await button("排行榜图片").click();
  assert.equal((await download("保存 PNG")).toString("ascii", 1, 4), "PNG");
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("热力图").click();
  await checkVisitor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(service.store.revision, revision);
  const manager = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await manager.route("https://**", route => route.abort());
  manager.on("pageerror", e => errors.push(e.message));
  await manager.goto(admin);
  await manager.getByLabel("密码", { exact: true }).fill(access.password);
  await manager.getByRole("button", { name: "登录", exact: true }).click();
  await manager.getByRole("button", { name: "系统设置", exact: true }).waitFor();
  assert.equal(await manager.locator(".brand small").innerText(), "v" + pkg.version);
  assert.deepEqual(await manager.locator("nav button").allTextContents(), ["热力图", "轨迹回放", "玩家统计", "传送识别", "系统设置"]);
  await manager.locator("nav").getByText("轨迹回放").click();
  await manager.getByRole("button", { name: "导出 GPX" }).waitFor();
  await manager.getByLabel("选择玩家").selectOption("SampleA");
  await manager.locator('input[aria-label="时长"]:enabled').waitFor();
  await manager.getByLabel("显示传送连线").check();
  await manager.locator(".playArea .mapTarget").click();
  await manager.getByRole("button", { name: "标注这次传送" }).waitFor();
  assert.ok(await manager.locator(".jumpInfo .scoreGroup").count() > 0);
  assert.equal(await manager.locator('input[type="file"]').count(), 1);
  assert.deepEqual(errors, []);
  console.log("Visitor and administrator checks passed.");
} finally {
  await browser?.close();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  service.close();
  temp.remove();
}
