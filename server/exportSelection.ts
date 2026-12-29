import type {Request} from "express";
import type {DatabaseSync,StatementSync} from "node:sqlite";
import {timeWindow,defaults,AFK_MS} from "../src/shared.ts";
import {asPoint,fields,replayFields,inactive,type Player} from "./store.ts";
import {clippedStart,playersIn,sessionsIn} from "./statistics.ts";
import {label,settings,time} from "./validation.ts";
import {normalizedLimits} from "../src/positionAlerts.ts";
import {railAnchor} from "../src/utils/rideReplay.ts";
import {sessionEnd} from "../src/sessionTime.ts";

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
    AND NOT EXISTS (SELECT 1 FROM session_gaps WHERE sessionId=sessions.id AND since<? AND until>?)
  ) OR (SELECT endTime FROM points WHERE name=players.name AND timestamp<=?
      ORDER BY timestamp DESC,id DESC LIMIT 1)>=?
    OR EXISTS (SELECT 1 FROM rail_fixes WHERE pointId=(
      SELECT id FROM points WHERE name=players.name AND timestamp<? ORDER BY timestamp DESC,id DESC LIMIT 1)
      AND at BETWEEN ? AND ?)
    OR EXISTS (SELECT 1 FROM rail_prefix r, json_each(r.json,'$.railFixes') f
      WHERE r.name=players.name AND json_extract(f.value,'$.time') BETWEEN ? AND ?)`)+
    " ORDER BY name COLLATE NOCASE").all(...(all?[]:[to,from,from,to,to,from,from,from,to,from,to]));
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
  const columns=db.prepare("SELECT 1 FROM rail_fixes LIMIT 1").get()?replayFields:fields;
  const query=db.prepare("SELECT "+columns+" FROM points WHERE name=? AND timestamp<=? AND endTime>=? ORDER BY timestamp,id");
  const saved=db.prepare("SELECT json FROM rail_prefix WHERE name=?");
  const prior=db.prepare("SELECT "+columns+" FROM points WHERE name=? AND timestamp<? ORDER BY timestamp DESC,id DESC LIMIT 1");
  function prefixFor(name:string){
    const prev=!full && columns===replayFields && prior.get(name,from);
    const old=saved.get(name);
    const source=prev && Number(prev.endTime)<from?asPoint(prev):old && JSON.parse(String(old.json));
    return source?railAnchor(source,from,to):undefined;
  }
  function* points(name:string){
    let first=true;
    const clipped=full?from:clippedStart(reader,name,from);
    for(const row of query.iterate(name,to,from)){
      const p=asPoint(row);
      if(!full){
        if(p.railFixes)p.railFixes=p.railFixes.filter(f=>f.time>=from && f.time<=to);
        if(p.timestamp<from || p.endTime>to){
          // Merged samples lack individual timestamps. Never infer a precise
          // repeat count for a truncated stop.
          p.repeatCount=0;
          p.timestamp=Math.max(p.timestamp,from);
          p.endTime=Math.min(p.endTime,to);
        }
        p.sessionStart=Math.max(clipped,p.sessionStart);
        // Keep only an observed continuation from a detached rail anchor.
        if(first && !prefixFor(name))p.isBreak=true;
      }
      yield p.isAfk && p.endTime-p.timestamp<AFK_MS?{...p,clippedAfk:true}:p;
      first=false;
    }
  }
  function* sessions(){
    const query=db.prepare("SELECT sessions.*,e.meters entryMeters,e.arrival entryAt FROM sessions LEFT JOIN session_entries e ON e.sessionId=sessions.id WHERE playerName=? ORDER BY startTime");
    const missing=db.prepare("SELECT since,until FROM session_gaps WHERE sessionId=? ORDER BY since");
    for(const name of selected){
      if(full)for(const row of query.iterate(name)){
        const gaps=missing.all(row.id).map(g=>[g.since,g.until]);
        if(row.entryMeters==null){delete row.entryMeters;delete row.entryAt}
        yield gaps.length?{...row,gaps}:row;
      }
      else for(const s of sessionsIn(reader,name,from,to,{captureEntry:true})){
        yield {...s,id:name+"-"+s.startTime,endTime:sessionEnd(s)};
      }
    }
  }
  function stats(){
    const rows=full?reader.all():playersIn(reader,from,to,true).map(p=>inactive(p));
    const byName=new Map(rows.map(p=>[p.name,p]));
    return selected.map(name=>{
      const prefix=prefixFor(name);
      const row=byName.get(name);
      if(!prefix){
        if(!row)throw Error("无法确定导出时段内的玩家记录");
        return row;
      }
      prefix.sessionStart=Math.max(from,prefix.sessionStart);
      // The first polyline originates outside the window. Keep only the fix.
      delete prefix.railFixes![0].via;
      if(row)return {...row,railPrefix:prefix};
      // Passenger-only observation after the last player poll. No inferred
      // game session, map position, or online duration.
      const p=inactive(JSON.parse(String(player.get(name)!.json)) as Player);
      return {...p,currentWorld:prefix.world,firstSeen:prefix.timestamp,lastSeen:prefix.railFixes!.at(-1)!.time,
        lastX:0,lastY:0,lastZ:0,onlineMs:0,idleMs:0,totalOnlineSeconds:0,totalAfkSeconds:0,
        sessionCount:0,pointsCount:0,totalDistanceTraveled:0,railPrefix:prefix};
    });
  }
  return {selected,points,sessions,stats,cfg,limits,zone};
}
