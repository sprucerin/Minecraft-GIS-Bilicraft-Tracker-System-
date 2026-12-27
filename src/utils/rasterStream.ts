import {temporalRaster,type RasterInput,type RasterFrame} from "./temporalRaster";

// One worker owns the sorted point indices and persistent heat field.
export function rasterStream(input:RasterInput,signal:AbortSignal){
  signal.throwIfAborted();
  if(typeof Worker==="undefined" || typeof OffscreenCanvas==="undefined"){
    const draw=temporalRaster(input);
    return {next:async(time:number)=>draw(time),dispose(){}};
  }
  const worker=new Worker(new URL("./temporalHeat.worker.ts",import.meta.url),{type:"module"});
  let initial:RasterInput|undefined=input;
  return {next(time:number){
    signal.throwIfAborted();
    return new Promise<RasterFrame>((resolve,reject)=>{
      const abort=()=>{worker.terminate();reject(signal.reason)};
      signal.addEventListener("abort",abort,{once:true});
      worker.onmessage=({data})=>{
        signal.removeEventListener("abort",abort);
        if(data.error)reject(Error(data.error));else resolve(data);
      };
      worker.onerror=()=>{
        signal.removeEventListener("abort",abort);
        reject(Error("热力图渲染失败，请降低分辨率后重试"));
      };
      worker.postMessage({time,initial},initial?[initial.rows.buffer]:[]);
      initial=undefined;
    });
  },dispose(){worker.terminate()}};
}
