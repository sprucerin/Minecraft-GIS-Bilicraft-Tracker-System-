// Run after npm run build. Samples public observations into a disposable database.
// Files are read back from browser downloads and the origin-private test filesystem.
import {chromium} from "playwright-core";
import express from "express";
import {Input,BufferSource,ALL_FORMATS,EncodedPacketSink} from "mediabunny";
import {mkdtempDisposableSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {setTimeout as wait} from "node:timers/promises";
import assert from "node:assert/strict";
import {createApp} from "../server/app.ts";
import {settings} from "../server/validation.ts";

const {DYNMAP_URL:targetUrl,RAILWAY_URL:railwayUrl,CHROME_PATH:executablePath,VIDEO_TEST_OUTPUT:artifacts}=process.env;
assert.ok(targetUrl && railwayUrl,"Set DYNMAP_URL and RAILWAY_URL");
const dir=mkdtempDisposableSync(join(tmpdir(),"gis-video-"));
const service=createApp(dir.path);
const {store,poller,app}=service;
app.use(express.static("dist/public"));
app.get("/sample.mp4",(_,res)=>res.sendFile(join(dir.path,"sample.mp4")));
const server=app.listen(0,"127.0.0.1");
await once(server,"listening");
let browser,page;
try{
  store.configure(settings({targetUrl,railwayUrl,autoTrack:false}));
  for(let i=0;i<3;i++){
    if(i)await wait(2200);
    await poller.run();
    const error=poller.errorMessage;
    poller.cancel();
    assert.ok(!error,error);
  }
  const names=store.all().filter(p=>p.totalOnlineSeconds>0 || p.pointsCount>1)
    .sort((a,b)=>b.totalDistanceTraveled-a.totalDistanceTraveled).slice(0,2).map(p=>p.name);
  assert.ok(names.length,"No online players with enough observations");
  console.log("Independent DB",store.pointCount,"observations,",names.length,"selected");
  browser=await chromium.launch({executablePath,channel:executablePath?undefined:"chrome",headless:true});
  page=await browser.newPage({viewport:{width:1480,height:910},timezoneId:"Asia/Shanghai"});
  page.setDefaultTimeout(30000);
  const errors=[];
  page.on("pageerror",e=>{errors.push(e.message);console.error("Page error",e.message)});
  // Use real FileSystemWritableFileStream writes without opening an OS dialog.
  await page.addInitScript(()=>{
    // This benchmark injects faults specifically at the proxy. The offline
    // web benchmark exercises direct imagery and the CORS fallback separately.
    localStorage.setItem("mgis:railway-direct","off");
    window.showSaveFilePicker=async ({suggestedName})=>{
      const dir=await navigator.storage.getDirectory();
      return window.outputFile=await dir.getFileHandle(suggestedName,{create:true});
    };
  });
  let mode="normal",delayed=0;
  await page.route("**/api/tiles/**",async route=>{
    if(mode==="fail")return route.fulfill({status:503});
    if(mode==="slow"){delayed++;await wait(140)}
    await route.continue().catch(()=>{});
  });
  await page.goto("http://127.0.0.1:"+server.address().port);
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("轨迹回放").click();
  const aside=page.locator("aside:visible");
  for(const header of await aside.locator(".sideContent > details > summary").all())await header.click();
  await aside.getByRole("checkbox",{name:"铁路与站名"}).check();
  await button("纯色").click();
  await aside.getByLabel("轨迹颜色代码").fill("#ff9955");
  assert.equal(await aside.getByLabel("轨迹色板").inputValue(),"#ff9955");
  for(const label of ["铁路","轨迹"]){
    const control=aside.locator(".strokeControl").filter({hasText:label+"宽度"});
    await control.locator("summary").click();
    const pad=control.locator(".strokePad");
    await pad.scrollIntoViewIfNeeded();
    const box=await pad.boundingBox();
    await page.mouse.click(box.x+box.width*.5,box.y+box.height*2.5/11);
    assert.equal(await control.locator("output").innerText(),"150% · 80%");
    if(artifacts)await aside.screenshot({path:join(artifacts,label+"pad.png")});
    await control.locator("summary").click();
  }
  for(const name of names)await aside.getByLabel("选择玩家").selectOption(name);
  if(names.length>1){
    await aside.getByLabel(names[1]+"颜色代码",{exact:true}).fill("#ff66dd");
    assert.equal(await aside.getByLabel(names[1]+"色板",{exact:true}).inputValue(),"#ff66dd");
  }
  console.log("Stroke controls and colors verified");
  const seconds=page.getByLabel("时长",{exact:true}),rate=page.getByLabel("倍速",{exact:true});
  await page.waitForFunction(()=>!!document.querySelector('input[aria-label="时长"]:enabled'));
  await rate.fill("1");
  const length=Number(await seconds.inputValue());
  assert.ok(length>0);
  await rate.fill("0");
  assert.ok(await button("导出视频").isDisabled());
  await rate.fill("2.5");
  assert.ok(Math.abs(Number(await seconds.inputValue())-length/2.5)<.00001);
  await seconds.fill("1.25");
  assert.ok(Math.abs(Number(await rate.inputValue())-length/1.25)<.00001);
  const slider=page.getByLabel("播放时间");
  await slider.press("Home");
  const elapsed=await button("播放").evaluate(button=>new Promise(resolve=>{
    const input=document.querySelector('input[aria-label="播放时间"]');
    const start=performance.now();
    button.click();
    const check=()=>{
      const elapsed=performance.now()-start;
      if(input.value===input.max || elapsed>3000)resolve(Math.round(elapsed));
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }));
  console.log("1.25 s preview elapsed",elapsed,"ms");
  assert.ok(elapsed>=1190 && elapsed<1800);
  await aside.getByLabel("镜头跟随").selectOption(names[0]);
  const modal=page.getByRole("dialog");
  const open=async(h,fps)=>{
    await button("导出视频").click();
    await modal.getByLabel("分辨率").selectOption(String(h));
    await modal.getByLabel("帧率").selectOption(String(fps));
    await modal.locator("button.primary:enabled").waitFor();
  };
  const capture=async name=>{if(artifacts)await page.screenshot({path:join(artifacts,name+".png")})};
  await capture("replay");
  await open(720,24);
  await capture("options");
  mode="slow";
  const download=page.waitForEvent("download",{timeout:90000});
  const started=Date.now();
  await button("开始导出").click();
  const result=await Promise.race([download,modal.getByRole("alert").waitFor({timeout:90000}).then(async()=>{throw Error(await modal.innerText())})]);
  assert.ok(delayed>0);
  await result.saveAs(join(dir.path,"sample.mp4"));
  console.log("Browser download",result.suggestedFilename(),Date.now()-started,"ms,",delayed,"delayed tiles");
  async function decode(file,height,duration,fps){
    const bytes=file?Buffer.from(await page.evaluate(async()=>{
      const data=await window.outputFile.getFile();
      return new Uint8Array(await data.arrayBuffer()).toBase64();
    }),"base64"):readFileSync(join(dir.path,"sample.mp4"));
    const input=new Input({source:new BufferSource(bytes),formats:ALL_FORMATS});
    const sink=new EncodedPacketSink(await input.getPrimaryVideoTrack());
    const packets=await Array.fromAsync(sink.packets());
    const times=packets.map(p=>p.timestamp).sort((a,b)=>a-b);
    console.log("Frame count",packets.length,"at",fps,"fps");
    input.dispose();
    assert.equal(packets.length,Math.ceil(duration*fps));
    times.forEach((time,i)=>assert.ok(Math.abs(time-i/fps)<.001));
    const data=await page.evaluate(async file=>{
      const src=file?await window.outputFile.getFile():await fetch("/sample.mp4").then(r=>r.blob());
      const video=document.createElement("video");
      video.muted=true;
      const event=name=>new Promise((res,rej)=>{video.onerror=()=>rej(Error(video.error?.message));video.addEventListener(name,()=>res(),{once:true})});
      const ready=event("loadeddata");
      const url=URL.createObjectURL(src);
      video.src=url;
      await ready;
      const canvas=document.createElement("canvas");
      canvas.id="frame";
      canvas.width=video.videoWidth;canvas.height=video.videoHeight;
      canvas.style="position:fixed;inset:0;z-index:500;width:100vw;height:auto";
      document.body.append(canvas);
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const samples=[];
      for(const t of [.005,video.duration*.5,video.duration-.01]){
        const done=event("seeked");
        video.currentTime=t;
        await done;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const frame=new VideoFrame(video);
        const pts=frame.timestamp/1e6;
        ctx.drawImage(frame,0,0);
        frame.close();
        const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
        let map=0,labels=0,gold=0;
        for(let y=0;y<canvas.height;y+=2)for(let x=0;x<canvas.width;x+=2){
          const p=4*(y*canvas.width+x),[r,g,b]=[data[p],data[p+1],data[p+2]];
          const side=x>=canvas.width-Math.round(canvas.height*250/900);
          if(!side && y>canvas.height*.2 && y<canvas.height*.8 && Math.abs(r-16)+Math.abs(g-27)+Math.abs(b-40)>25)map++;
          if(side && y<canvas.height*.3 && r>170&&g>170&&b>170)labels++;
          if(side && y>canvas.height*.96 && r>185&&g>105&&b<140)gold++;
        }
        samples.push({map,labels,gold,pts});
      }
      URL.revokeObjectURL(url);
      return {duration:video.duration,width:canvas.width,height:canvas.height,bytes:src.size,samples};
    },file);
    console.log("Decoded",data);
    await capture("frame-"+height);
    await page.locator("#frame").evaluate(el=>el.remove());
    assert.equal(data.height,height);
    assert.equal(data.width,height*16/9);
    assert.ok(Math.abs(data.duration-duration)<.003);
    assert.ok(data.samples.every(s=>s.map>1000&&s.labels>80));
    assert.ok(data.samples[2].gold>data.samples[1].gold && data.samples[1].gold>data.samples[0].gold);
    return data.bytes;
  }
  await decode(false,720,1.25,24);
  mode="normal";
  await aside.getByLabel("铁路与站名",{exact:true}).check();
  await aside.getByLabel("地标与星门",{exact:true}).check();
  await aside.getByLabel("轨迹显示范围").selectOption("30");
  await button("放大").click();
  await wait(300);
  await seconds.fill("1.107");
  await open(1080,30);
  const choose=async()=>{
    await button("选择保存位置和文件名").click();
    await button("改用浏览器下载").waitFor();
  };
  await choose();
  await button("开始导出").click();
  await modal.waitFor({state:"hidden",timeout:90000});
  let size=await decode(true,1080,1.107,30);
  if(process.env.VIDEO_TEST_4K){
    await seconds.fill("0.3");
    await open(2160,60);
    await choose();
    await button("开始导出").click();
    await modal.waitFor({state:"hidden",timeout:90000});
    size=await decode(true,2160,.3,60);
  }
  await open(1080,30);
  await choose();
  mode="fail";
  await button("开始导出").click();
  await modal.getByRole("alert").waitFor();
  assert.match(await modal.innerText(),/底图/);
  mode="slow";
  await button("开始导出").click();
  await button("取消导出").click();
  await button("开始导出").waitFor();
  assert.equal(await page.evaluate(async()=>(await window.outputFile.getFile()).size),size);
  assert.deepEqual(errors,[]);
  console.log("Missing map rejected, cancel preserved destination");
}catch(error){
  console.error("Visible dialog",await page?.locator("dialog[open]").allTextContents());
  throw error;
}finally{
  await browser?.close();
  server.close();
  server.closeAllConnections();
  service.close();
  dir.remove();
}
