import type {Request} from "express";
import type {DatabaseSync,StatementSync} from "node:sqlite";
import {timeWindow,defaults,AFK_MS} from "../src/shared.ts";
import {asPoint,fields,inactive,type Player} from "./store.ts";
import {playersIn,sessionsIn} from "./statistics.ts";
import {label,settings,time} from "./validation.ts";
import {normalizedLimits} from "../src/positionAlerts.ts";

export function displayZone(value:unknown){
  if(value===undefined || value==="")return value;
  const zone=label(value);
  try{new Intl.DateTimeFormat("en",{timeZone:zone})}
  catch{throw Error("显示时区无效")}
  return zone;
}

export function selection(q:Request["query"]={}){
  const kind=String(q.timeRange??"all");
  const [from,to]=timeWindow(kind,Number(q.customStartTime),Number(q.customEndTime));
  if(kind==="custom"){
    if(!q.customStartTime || !q.customEndTime)throw Error("请选择完整时间范围");
    time(from);time(to);
  }
  const names=q.player===undefined?undefined:new Set((Array.isArray(q.player)?q.player:[q.player]).map(label));
  return {from,to,names,zone:displayZone(q.displayZone)};
}
export type Selection=ReturnType<typeof selection>;

// Query and download use the same test. A first/last timestamp spanning the
// interval does not establish presence if the player was offline throughout.
export function candidates(db:DatabaseSync,{from,to,names}:Selection){
  const all=from===0 && to===Number.MAX_SAFE_INTEGER;
  const rows=db.prepare("SELECT name FROM players"+(all?"":` WHERE EXISTS (
    SELECT 1 FROM sessions WHERE playerName=players.name AND startTime<=?
    AND coalesce(endTime,startTime+round(durationSeconds*1000))>=?
  ) OR (SELECT endTime FROM points WHERE name=players.name AND timestamp<=?
      ORDER BY timestamp DESC,id DESC LIMIT 1)>=?`)+
    " ORDER BY name COLLATE NOCASE").all(...(all?[]:[to,from,to,from]));
  return rows.map(p=>String(p.name)).filter(n=>!names || names.has(n));
}

export function exportData(db:DatabaseSync,filter:Selection){
  const {from,to,zone}=filter;
  const metadata=db.prepare("SELECT value FROM metadata WHERE key=?");
  const cfg=settings(JSON.parse(String(metadata.get("settings")?.value??JSON.stringify(defaults))));
  const raw=metadata.get("positionLimits")?.value;
  const limits=raw?normalizedLimits(JSON.parse(String(raw))):null;
  const selected=candidates(db,filter);
  const player=db.prepare("SELECT json FROM players WHERE name=?");
  const cache=new Map<string,StatementSync>();
  const reader={cfg,sql:(sql:string)=>{
    let stmt=cache.get(sql);
    if(!stmt){stmt=db.prepare(sql);cache.set(sql,stmt)}
    return stmt;
  },all:()=>selected.map(n=>JSON.parse(String(player.get(n)!.json)) as Player)};
  const full=from===0 && to===Number.MAX_SAFE_INTEGER;
  const query=db.prepare("SELECT "+fields+" FROM points WHERE name=? AND timestamp<=? AND endTime>=? ORDER BY timestamp,id");
  function* points(name:string){
    let first=true;
    for(const row of query.iterate(name,to,from)){
      const p=asPoint(row);
      if(!full){
        if(p.timestamp<from || p.endTime>to){
          // Merged samples lack individual timestamps. Never infer a precise
          // repeat count for a truncated stop.
          p.repeatCount=0;
          p.timestamp=Math.max(p.timestamp,from);
          p.endTime=Math.min(p.endTime,to);
          p.isAfk=p.endTime-p.timestamp>=AFK_MS;
        }
        p.sessionStart=Math.max(from,p.sessionStart);
        if(first)p.isBreak=true;
      }
      yield p;
      first=false;
    }
  }
  function* sessions(){
    const query=db.prepare("SELECT * FROM sessions WHERE playerName=? ORDER BY startTime");
    for(const name of selected){
      if(full)yield* query.iterate(name);
      else for(const s of sessionsIn(reader,name,from,to)){
        yield {...s,id:name+"-"+s.startTime,endTime:s.startTime+Math.round(s.durationSeconds*1000)};
      }
    }
  }
  function stats(){
    if(full)return reader.all();
    return playersIn(reader,from,to,true).map(p=>inactive(p));
  }
  return {selected,points,sessions,stats,cfg,limits,zone};
}
