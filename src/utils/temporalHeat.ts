import type {Bounds} from "../map/coordinates.ts";
import {heatKernel,heatMapper,type HeatMapping} from "./density.ts";

export type FieldOptions={
  bounds:Bounds; width:number; height:number; radius:number; intensity:number;
  halfLifeMs:number; gain:number; curve?:HeatMapping;
};

// Input is the fixed six-column feed. A merged stationary observation is one
// event at its actual creation time. Never interpolate a path between samples.
export function temporalHeat(rows:Float64Array,options:FieldOptions){
  const {bounds,width,height,radius,intensity,halfLifeMs,gain,curve}=options;
  const order=Uint32Array.from({length:rows.length/6},(_,i)=>6*i);
  order.sort((a,b)=>rows[a+4]-rows[b+4]);
  const sx=width/(bounds.maxX-bounds.minX),sz=height/(bounds.maxZ-bounds.minZ);
  const pad=Math.ceil(radius)*2+2,stride=width+2*pad;
  const {offsets,weights}=heatKernel(radius,intensity,stride);
  const mapLevel=heatMapper(curve);
  const depth=new Float32Array(stride*(height+2*pad));
  const pending=new Uint32Array(depth.length),queued=new Uint8Array(depth.length);
  const fading=Number.isFinite(halfLifeMs);
  let length=0, cursor=0, previous=-Infinity;

  // In accumulation mode only changed pixels are queued. For trails retain
  // the live set until the remaining energy is below visible precision.
  function stamp(center:number,power:number){
    if(power<=0)return;
    for(let k=0;k<offsets.length;k++){
      const i=center+offsets[k];
      if(!queued[i]){pending[length++]=i;queued[i]=1}
      depth[i]+=power*weights[k];
    }
  }

  function advance(time:number,write:(pixel:number,level:number)=>void){
    if(time<previous)throw Error("热力图时间不能倒退");
    // exp(a+b) = exp(a)*exp(b). Aging the summed optical depth is exactly
    // equivalent to aging every past sample, even for coincident players.
    if(fading && length){
      const factor=2**((previous-time)/halfLifeMs);
      for(let j=0;j<length;j++)depth[pending[j]]*=factor;
    }
    previous=time;
    while(cursor<order.length && rows[order[cursor]+4]<=time){
      const i=order[cursor++];
      const u=(rows[i+1]-bounds.minX)*sx, v=(rows[i+2]-bounds.minZ)*sz;
      if(u < -radius || v < -radius || u>width+radius || v>height+radius)continue;
      // Birth can fall between video frames. Do not quantize to the frame time.
      const power=fading?gain*2**((rows[i+4]-time)/halfLifeMs):gain;
      if(power<1e-12)continue;
      const x=Math.floor(u-.5),y=Math.floor(v-.5),fx=u-.5-x,fy=v-.5-y;
      const center=(y+pad)*stride+x+pad;
      stamp(center,power*(1-fx)*(1-fy));
      stamp(center+1,power*fx*(1-fy));
      stamp(center+stride,power*(1-fx)*fy);
      stamp(center+stride+1,power*fx*fy);
    }
    let keep=0;
    for(let j=0;j<length;j++){
      const i=pending[j], value=depth[i];
      const x=i%stride-pad,y=Math.floor(i/stride)-pad;
      if(x<0 || y<0 || x>=width || y>=height){depth[i]=0;queued[i]=0;continue}
      const level=fading && value<1e-6 ? 0 : mapLevel(value);
      write(y*width+x,level);
      if(fading && value>=1e-6)pending[keep++]=i;
      else {
        if(fading)depth[i]=0;
        queued[i]=0;
      }
    }
    length=keep;
    return cursor;
  }
  return {advance};
}
