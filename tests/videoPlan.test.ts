import test from "node:test";
import assert from "node:assert/strict";
import {worldBorder} from "../server/remote.ts";
import {temporalHeat} from "../src/utils/temporalHeat.ts";
import {density,heatCurves,heatMapper,type HeatMapping} from "../src/utils/density.ts";
import {continuousHeat,heatTime,heatBlend,heatSequence,heatWindows,panelWidth,videoExtent,videoSize} from "../src/utils/videoPlan.ts";
import {readFileSync} from "node:fs";

test("heat duration and speed stay linked, including limits for real transitions",()=>{
  const seconds=heatSequence(1000,1.5,4,{field:"seconds",value:"2"},15);
  assert.deepEqual(seconds,{start:1000,step:90000,count:4,end:361000,seconds:2,rate:180});
  assert.deepEqual(heatSequence(1000,1.5,4,{field:"rate",value:"180"},15),seconds);
  for(const count of [1,1.5,0,10001,NaN])assert.throws(()=>heatSequence(0,1,count,{field:"seconds",value:"1"},15));
  assert.throws(()=>heatSequence(0,10,9,{field:"seconds",value:"1"},15),/渐变/);
  assert.throws(()=>heatSequence(NaN,1,2,{field:"seconds",value:"1"},15));
  assert.throws(()=>heatSequence(0,Infinity,2,{field:"seconds",value:"1"},15));
});

test("video windows use half-open edges, preserve concurrent visits and carry a stay across cuts",()=>{
  const seq=heatSequence(10000,.1,4,{field:"seconds",value:"1"},15);
  const rows=new Float64Array([
    1,1,2,0,9999,10000, 2,1,2,1,12000,12005, 3,3,4,0,16000,22000, 4,5,6,0,34000,35000
  ]);
  assert.deepEqual(Array.from(heatWindows(rows,seq),xy=>[...xy]),[[1,2,1,2],[3,4],[3,4],[]]);
});

test("smooth blends visit every heatmap in order, even at non-divisible frame counts",()=>{
  for(const [frames,count] of [[15,8],[30,11],[47,9],[300,24],[3600,51]]){
    const progress=Array.from({length:frames},(_,i)=>{
      const {left,alpha}=heatBlend(i,frames,count);
      assert.ok(left>=0 && left+1<count && alpha>=0 && alpha<=1);
      return left+alpha;
    });
    assert.deepEqual(progress.filter(Number.isInteger),Array.from({length:count},(_,i)=>i));
    assert.deepEqual(progress,[...progress].sort((a,b)=>a-b));
  }
  assert.equal(heatBlend(1,5,2).alpha,.15625);
});

test("only the chosen world's marker controls the full view, with even dimensions and no padding",()=>{
  assert.equal(worldBorder("A",{}),undefined);
  assert.equal(worldBorder("A",{_worldborder_A:{x:[0,1],z:[1,Infinity]}}),undefined);
  const b=worldBorder("A",{_worldborder_B:{x:[1,2],z:[2,3]},_worldborder_A:{
    x:[-62.5,537.5,537.5,-62.5],z:[1,1,801,801]}});
  assert.deepEqual(b,{minX:-62.5,maxX:537.5,minZ:1,maxZ:801});
  assert.equal(panelWidth(720),200);
  assert.deepEqual(videoSize(720,b),{width:740,height:720});
  assert.deepEqual(videoSize(720),{width:1280,height:720});
  assert.deepEqual(videoSize(720,{...b,maxX:1537.5}),{width:1280,height:562});
  const rect={...b,maxX:641.1};
  const size=videoSize(1080,rect);
  const width=size.width-panelWidth(size.height), height=size.height;
  const {center,x,y,w,h,resolution}=videoExtent(rect,width,height);
  assert.equal(width%2+height%2,0);
  assert.ok(Math.abs(center[0]-w*resolution/2-rect.minX)<1e-8);
  assert.equal(-center[1]+h*resolution/2,rect.maxZ);
  assert.ok(Math.abs(2*x+w-width)<1e-8 && Math.abs(2*y+h-height)<1e-8);
});

