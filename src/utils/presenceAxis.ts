import {local,offsetMs} from "./timeZone.ts";

const day=86400000;
const intervals=[1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200,10800,14400,21600,28800,43200].map(s=>s*1000);

// Keep spacing proportional to elapsed time, even on a 23- or 25-hour day.
// The daily boundaries come from the same zoned calendar as the aggregates.
export function presenceAxis(from:number,to:number,midnights:number[],zone:string,width:number){
  const span=to-from;
  const spacing=span>=day && span<5*day?88:64;
  const slots=Math.max(2,Math.min(24,Math.floor(width/spacing)));
  const step=intervals.find(ms=>ms>=span/slots);
  const ticks:{time:number;text:string}[]=[];
  if(!span)return [{time:from,text:local(from,zone).slice(11,19)}];
  if(step){
    // Re-align at each tick for non-whole-hour zones and clock changes.
    for(let t=from;t<=to;){
      const remainder=((t+offsetMs(t,zone))%step+step)%step;
      if(remainder){t+=step-remainder;continue}
      const wall=local(t,zone),clock=wall.slice(11,step<60000?19:16);
      const text=span>=day && clock==="00:00"?wall.slice(5,10):clock;
      ticks.push({time:t,text});
      t+=step;
    }
  }else{
    const dates=local(from,zone).endsWith("T00:00:00.000")?[from,...midnights]:midnights;
    const stride=Math.max(1,Math.ceil(dates.length/(slots+1)));
    for(let i=0;i<dates.length;i+=stride){
      const time=dates[i];
      ticks.push({time,text:local(time,zone).slice(span>365*day?0:5,10)});
    }
  }
  if(!ticks.length)ticks.push({time:from,text:local(from,zone).slice(11,19)});
  return ticks;
}
