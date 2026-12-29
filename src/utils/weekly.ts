import {offsetMs,systemZone} from "./timeZone.ts";
import type {OnlineSession} from "../types.ts";
import {observedParts} from "../sessionTime.ts";

export function personalSteps(sessions:OnlineSession[]) {
  const edges:[number,number][]=[];
  for(const s of sessions){
    for(const [a,b] of observedParts(s))edges.push([a,1],[b,-1]);
  }
  let n=0;
  return edges.sort((a,b)=>a[0]-b[0]).map(([t,d]):[number,number]=>[t,(n+=d)>0?1:0]);
}

// Client civil time, weighted by real elapsed milliseconds. Repeated hours
// contribute twice, skipped hours have no denominator, partial hours stay partial.
export function weekly(steps:[number,number][],from:number,to:number,zone=systemZone()){
  const cells=Array.from({length:168},()=>({ms:0,weighted:0}));
  let i=0,value=0;
  for(let t=from;t<to;){
    const offset=offsetMs(t,zone), d=new Date(t+offset);
    const cell=cells[(d.getUTCDay()+6)%7*24+d.getUTCHours()];
    let end=Math.min(to,t+3600000-d.getUTCMinutes()*60000-d.getUTCSeconds()*1000-d.getUTCMilliseconds());
    if(offsetMs(end-1,zone)!==offset){
      let low=t;
      while(end-low>1){
        const mid=Math.floor((low+end)/2);
        if(offsetMs(mid,zone)===offset)low=mid;else end=mid;
      }
    }
    cell.ms+=end-t;
    while(i<steps.length && steps[i][0]<end){
      const [next,count]=steps[i++];
      if(next>t){cell.weighted+=(next-t)*value;t=next}
      value=count;
    }
    cell.weighted+=(end-t)*value;t=end;
  }
  return cells.map(c=>c.ms?c.weighted/c.ms:null);
}
