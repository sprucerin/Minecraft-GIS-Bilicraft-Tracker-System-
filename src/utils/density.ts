export const heatCurves = ["exponential", "linear", "log", "sqrt", "smoothstep", "square"] as const;
export type HeatCurve = typeof heatCurves[number];
export const defaultHeatCurve = "exponential";
export type HeatKnot = {x:number; y:number};
export type HeatMapping = HeatCurve | {preset:HeatCurve; points:HeatKnot[]};

// At depth 4 the original curve is already at 98% of the palette. Use a
// fixed scale so pans, export tiles and video frames never renormalize it.
export const fullHeatDepth = 4;
function presetValue(depth: number, curve: HeatCurve) {
  if (depth <= 0) return 0;
  if (curve === "exponential") return -Math.expm1(-depth) * 255;
  if (depth >= fullHeatDepth) return 255;
  const t = depth / fullHeatDepth;
  switch (curve) {
    case "linear": return 255 * t;
    case "log": return 255 * Math.log1p(99 * t) / Math.log(100);
    case "sqrt": return 255 * Math.sqrt(t);
    case "smoothstep": return 255 * t * t * (3 - 2 * t);
    case "square": return 255 * t * t;
  }
}

export function heatLevel(depth:number,curve:HeatCurve=defaultHeatCurve){
  return Math.round(presetValue(depth,curve));
}

export function heatInput(depth:number){
  return Math.min(255,Math.round(depth * (255/fullHeatDepth)));
}

export function curvePoints(curve:HeatMapping):HeatKnot[]{
  return typeof curve==="string"
    ? [{x:0,y:0},{x:255,y:heatLevel(fullHeatDepth,curve)}] : curve.points;
}

// Interpolate in the preset's continuous output space. This preserves the
// underlying curve between anchors. Harmonic tangents avoid overshooting at
// local extrema, including deliberately reversed segments.
export function heatMapper(curve:HeatMapping=defaultHeatCurve){
  if(typeof curve==="string")return (depth:number)=>heatLevel(depth,curve);
  const {preset,points}=curve;
  const project=(x:number)=>presetValue(x*fullHeatDepth/255,preset);
  const xs=points.map(p=>project(p.x));
  const slopes=points.slice(1).map((p,i)=>(p.y-points[i].y)/(xs[i+1]-xs[i]));
  const tangent=points.map((_,i)=>{
    if(i===0)return slopes[0];
    if(i===slopes.length)return slopes[i-1];
    const a=slopes[i-1],b=slopes[i];
    return a*b>0 ? 2*a*b/(a+b) : 0;
  });
  // Compile once per raster, retaining sub-bin precision for faint trails.
  const steps=255*16, lut=new Uint8ClampedArray(steps+1);
  for(let k=0,i=0;k<=steps;k++){
    const x=k/16;
    while(x>points[i+1].x)i++;
    const span=xs[i+1]-xs[i],t=(project(x)-xs[i])/span;
    const a=points[i].y,b=points[i+1].y;
    lut[k]=Math.round(a+(b-a)*t*t*(3-2*t)+span*t*(1-t)*((1-t)*tangent[i]-t*tangent[i+1]));
  }
  // Empty pixels must stay transparent even if the black point is lifted.
  return (depth:number)=>depth<=0 ? 0 : lut[Math.min(steps,Math.round(depth*(steps/fullHeatDepth)))];
}

// Pixel centres, not whole blocks, define the grid. Splat a position into its
// four neighbouring centres, preserving the total number of samples.
// Source-over alpha is 1 - product(1 - opacity). In log-transmittance space
// this is a sum, so coincident samples require only one radial stamp.

// Add optical depths before applying the palette, for both snapshots and video.
export function heatKernel(radius:number,intensity:number,stride:number){
  const opacity = Math.min(.9, .005 * Math.max(1, intensity));
  const reach=Math.ceil(radius), offsets:number[]=[],weights:number[]=[];
  for(let y=-reach;y<=reach;y++)for(let x=-reach;x<=reach;x++){
    const t=Math.hypot(x,y)/radius;
    if(t>=1)continue;
    const a = t <= .35 ? 1 - .25 * t / .35 : t <= .7 ? .75 - .5 * (t - .35) / .35 : .25 * (1 - t) / .3;
    offsets.push(y*stride+x);
    weights.push(-Math.log1p(-a*opacity));
  }
  return {offsets,weights};
}

export function density(points: Float32Array, left: number, top: number, sx: number, sz: number, width: number, height: number, radius: number, intensity: number, curve?: HeatMapping) {
  // Very broad gradients can be sampled more sparsely before interpolation.
  // Keep the output dimensions and the radius in world coordinates unchanged.
  const step = Math.max(1, Math.floor(radius / 12));
  const r = radius / step,
    reach = Math.ceil(r),
    pad = reach + 1;
  const w = Math.ceil(width / step) + 2 * pad + 1,
    h = Math.ceil(height / step) + 2 * pad + 1;
  // Guard both ends of the accumulator for stamps just outside the image.
  // Shifting offsets once avoids a bounds check per kernel contribution.
  const guard = reach * (w + 1);
  const hit = new Float32Array(w * h),
    fog = new Float32Array(w * h + 2 * guard);
  let count = 0;
  for (let i = 0; i < points.length; i += 2) {
    const u = (points[i] - left) * sx,
      v = (points[i + 1] - top) * sz;
    if (u < -radius || v < -radius || u > width + radius || v > height + radius) continue;
    const px = u / step + pad - .5,
      pz = v / step + pad - .5;
    const x = Math.floor(px),
      z = Math.floor(pz);
    const fx = px - x,
      fz = pz - z,
      a = z * w + x;
    hit[a] += (1 - fx) * (1 - fz);
    hit[a + 1] += fx * (1 - fz);
    hit[a + w] += (1 - fx) * fz;
    hit[a + w + 1] += fx * fz;
    count++;
  }
  const {offsets,weights}=heatKernel(r,intensity,w);
  for (let i = 0; i < hit.length; i++) {
    const n = hit[i];
    if (!n) continue;
    for (let k = 0; k < offsets.length; k++) fog[guard + i + offsets[k]] += n * weights[k];
  }
  const level=heatMapper(curve);
  function depth(x: number, y: number) {
    const u = (x + .5) / step + pad - .5,
      v = (y + .5) / step + pad - .5;
    const i = Math.floor(u),
      j = Math.floor(v),
      offset = guard + j * w + i;
    let value = fog[offset];
    if (step > 1) {
      const fx = u - i,
        fy = v - j;
      value = (value * (1 - fx) + fog[offset + 1] * fx) * (1 - fy) + (fog[offset + w] * (1 - fx) + fog[offset + w + 1] * fx) * fy;
    }
    return value;
  }
  return {count,depth,level,alpha:(x:number,y:number)=>level(depth(x,y))};
}
