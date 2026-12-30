import {setImmediate} from "node:timers/promises";
import {fields, asPoint, type Store} from "./store.ts";
import {sessionRows} from "./sessionEntries.ts";
import {disconnected, distance, isIdle} from "../src/shared.ts";
import {number,object} from "./validation.ts";
import {alertPageSize as pageSize,normalizedLimits,validLimits,worlds,type AlertPage,type PositionAlert,type Limits} from "../src/positionAlerts.ts";

// A single rule set is shared by the installation. Keep only matching IDs so
// merged stops, deletions and retention always reflect the original point.
export function setRules(store:Store,input:unknown,initial=false) {
  const limits=normalizedLimits(input);
  return store.tx(()=>{
    const saved=store.get("positionLimits",null);
    if(initial && saved)return saved;
    if(JSON.stringify(saved)!==JSON.stringify(limits)){
      store.db.exec("DELETE FROM alert_points");
      store.set("alertThrough",0);
      store.set("positionLimits",limits);
    }
    return limits;
  });
}

export async function positionAlerts(store:Store,input:unknown,signal?:AbortSignal):Promise<AlertPage> {
  const {before,after,limits:raw}=object(input);
  const limits=normalizedLimits(raw);
  const high=before===undefined?Number.MAX_SAFE_INTEGER:number(before,1,Number.MAX_SAFE_INTEGER,true)-1;
  const low=after===undefined?0:number(after,0,Number.MAX_SAFE_INTEGER,true);
  const through=Number(store.sql("SELECT max(id) AS id FROM points WHERE id<=?").get(high)?.id??0);
  signal?.throwIfAborted();
  const selected=worlds.filter(w=>limits[w].enabled);
  if(!selected.length || through<=low)return {rows:[],through,more:false};
  const key=JSON.stringify(limits);
  const current=()=>JSON.stringify(store.get("positionLimits",null));
  const args=selected.flatMap(w=>{
    const b=limits[w];
    return [w,b.minX,b.maxX,b.minZ,b.maxZ];
  });
  const where=selected.map(()=>"(world=? AND (x<? OR x>? OR z<? OR z>?))").join(" OR ");
  // Ad hoc API comparisons are read-only and cannot displace the saved index.
  if(current()!==key){
    const rows=store.sql("SELECT id,name,world,timestamp,endTime,repeatCount,x,y,z FROM points "+
      "WHERE id>? AND id<=? AND ("+where+") ORDER BY id DESC LIMIT ?")
      .all(low,through,...args,pageSize+1) as unknown as PositionAlert[];
    return {rows:rows.slice(0,pageSize),through,more:rows.length>pageSize};
  }
  const insert=store.sql("INSERT OR IGNORE INTO alert_points SELECT id FROM points WHERE id BETWEEN ? AND ? AND ("+where+")");
  const generation=store.generation;
  for(;;){
    signal?.throwIfAborted();
    if(generation!==store.generation || current()!==key)throw Error("记录或规则已更改，请重新查询");
    const cursor=store.get("alertThrough",0);
    if(cursor>=through)break;
    const begin=Number(store.sql("SELECT min(id) AS id FROM points WHERE id>?").get(cursor)?.id??through);
    const end=Math.min(through,begin+32767);
    store.tx(()=>{
      insert.run(begin,end,...args);
      store.set("alertThrough",end);
    });
    if(end<through)await setImmediate();
  }
  const rows=store.sql(`SELECT p.id,p.name,p.world,p.timestamp,p.endTime,p.repeatCount,p.x,p.y,p.z
    FROM alert_points a CROSS JOIN points p ON p.id=a.pointId WHERE a.pointId>? AND a.pointId<=?
    ORDER BY a.pointId DESC LIMIT ?`).all(low,through,pageSize+1) as unknown as PositionAlert[];
  return {rows:rows.slice(0,pageSize),through,more:rows.length>pageSize};
}