test("continuous playback links duration to the changing part of the interval",()=>{
  const seconds={field:"seconds",value:"10"} as const;
  const acc=continuousHeat("accumulate",0,120000,seconds,.5,0,1);
  assert.equal(heatTime(acc,0),30000);
  assert.equal(heatTime(acc,1),119999);
  assert.equal(acc.rate,9);
  const trail=continuousHeat("trail",0,120000,{field:"rate",value:"12"},10,4,3);
  assert.equal(trail.seconds,10);
  assert.equal(trail.halfLifeMs,4000);
  assert.equal(heatTime(trail,.5),60000);
  assert.throws(()=>continuousHeat("trail",0,1000,seconds,0,0,1));
  assert.throws(()=>continuousHeat("accumulate",0,1000,seconds,1,1,1));
  assert.throws(()=>continuousHeat("trail",0,1000,seconds,0,1,NaN));
});

// Two players at exactly the same location but different times. The packet
// is deliberately out of order and the first visit lasts across several frames.
const rows=new Float64Array([2,4.5,4.5,1,2500,2500, 1,4.5,4.5,0,1000,2300, 3,13.5,4.5,0,3000,3500]);
const options={bounds:{minX:0,maxX:20,minZ:0,maxZ:12},width:20,height:12,radius:3,intensity:100,gain:1};
function sample(halfLifeMs:number){
  const field=temporalHeat(rows,{...options,halfLifeMs});
  const image=new Uint8Array(240);
  return (time:number)=>{
    const count=field.advance(time,(pixel,level)=>image[pixel]=level);
    return {image,first:image[84],last:image[93],count};
  };
}

test("accumulation adds each visit once and matches a single heatmap of the entire history",()=>{
  const at=sample(Infinity);
  assert.equal(at(999).first,0);
  assert.equal(at(1000).first,128);
  assert.equal(at(2200).first,128);
  assert.equal(at(2500).first,191);
  const result=at(5000);
  assert.equal(result.count,3);
  const all=density(new Float32Array([4.5,4.5,4.5,4.5,13.5,4.5]),0,0,1,1,20,12,3,100);
  result.image.forEach((v,i)=>assert.equal(v,all.alpha(i%20,Math.floor(i/20))));
});

test("every video mapping is applied after summing and aging the original point contributions",()=>{
  const custom:HeatMapping={preset:"sqrt",points:[{x:0,y:49},{x:36,y:136},{x:255,y:198}]};
  for(const curve of [...heatCurves,custom]){
    const field=temporalHeat(rows,{...options,curve,halfLifeMs:Infinity});
    const image=new Uint8Array(240);
    const write=(pixel:number,level:number)=>image[pixel]=level;
    field.advance(1500,write);
    field.advance(3500,write);
    const all=density(new Float32Array([4.5,4.5,4.5,4.5,13.5,4.5]),0,0,1,1,20,12,3,100,curve);
    image.forEach((v,i)=>assert.equal(v,all.alpha(i%20,Math.floor(i/20))));
    const trail=temporalHeat(rows,{...options,curve,halfLifeMs:1000});
    trail.advance(2000,write);
    trail.advance(3000,write);
    assert.equal(image[84],heatMapper(curve)(Math.LN2*(.25+2**-.5)));
    trail.advance(60000,write);
    assert.equal(image.some(Boolean),false);
  }
});

test("point ages, not frame rate or window boundaries, control trailing heat",()=>{
  const at=sample(1000);
  const level=(weight:number)=>Math.round(255*(1-2**(-weight)));
  assert.equal(at(1000).first,level(1));
  assert.equal(at(2000).first,level(.5));
  assert.equal(at(2500).first,level(1+2**-1.5));
  const result=at(3000);
  assert.equal(result.first,level(.25+2**-.5));
  assert.equal(result.last,level(1));
  assert.deepEqual(result,sample(1000)(3000));
  assert.equal(at(60000).image.some(Boolean),false);
  assert.throws(()=>at(1000));
});

test("the public site only forwards reads to the visitor listener without a login challenge",()=>{
  const site=readFileSync(new URL("../deploy/Caddyfile.public.example",import.meta.url),"utf8");
  assert.doesNotMatch(site,/basic_auth|:3001|credentials/);
  assert.match(site,/reverse_proxy 127\.0\.0\.1:3000/);
  assert.match(site,/@write not method GET HEAD\s+respond @write 405/);
  for(const header of ["header_up -Cookie","header_up -Authorization","header_down -Set-Cookie"])
    assert.ok(site.includes(header));
});
