// Optional high-volume regression. All generated files live under one fresh
// OS temporary directory, including manual and protection snapshots.
import {createApp} from "../server/app.ts";
import {importLimitBytes} from "../src/shared.ts";
import {mkdtempDisposableSync,statSync,statfsSync,readdirSync,openAsBlob} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {once} from "node:events";
import {setImmediate as tick} from "node:timers/promises";
const tmp=mkdtempDisposableSync(join(tmpdir(),"mgis-volume-"));
const service=createApp(tmp.path),{store:s}=service;
const server=service.app.listen(0,"127.0.0.1");
const free=()=>{const f=statfsSync(tmp.path);return f.bavail*f.bsize};
try{
 await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/api/";
 const t=1700000000000;
 const users=Array.from({length:300},(_,i)=>({name:"V"+String(i).padStart(3,"0"),world:"Paralon",x:8000+i*10,y:65.17,z:1000.23,timestamp:t,endTime:t}));
 s.poll(users);
 const stmt=s.sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<9999) INSERT INTO points(name,world,x,y,z,timestamp,endTime,repeatCount,isBreak,sessionStart,ver) SELECT ?,'Paralon',?+i,65.17,1000.23,?+i*10000,?+i*10000,0,0,?,1 FROM n");
 for(let i=0;i<users.length;i+=10){
  if(free()<6*1024**3)throw Error('Insufficient spare space');
  s.tx(()=>{
   for(const u of users.slice(i,i+10)){
    stmt.run(u.name,u.x,t,t,t);
    const p=s.find(u.name);p.pointsCount=10000;p.lastSeen=t+99990000;p.onlineMs=99990000;p.totalOnlineSeconds=99990;p.totalDistanceTraveled=9999;p.lastX+=9999;s.put(p);
    s.sql("UPDATE sessions SET durationSeconds=99990,distance=9999 WHERE playerName=?").run(u.name);
    s.pointCount+=9999;
   }
  });
  if((i+10)%100===0)console.log("players",i+10,s.pointCount);
  await tick();
 }
 s.tx(()=>s.stopAll(false));
 console.log("rows",s.sql("SELECT COUNT(*) AS n FROM points").get().n,"cap",s.cfg.maxHistoryPointsPerPlayer);
 const start=Date.now();const clear=await fetch(url+"clear",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(240000)});
 console.log("clear",clear.status,await clear.text(),"remaining",s.pointCount,"ms",Date.now()-start);
 if(clear.status!==409 || s.pointCount!==3000000 || s.sql("SELECT COUNT(*) AS n FROM points").get().n!==3000000) throw Error("unsafe clear");
 const folder=join(tmp.path,"backups");if(readdirSync(folder).length)throw Error("unfinished file");
 for(const [path,body] of [["settings",{maxHistoryPointsPerPlayer:5000}],["database/import",{schemaVersion:2,settings:s.cfg,stats:{},trajectories:{},sessions:[]}]]){
   const response=await fetch(url+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});
   const rows=s.sql("SELECT COUNT(*) AS n FROM points").get().n;
   console.log(path,response.status,await response.text(),"rows",rows,"cap",s.cfg.maxHistoryPointsPerPlayer);
   if(response.status!==409||rows!==3000000||s.cfg.maxHistoryPointsPerPlayer!==10000||readdirSync(folder).length)throw Error("unexpected protection result");
 }
 const file=join(folder,await service.backups.save("manual"));
 const size=statSync(file).size;
 console.log("manual bytes",size,"MiB",size/2**20);
 if(size<=importLimitBytes)throw Error("fixture no longer exceeds the upload limit");
 const out=await fetch(url+"database/import",{method:"POST",headers:{"Content-Type":"application/json"},body:await openAsBlob(file),signal:AbortSignal.timeout(120000)});
 console.log("import",out.status,await out.text(),s.pointCount);if(out.status!==413 || s.pointCount!==3000000)throw Error("unsafe import");
}finally{server.close();server.closeAllConnections();service.close();tmp.remove()}
