import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {lstatSync,mkdirSync,statfsSync} from "node:fs";

const keyOf=(url:string)=>createHash("sha256").update(url).digest("hex");
export type Resource={bytes:Buffer;mime:string;expires:number;etag?:string;modified?:string};

// Disposable, shared by both roles. Never open the player database for cache work.
export class MapStorage {
  private db?:DatabaseSync;
  private dir:string;
  private lastCheck=0;
  private writable=false;
  private failures=0;
  private bytes=0;
  private count=0;
  private limit:number;
  constructor(root:string,limit=2*1024**3){
    this.dir=join(root,"map-cache");
    this.limit=limit;
    try{
      mkdirSync(this.dir,{recursive:true});
      if(!lstatSync(this.dir).isDirectory())throw Error();
      const file=join(this.dir,"resources.sqlite");
      for(const suffix of ["","-journal","-shm","-wal"]){
        const info=lstatSync(file+suffix,{throwIfNoEntry:false});
        if(info && (!info.isFile() || info.nlink!==1))throw Error();
      }
      const db=this.db=new DatabaseSync(file);
      db.exec(`PRAGMA journal_mode=TRUNCATE; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=50;
        PRAGMA cache_size=-4096; PRAGMA max_page_count=524288;
        CREATE TABLE IF NOT EXISTS resources(
          id TEXT PRIMARY KEY, mime TEXT NOT NULL, content BLOB NOT NULL,
          expires INTEGER NOT NULL, etag TEXT, modified TEXT, used INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS eviction ON resources(used);`);
      this.recount();
    }catch{this.failures++;this.close()}
  }
  private recount(){
    const row=this.db!.prepare("SELECT count(*) n,total(length(content)) bytes FROM resources").get()!;
    this.count=Number(row.n);this.bytes=Number(row.bytes);
  }
  private hasSpace(){
    if(!this.lastCheck || Date.now()-this.lastCheck>30000){
      const disk=statfsSync(this.dir);
      this.writable=disk.bsize*disk.bavail>1024**3;
      this.lastCheck=Date.now();
    }
    return this.writable;
  }
  report(){
    return {enabled:!!this.db,bytes:this.bytes,entries:this.count,limit:this.limit,
      failures:this.failures,lowSpace:!!this.lastCheck&&!this.writable};
  }
  read(url:string):Resource|undefined{
    const db=this.db;
    if(!db)return;
    try{
      const id=keyOf(url),row=db.prepare("SELECT * FROM resources WHERE id=?").get(id);
      if(!row)return;
      if(Date.now()-Number(row.used)>3600000 && this.hasSpace())
        db.prepare("UPDATE resources SET used=? WHERE id=?").run(Date.now(),id);
      return {bytes:Buffer.from(row.content as Uint8Array),mime:String(row.mime),expires:Number(row.expires),
        etag:row.etag?String(row.etag):undefined,modified:row.modified?String(row.modified):undefined};
    }catch{this.failures++}
  }
  write(url:string,r:Resource){
    const db=this.db;
    if(!db || r.bytes.length>Math.min(this.limit,32*1024**2))return;
    try{
      if(!this.hasSpace())return;
      const id=keyOf(url);
      const old=db.prepare("SELECT length(content) n FROM resources WHERE id=?").get(id);
      const nextBytes=this.bytes-Number(old?.n??0)+r.bytes.length;
      const nextCount=this.count+Number(!old);
      db.exec("BEGIN");
      db.prepare("INSERT OR REPLACE INTO resources VALUES(?,?,?,?,?,?,?)")
        .run(id,r.mime,r.bytes,r.expires,r.etag??null,r.modified??null,Date.now());
      let bytes=nextBytes,count=nextCount;
      while(bytes>this.limit || count>160000){
        const batch=db.prepare("SELECT id,length(content) n FROM resources WHERE id<>? ORDER BY used LIMIT 128").all(id);
        if(!batch.length)break;
        const del=db.prepare("DELETE FROM resources WHERE id=?");
        for(const row of batch){
          del.run(row.id);bytes-=Number(row.n);count--;
          if(bytes<=this.limit && count<=160000)break;
        }
      }
      db.exec("COMMIT");
      this.bytes=bytes;this.count=count;
    }catch(e){
      this.failures++;
      try{
        if(db.isTransaction)db.exec("ROLLBACK");
        // SQLite pages include overhead and padding. Reclaim space on SQLITE_FULL.
        if((e as {errcode?:number}).errcode===13)
          db.exec("DELETE FROM resources WHERE id IN (SELECT id FROM resources ORDER BY used LIMIT 128)");
        this.recount();
      }catch{this.close()}
    }
  }
  close(){
    try{this.db?.close()}catch{this.failures++}
    this.db=undefined;
  }
}

export function conditional(hit?:{etag?:string;modified?:string}){
  const h:Record<string,string>={};
  if(hit?.etag)h["If-None-Match"]=hit.etag;
  else if(hit?.modified)h["If-Modified-Since"]=hit.modified;
  return h;
}
export function validators(r:Response){
  return {etag:r.headers.get("etag")??undefined,modified:r.headers.get("last-modified")??undefined};
}
