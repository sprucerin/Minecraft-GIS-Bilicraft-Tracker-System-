import type {HeatStyle} from "./renderHeat.ts";
import {getPaletteGradientLUT} from "./heatmapBaker.ts";
import {temporalHeat,type FieldOptions} from "./temporalHeat.ts";

export type RasterInput={rows:Float64Array;options:FieldOptions;palette:HeatStyle["colorPalette"]};
export type RasterFrame={image:ImageBitmap;count:number};

export function temporalRaster({rows,options,palette}:RasterInput){
  const field=temporalHeat(rows,options);
  const {width,height}=options;
  const canvas=typeof OffscreenCanvas!=="undefined"?new OffscreenCanvas(width,height):document.createElement("canvas");
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext("2d") as CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D|null;
  const lut=getPaletteGradientLUT(palette);
  if(!ctx || !lut)throw Error("无法创建热力图画布，请降低分辨率");
  const frame=ctx.createImageData(width,height);
  const pixels=new Uint32Array(frame.data.buffer), colors=new Uint32Array(lut.buffer,lut.byteOffset,256);
  const write=(pixel:number,level:number)=>{pixels[pixel]=level?colors[level]:0};
  return (time:number)=>{
    const count=field.advance(time,write);
    ctx.putImageData(frame,0,0);
    return {image:canvas,count};
  };
}
