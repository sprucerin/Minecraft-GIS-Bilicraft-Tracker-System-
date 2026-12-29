import type {MapSource} from "../mapSource";
import {api} from "../utils/api";
import {readSources} from "../utils/capture";
import {videoSize} from "../utils/videoPlan";
import {fetchTile,TileMissing} from "./tileLoader";
import type {Bounds} from "./coordinates";
import {tileRequest} from "./tileGrid";
import {surface} from "./raster";

// A world border can extend into a strip of unpublished tiles. Check each
// side against the coarsest *native* flat imagery, not the padded zoom pyramid.
// Only look inwards from the published border. Never widen into a neighbour.
async function visibleBounds(source:MapSource,b:Bounds,signal:AbortSignal){
  const depth=source.nativeDepth??source.maxDepth;
  const span=source.tileSize*2**depth/source.scale;
  const tiles=new Map<string,Promise<ImageData|undefined>>();
  async function pixels(request:ReturnType<typeof tileRequest>){
    try{
      const {bitmap}=await fetchTile(request,signal);
      try{
        const ctx=surface(bitmap.width,bitmap.height);
        ctx.drawImage(bitmap,0,0);
        return ctx.getImageData(0,0,bitmap.width,bitmap.height);
      }finally{bitmap.close()}
    }catch(e){
      if(!(e instanceof TileMissing))throw e;
    }
  }

  async function edge(horizontal:boolean,low:boolean){
    const origin=horizontal?source.originX:source.originZ;
    const min=horizontal?b.minX:b.minZ,max=horizontal?b.maxX:b.maxZ;
    const cross=horizontal?(b.minZ+b.maxZ)/2-source.originZ:(b.minX+b.maxX)/2-source.originX;
    const fixed=Math.floor(cross/span);
    const start=low?Math.floor((min-origin)/span):Math.ceil((max-origin)/span)-1;
    const direction=low?1:-1;
    // Bound the request count even when the map is offline or misconfigured.
    for(let n=0;n<6;n++){
      signal.throwIfAborted();
      const cell=start+direction*n, base=origin+cell*span;
      if(base>=max || base+span<=min)break;
      const x=horizontal?cell:fixed,z=horizontal?fixed:cell;
      const request=tileRequest(source,[source.maxDepth-depth,x,z]);
      if(!tiles.has(request.url))tiles.set(request.url,pixels(request));
      const image=await tiles.get(request.url);
      if(!image)continue;
      const {data,width}=image;
      const line=Math.floor((cross/span-fixed)*width);
      for(let j=0;j<width;j++){
        const at=low?j:width-1-j;
        const idx=horizontal?line*width+at:at*width+line;
        if(data[4*idx+3]<128)continue;
        const value=base+(low?at:at+1)*span/width;
        return low?Math.max(value,min):Math.min(value,max);
      }
    }
    throw Error("未找到可用的地图边缘，请检查底图来源或取消全图范围");
  }
  const [minX,maxX,minZ,maxZ]=await Promise.all([edge(true,true),edge(true,false),edge(false,true),edge(false,false)]);
  return {minX,maxX,minZ,maxZ};
}

export async function videoBounds(world:string,signal:AbortSignal){
  const [{bounds},sources]=await Promise.all([
    api<{bounds?:Bounds}>("markers?world="+encodeURIComponent(world),{signal}),
    readSources(world,signal,false)
  ]);
  if(!bounds)throw Error("地图源未提供世界边界，请取消全图范围或检查 Dynmap 标记");
  videoSize(1080,bounds);
  for (const source of sources) {
    const stop=new AbortController();
    try {
      const rect=await visibleBounds(source,bounds,AbortSignal.any([signal,stop.signal]));
      videoSize(1080,rect);
      return rect;
    } catch (error) {
      signal.throwIfAborted();
      if(source===sources.at(-1))throw error;
    } finally { stop.abort(); }
  }
  throw Error("底图配置不可用");
}
