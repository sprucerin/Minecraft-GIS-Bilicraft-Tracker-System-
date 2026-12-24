import assert from "node:assert/strict";
import test from "node:test";
import {playbackAxis,frame} from "../src/utils/track.ts";
import {videoClock,replayTiming} from "../src/utils/replayTiming.ts";
import {followCamera} from "../src/map/replayScene.ts";

test("duration and multiplier follow the trimmed axis and retain the user's chosen field",()=>{
  const sessions=[1000,91000].map(startTime=>({id:String(startTime),playerName:"p",world:"A",
    startTime,endTime:startTime+10000,durationSeconds:10,distance:0}));
  const online=playbackAxis(1000,101000,sessions,true);
  const full=playbackAxis(1000,101000,sessions,false);
  const input={field:"seconds",value:"7.3"} as const;
  const timed=replayTiming(online.length,input)!;
  assert.equal(timed.seconds,7.3);
  assert.equal(timed.rate,20/7.3);
  assert.equal(replayTiming(full.length,input)?.rate,100/7.3);
  assert.deepEqual(replayTiming(online.length,{field:"rate",value:"2.5"}),{seconds:8,rate:2.5});
  assert.equal(online.time(online.length*videoClock(8,30).frame(120).progress),91000);
  for(const value of ["","0","-1","NaN","Infinity","1e-321"]){
    assert.equal(replayTiming(online.length,{field:"seconds",value}),null);
    assert.equal(replayTiming(full.length,{field:"rate",value}),null);
  }
  assert.equal(replayTiming(0,input),null);
});

test("video timestamps cover both endpoints and the exact requested length, including partial frames",()=>{
  for(const fps of [15,24,25,30,50,60]){
    for(const duration of [.11,1.25,8.017,123.456,3600]){
      const {frames,frame}=videoClock(duration,fps);
      assert.equal(frames,Math.ceil(duration*fps));
      assert.equal(frame(0).progress,0);
      assert.equal(frame(frames-1).progress,1);
      const last=frame(frames-1);
      assert.ok(Math.abs(last.timestamp+last.duration-duration)<1e-9);
      for(const i of [1,Math.floor(frames/2),frames-1]){
        const before=frame(i-1),now=frame(i);
        assert.ok(now.progress>before.progress && now.duration>0);
        assert.ok(Math.abs(now.timestamp-before.timestamp-before.duration)<1e-9);
        assert.ok(Math.abs(now.timestamp-i/fps)<.000001);
      }
    }
  }
  assert.equal(videoClock(4/24,24).frames,4);
  assert.throws(()=>videoClock(1/24,24),/两帧/);
  assert.throws(()=>videoClock(.001,24),/两帧/);
  assert.throws(()=>videoClock(Infinity,24),/时长/);
});

test("preview and export follow the same player, exclude gaps and only expand a group when necessary",()=>{
  const at=(x:number,z:number)=>frame([{x,z,y:0,timestamp:1,endTime:2,world:"A",sessionStart:1,repeatCount:0}],1,50)!;
  const cursors=[at(-200,45),at(1800,-205),null,{...at(8000,-5000),gap:true}];
  const size=[1140,700];
  assert.equal(followCamera(cursors,undefined,size,1),undefined);
  assert.equal(followCamera(cursors,3,size,1),undefined);
  assert.deepEqual(followCamera(cursors,0,size,1),{center:[-200,-45],resolution:1});
  assert.deepEqual(followCamera(cursors,"all",size,1),{center:[800,80],resolution:2.2});
  assert.deepEqual(followCamera(cursors,"all",size,4),{center:[800,80],resolution:4});
});
