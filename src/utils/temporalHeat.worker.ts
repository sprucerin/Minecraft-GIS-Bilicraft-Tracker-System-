import {temporalRaster,type RasterInput} from "./temporalRaster";

let draw:ReturnType<typeof temporalRaster>|undefined;

self.onmessage=({data}:{data:{time:number;initial?:RasterInput}})=>{
  try{
    if(data.initial)draw=temporalRaster(data.initial);
    if(!draw)throw Error("缺少热力点");
    const frame=draw(data.time);
    const image=(frame.image as OffscreenCanvas).transferToImageBitmap();
    self.postMessage({image,count:frame.count},{transfer:[image]});
  }catch(e){self.postMessage({error:String(e)})}
};
