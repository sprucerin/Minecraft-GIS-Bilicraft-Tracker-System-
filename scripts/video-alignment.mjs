// Offline pixel regression. No user database or external map service.
import {createServer} from "vite";
import {chromium} from "playwright-core";
import {mkdtempDisposableSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";

const temp=mkdtempDisposableSync(join(tmpdir(),"mgis-video-test-"));
const vite=await createServer({cacheDir:temp.path,server:{host:"127.0.0.1",hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:[]}});
let browser;
try{
  await vite.listen();
  const executablePath=process.env.CHROME_PATH;
  browser=await chromium.launch({executablePath,channel:executablePath?undefined:"chrome"});
  const page=await browser.newPage({deviceScaleFactor:1.5});
  await page.route("**/probe",route=>route.fulfill({contentType:"text/html",body:"<!doctype html>"}));
  await page.goto(vite.resolvedUrls.local[0]+"probe");
  const result=await page.evaluate(async()=>{
    const {videoScene}=await import("/src/map/videoScene.ts");
    const {videoProfile,encodeVideo}=await import("/src/map/encodeVideo.ts");
    const {videoSize,panelWidth}=await import("/src/utils/videoPlan.ts");
    const {defaultLayers}=await import("/src/map/vectors.ts");
    const {playbackAxis}=await import("/src/utils/track.ts");
    const world="Paralon",name="A",snapshotId="test";
    const points=[[6896,-3696],[13248,-9488]];
    const trajectory=points.map(([x,z],i)=>({x,z,y:64,timestamp:i*1000,endTime:i*1000,sessionStart:0,world}));
    // A reference tile with two blue squares centred exactly at known world coordinates.
    const tile=document.createElement("canvas");
    tile.width=tile.height=2048;
    const ink=tile.getContext("2d");
    ink.fillRect(0,0,2048,2048);
    ink.fillStyle="blue";
    for(const [x,z] of points)ink.fillRect(x/16-32,(z+18000)/16-32,64,64);
    const png=await new Promise(resolve=>tile.toBlob(resolve));
    const source={key:"test",kind:"dynmap",world,scale:1/16,tileSize:2048,maxDepth:0,originX:0,originZ:-18000};
    const header=new TextEncoder().encode(JSON.stringify({snapshotId,timed:true}));
    const offset=8+Math.ceil(header.length/8)*8;
    const feed=new ArrayBuffer(offset+2*6*8);
    new DataView(feed).setUint32(0,header.length,true);
    new Uint8Array(feed,8).set(header);
    new Float64Array(feed,offset).set(points.flatMap(([x,z],i)=>[i+1,x,z,0,0,999]));
    window.fetch=async url=>{
      if(url.startsWith("/api/basemap?"))return Response.json({sources:[source]});
      if(url.startsWith("/api/tiles/"))return new Response(png);
      if(url.startsWith("/api/heatmap/live?"))return new Response(feed);
      throw Error("Unexpected request "+url);
    };
    const camera={world,width:1050,height:800,resolution:12,view:{x:10300,z:-6700}};
    const layers={...defaultLayers,light:100,heatAlpha:100,grid:false};
    const style={roster:[{name}],trackWidth:100,trackAlpha:100,mode:"solid",solid:"#ff0000",
      speed:{speed:50,threshold:60},trail:"past",smooth:true};
    const replay={records:[{name,trajectory,sessions:[]}],axis:playbackAxis(0,1000,[],false),style};
    const heat={snapshotId,players:[],heat:{radius:36,intensity:100,colorPalette:"flame"},
      start:0,end:1000,step:500,count:2,initialMs:0,halfLifeMs:5000,gain:2};
    const failures=[];
    let checks=0;
    // Also verify the actual last frame after encoding, including the route
    // between the two markers. The selected aspect used to rescale vectors.
    async function decode(job,ctx){
      const {width,height}=ctx.canvas;
      const profile=await videoProfile({width,height,fps:15});
      const dir=await navigator.storage.getDirectory();
      const file=await dir.getFileHandle("test."+profile.extension,{create:true});
      await encodeVideo({...job,seconds:.2},profile,file,file.name,new AbortController().signal,()=>{});
      const video=document.createElement("video");
      const url=URL.createObjectURL(await file.getFile());
      const wait=name=>new Promise((resolve,reject)=>{
        video.addEventListener(name,resolve,{once:true});
        video.onerror=()=>reject(Error(video.error.message));
      });
      try{
        const ready=wait("loadeddata");
        video.src=url;
        await ready;
        const done=wait("seeked");
        video.currentTime=video.duration-.01;
        await done;
        const frame=new VideoFrame(video);
        try{ctx.drawImage(frame,0,0)}finally{frame.close()}
      }finally{URL.revokeObjectURL(url)}
    }
    async function check(preset,full,mode,follow,encoded=false){
      const {width,height}=videoSize(preset,full),w=width-panelWidth(height);
      const c=document.createElement("canvas");
      c.width=width;c.height=height;
      const ctx=c.getContext("2d",{willReadFrequently:true});
      const job={base:true,vectors:{},camera,layers,rate:1,full,
        ...(!mode?{...replay,follow}:{...heat,mode})};
      const scene=videoScene(ctx,job,new AbortController().signal);
      const resolution=camera.resolution*Math.max(camera.width/w,camera.height/height);
      try{
        if(encoded)await decode(job,ctx);
        for(const i of encoded?[1]:[0,1]){
          if(!encoded)await scene.draw(i,i*2,3);
          const [x,z]=points[i];
          const u=full?w*(x-full.minX)/(full.maxX-full.minX):w/2+(follow===0?0:(x-camera.view.x)/resolution);
          const v=full?height*(z-full.minZ)/(full.maxZ-full.minZ):height/2+(follow===0?0:(z-camera.view.z)/resolution);
          const sample=ctx.getImageData(Math.floor(u)-2,Math.floor(v)-2,5,5).data;
          let red=0;
          for(let j=0;j<sample.length;j+=4)red=Math.max(red,sample[j]);
          const blue=ctx.getImageData(Math.round(u+13*Math.min(w,height)/900),Math.round(v),1,1).data[2];
          checks++;
          if(red<80 || blue<100)failures.push({mode:mode??"track",encoded,follow,w,height,i,u,v,red,blue});
          if(full && i && !mode){
            const mx=w*((points[0][0]+x)/2-full.minX)/(full.maxX-full.minX);
            const my=height*((points[0][1]+z)/2-full.minZ)/(full.maxZ-full.minZ);
            const route=ctx.getImageData(Math.floor(mx)-1,Math.floor(my)-1,3,3).data;
            checks++;
            if(!route.some((c,j)=>j%4===0 && c>80))failures.push({line:true,encoded,w,height,mx,my});
          }
        }
      }finally{scene.dispose()}
    }
    const portrait={minX:1000,maxX:20950,minZ:-16800,maxZ:5600};
    const wide={minX:1150,maxX:19350,minZ:-12000,maxZ:0};
    for(const preset of [720,1080,1440,2160]){
      for(const full of [portrait,wide,undefined])await check(preset,full,null,0);
    }
    await check(1080,undefined,null);
    await check(1080,portrait,null,0,true);
    for(const mode of ["blend","trail","accumulate"]){
      for(const full of [portrait,wide,undefined])await check(1080,full,mode);
      await check(1080,portrait,mode,undefined,true);
    }
    return {checks,failures};
  });
  console.log("Video position checks",result.checks,result.failures);
  assert.equal(result.failures.length,0);
}finally{
  await browser?.close();
  await vite.close();
  temp.remove();
}
