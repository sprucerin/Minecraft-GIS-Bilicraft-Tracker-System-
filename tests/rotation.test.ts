import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createApp} from "../server/app.ts";
import {Backups} from "../server/backup.ts";
import {Store} from "../server/store.ts";
import {settings} from "../server/validation.ts";

test("automatic backup slots accept only bounded positive integers, including for old settings",()=>{
  assert.equal(settings({}).autoBackupSlots,12);
  for(const n of [0,1.5,-1,1001,"3",null])assert.throws(()=>settings({autoBackupSlots:n}));
  for(const n of [1,1000])assert.equal(settings({autoBackupSlots:n}).autoBackupSlots,n);
});

test("rotation prunes only completed automatic snapshots, even across restarts and failed saves",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-rotation-"));
  const file=join(dir,"test.sqlite");
  let s=new Store(file);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  s.configure(settings({autoBackupSlots:2}));
  let backups=new Backups(s,file,dir);
  const parent=backups.folder,auto=join(parent,"auto");
  for(const reason of ["manual","before-clear","before-restore","before-trim"] as const)await backups.save(reason);
  const legacy="auto-1999-01-01T10-00-00.000Z-001122.json";
  writeFileSync(join(parent,legacy),"legacy");
  const protectedNames=readdirSync(parent);
  const first=await backups.save("auto");
  const others=["manual-2000-01-01T00-00-00.000Z-000000.json","auto-note.json",legacy+".tmp"];
  for(const name of others)writeFileSync(join(auto,name),"untouched");
  const second=await backups.save("auto");
  const entries=()=>readdirSync(auto).filter(n=>!others.includes(n)).sort();
  assert.deepEqual(entries(),[first,second].sort());
  s.db.close();
  s=new Store(file);
  backups=new Backups(s,file,dir);
  assert.equal(s.cfg.autoBackupSlots,2);
  const bad=new Backups(s,join(dir,"missing.sqlite"),dir);
  await assert.rejects(bad.save("auto"));
  assert.deepEqual(entries(),[first,second].sort());
  const third=await backups.save("auto");
  assert.deepEqual(entries(),[second,third].sort());
  assert.equal(JSON.parse(readFileSync(join(auto,third),"utf8")).settings.autoBackupSlots,2);
  for(const name of others)assert.equal(readFileSync(join(auto,name),"utf8"),"untouched");
  assert.deepEqual(readdirSync(parent).filter(n=>n!=="auto"),protectedNames);
  assert.equal(readFileSync(join(parent,legacy),"utf8"),"legacy");
});

test("saving fewer slots cleans up immediately, while manual backup stays outside the pool",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gis-slots-"));
  const app=createApp(dir);
  const server=app.app.listen(0,"127.0.0.1");
  t.after(()=>{server.close();app.close();rmSync(dir,{recursive:true,force:true})});
  await once(server,"listening");
  const info=server.address();
  if(!info || typeof info==="string")throw Error();
  await app.backups.save("auto");
  const latest=await app.backups.save("auto");
  const manual=await app.backups.save("manual");
  const result=await fetch("http://127.0.0.1:"+info.port+"/api/settings",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({autoBackupSlots:1})
  });
  assert.equal(result.ok,true);
  assert.deepEqual(readdirSync(join(app.backups.folder,"auto")),[latest]);
  assert.ok(readdirSync(app.backups.folder).includes(manual));
});
