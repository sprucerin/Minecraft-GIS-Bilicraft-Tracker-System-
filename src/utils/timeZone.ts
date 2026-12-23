// Display preferences belong to this browser. All recorded times stay in Unix ms.
export const zoneKey="minecraft-gis.display-zone";
export const systemZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function formatters(zone:string) {
  const options={timeZone:zone,hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"} as const;
  const full={...options,year:"numeric",month:"2-digit",day:"2-digit"} as const;
  return {
    zone,
    clock:new Intl.DateTimeFormat("zh-CN",options),
    date:new Intl.DateTimeFormat("zh-CN",full),
    offset:new Intl.DateTimeFormat("en-US",{timeZone:zone,timeZoneName:"longOffset",hour:"2-digit"})
  };
}
const cache=new Map<string,ReturnType<typeof formatters>>();
function inZone(zone:string){
  let entry=cache.get(zone);
  if(!entry){
    entry=formatters(zone);
    if(cache.size>=12)cache.delete(cache.keys().next().value!);
    cache.set(zone,entry);
  }
  return entry;
}
export function readPreference(){
  try{
    const value=localStorage.getItem(zoneKey);
    if(value)return inZone(value).zone;
  }catch{ /* Invalid or unavailable local storage falls back to system time. */ }
  return "";
}

let current=inZone(systemZone());
let manual="";
export function viewerZone(preference=manual){
  current=inZone(preference || systemZone());
  manual=preference;
  return current.zone;
}
export const displayZone=()=>current.zone;
export const clock=(n:number)=>current.clock.format(n);
export const date=(n:number)=>current.date.format(n);

// Read the offset at the event itself. It may differ at the two ends of a range.
export function offsetMs(t:number, zone=current.zone){
  const parts=inZone(zone).offset.formatToParts(t);
  const label=parts.find(p=>p.type==="timeZoneName")?.value;
  if(label==="GMT" || label==="UTC")return 0;
  const m=label?.match(/^GMT([+-])(\d+):(\d+)(?::(\d+))?$/);
  if(!m)throw Error("无法读取时区偏移");
  return (m[1]==="-"?-1:1)*(Number(m[2])*3600+Number(m[3])*60+Number(m[4]??0))*1000;
}

export function instant(n:number){
  const minutes=offsetMs(n)/60000;
  const pad=(v:number)=>String(Math.floor(v)).padStart(2,"0");
  return date(n)+" UTC"+(minutes<0?"−":"+")+pad(Math.abs(minutes)/60)+":"+pad(Math.abs(minutes)%60);
}

export const civilDate=(t:number,zone=current.zone)=>new Date(t+offsetMs(t,zone));
export const local=(t:number,zone=current.zone)=>civilDate(t,zone).toISOString().slice(0,23);

const day=86400000;
// Match possible offsets on both sides of a clock change, then require an
// exact round trip. A gap has zero matches and a repeated hour has two.
export function localTimes(value:string,zone=current.zone){
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?$/.test(value))return [];
  const wall=Date.parse(value+"Z");
  if(!Number.isFinite(wall) || !new Date(wall).toISOString().startsWith(value))return [];
  const offsets=new Set([offsetMs(wall-day,zone),offsetMs(wall+day,zone)]);
  return [...offsets].map(offset=>wall-offset)
    .filter(t=>t+offsetMs(t,zone)===wall).sort((a,b)=>a-b);
}

// Find the first real instant of each date, including zones which skip midnight.
export function dayBounds(id:string,zone=current.zone){
  const midnight=Date.parse(id+"T00:00:00Z");
  function boundary(wall:number){
    let lo=wall-day,hi=wall+day;
    while(hi-lo>1){
      const t=lo+Math.floor((hi-lo)/2);
      if(t+offsetMs(t,zone)<wall)lo=t;else hi=t;
    }
    return hi;
  }
  return [boundary(midnight),boundary(midnight+day)-1] as const;
}