// Verify the exact row shown to the user inside the delete transaction.
function checkAlert(store:Store,input:unknown) {
  const request=object(input);
  const point=object(request.point);
  const id=number(point.id,1,Number.MAX_SAFE_INTEGER,true);
  const limits=request.limits;
  if (!validLimits(limits)) throw Error("无效的异常位置规则");
  const saved=store.get<Limits|null>("positionLimits",null);
  if(saved && JSON.stringify(normalizedLimits(saved))!==JSON.stringify(normalizedLimits(limits)))
    throw Object.assign(Error("告警范围已修改，请刷新后重新核对"),{status:409});
  const row=store.sql("SELECT name,"+fields+" FROM points WHERE id=?").get(id);
  const keys=["name","world","x","y","z","timestamp","endTime","repeatCount"];
  if (!row || request.snapshotId!==store.snapshotId || keys.some(k=>row[k]!==point[k])) {
    throw Object.assign(Error("该点已更新或已删除，已停止操作，请核对最新记录"),{status:409});
  }
  const world=worlds.find(w=>w===row.world);
  const b=world && limits[world], p=asPoint(row);
  if (!b?.enabled || (p.x>=b.minX && p.x<=b.maxX && p.z>=b.minZ && p.z<=b.maxZ))
    throw Error("该点未超出启用的告警范围");
  return {id,name:String(row.name),p};
}

export function deleteAlert(store:Store,input:unknown) {
  return store.tx(()=>{
    const {id,name,p}=checkAlert(store,input);
    const player=store.find(name);
    if (!player || player.pointsCount<1)throw Error("无法核对玩家记录");
    const sql="SELECT "+fields+" FROM points WHERE name=? AND (timestamp,id)";
    const left=store.sql(sql+"<(?,?) ORDER BY timestamp DESC,id DESC LIMIT 1").get(name,p.timestamp,id);
    const right=store.sql(sql+">(?,?) ORDER BY timestamp,id LIMIT 1").get(name,p.timestamp,id);
    const prev=left && asPoint(left), next=right && asPoint(right);
    const speed=store.cfg.teleportSpeedThreshold;
    // Replace the two local legs only. Earlier points might have been trimmed.
    const entry=store.sql(sessionRows(store)+" WHERE sessions.id=?").get(name+"-"+p.sessionStart);
    const credit=entry?.entryAt===p.timestamp?Number(entry.entryMeters):0;
    if(entry?.entryAt===p.timestamp)store.sql("DELETE FROM session_entries WHERE sessionId=?").run(entry.id);
    const removed=credit+(prev && !disconnected(prev,p,speed)?distance(prev,p):0)
      +(next && !disconnected(p,next,speed)?distance(p,next):0);
    if(store.sql("DELETE FROM points WHERE id=? AND name=?").run(id,name).changes!==1)throw Error("记录已更改");
    let joined=0;
    if(next) {
      // A one-point excursion to another world caused both dimension breaks.
      // Keep genuine interruptions, including hidden positions within a world.
      const broken=!prev || prev.world!==next.world || prev.sessionStart!==next.sessionStart
        || (p.world===prev.world && !!(p.isBreak || next.isBreak));
      if(broken!==next.isBreak)store.sql("UPDATE points SET isBreak=? WHERE id=?").run(+broken,next.id!);
      if(prev && !disconnected(prev,{...next,isBreak:broken},speed))joined=distance(prev,next);
    } else {
      // Restore the last usable position for the next observation in this session.
      const last=prev && prev.sessionStart===p.sessionStart && !player.unlocated &&
        (!p.isBreak || p.world!==prev.world) ? prev : undefined;
      player.lastX=last?.x??0;
      player.lastY=last?.y??0;
      player.lastZ=last?.z??0;
      if(last)player.currentWorld=last.world;
      player.unlocated=!last;
      player.isAfk=!!last && player.isOnline && isIdle(last);
      player.afkSeconds=last && player.isAfk?Math.floor((last.endTime-last.timestamp)/1000):0;
    }
    const session=store.sql("SELECT distance FROM sessions WHERE playerName=? AND startTime=?").get(name,p.sessionStart);
    const delta=joined-Math.min(removed,session?Number(session.distance):removed,player.totalDistanceTraveled);
    if(delta)store.sql("UPDATE sessions SET distance=max(0,distance+?) WHERE playerName=? AND startTime=?")
      .run(delta,name,p.sessionStart);
    player.totalDistanceTraveled+=delta;
    if(isIdle(p)){
      player.idleMs=Math.max(0,player.idleMs-(p.endTime-p.timestamp));
      player.totalAfkSeconds=Math.floor(player.idleMs/1000);
    }
    store.pointCount--;
    player.pointsCount--;
    store.put(player);
    store.resetVersion();
    store.log("system","已删除 "+name+" 的一个异常位置",name,p.world);
    return id;
  });
}
