import {
  BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget,
  WebMOutputFormat, canEncodeVideo, type StreamTargetChunk
} from "mediabunny";
import {download} from "../utils/api";
import {videoClock} from "../utils/replayTiming";
import {videoScene} from "./videoScene";
import type {ReplayJob} from "./replayScene";
import {surface} from "./raster";

type Size = {width:number; height:number; fps:number};

export async function videoProfile({width,height,fps}:Size) {
  if(typeof VideoEncoder==="undefined" || typeof VideoFrame==="undefined")
    throw Error("当前浏览器无法编码视频，请用新版 Chrome 或 Edge 打开本机地址或 HTTPS 页面");
  for (const codec of ["avc","vp9","vp8"] as const) {
    if(await canEncodeVideo(codec,{width,height,frameRate:fps,quality:QUALITY_HIGH})){
      const extension=codec==="avc"?"mp4":"webm";
      return {codec,extension,mime:"video/"+extension,width,height,fps};
    }
  }
  throw Error("设备不支持此分辨率和帧率的编码，请降低设置后重试");
}

export type Profile = Awaited<ReturnType<typeof videoProfile>>;

export async function encodeVideo(job:ReplayJob,profile:Profile,file:FileSystemFileHandle|undefined,
  name:string,signal:AbortSignal,report:(done:number,total:number)=>void){
  const {width,height,fps,codec,mime}=profile;
  const clock=videoClock(job.seconds,fps);
  const ctx=surface(width,height);
  const scene=videoScene(ctx,job,signal);
  let stream:FileSystemWritableFileStream|undefined;
  let output:Output|undefined;
  try {
    signal.throwIfAborted();
    stream=await file?.createWritable();
    signal.throwIfAborted();
    // Only commit the browser's staging file after the muxer has finalized.
    // The target may seek backwards to finish an MP4 header.
    const target=stream ? new StreamTarget(new WritableStream<StreamTargetChunk>({
      write:chunk=>stream!.write(chunk)
    }),{chunked:true,chunkSize:4*1024**2}) : new BufferTarget();
    if(target instanceof BufferTarget)target.on("write",({end})=>{
      if(end>256*1024**2)throw Error("浏览器下载超过 256 MiB，请改用指定保存位置或缩短视频");
    });
    output=new Output({
      format:codec==="avc"?new Mp4OutputFormat({fastStart:false}):new WebMOutputFormat(),
      target
    });
    const source=new CanvasSource(ctx.canvas,{codec,quality:QUALITY_HIGH,keyFrameInterval:2});
    output.addVideoTrack(source);
    await output.start();
    let last=performance.now();
    for(let i=0;i<clock.frames;i++){
      signal.throwIfAborted();
      const f=clock.frame(i);
      await scene.draw(f.progress);
      signal.throwIfAborted();
      // Mediabunny applies encoder backpressure. Tile waits never advance the clock.
      await source.add(f.timestamp,f.duration);
      if(performance.now()-last>100 || i===clock.frames-1){
        report(i+1,clock.frames);
        await new Promise(resolve=>setTimeout(resolve,0));
        last=performance.now();
      }
    }
    signal.throwIfAborted();
    source.close();
    await output.finalize();
    signal.throwIfAborted();
    if(stream){
      await stream.close();
      stream=undefined;
    }else if(target instanceof BufferTarget && target.buffer){
      download(new Blob([target.buffer],{type:mime}),name);
    }
  } finally {
    if(output?.state==="started")await output.cancel().catch(()=>{});
    await stream?.abort().catch(()=>{});
    scene.dispose();
    ctx.canvas.width=ctx.canvas.height=1;
  }
}
