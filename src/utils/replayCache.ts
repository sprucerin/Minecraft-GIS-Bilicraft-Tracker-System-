import type {ReplayData} from "./replaySync.ts";

const ttl=7*86400000;
const limit=32*1024*1024;
type Entry={key:string;snapshot:string;at:number;body:Blob};
let connection:Promise<IDBDatabase>|undefined;
function open(){
  return connection??=new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open("mgis-replay",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("records",{keyPath:"key"}).createIndex("at","at");
    req.onblocked=req.onerror=()=>reject(Error("轨迹缓存不可用"));
    req.onsuccess=()=>{
      const db=req.result;
      db.onversionchange=()=>{db.close();connection=undefined};
      resolve(db);
    };
  });
}

// Visitor payloads only. The caller revalidates the cursor before displaying
// anything. An unavailable or evicted cache always falls back to the API.
export async function savedReplay(key:string):Promise<ReplayData|undefined>{
  try{
    const db=await open();
    const row=await new Promise<Entry|undefined>((resolve,reject)=>{
      const req=db.transaction("records").objectStore("records").get(key);
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    if(row && row.at>Date.now()-ttl){
      const record=JSON.parse(await row.body.text());
      if(typeof record?.cursor==="string" && Array.isArray(record.trajectory) && Array.isArray(record.sessions))return record;
    }
  }catch{ /* Storage is optional. */ }
}

export async function maintainReplays(snapshot:string,key?:string,data?:ReplayData){
  try{
    const db=await open();
    const now=Date.now();
    const body=data?new Blob([JSON.stringify(data)]):undefined;
    const table=db.transaction("records","readwrite").objectStore("records");
    if(body && key && body.size<=limit)table.put({snapshot,key,at:now,body} satisfies Entry);
    let bytes=0,count=0;
    const scan=table.index("at").openCursor(null,"prev");
    scan.onsuccess=()=>{
      const cursor=scan.result;
      if(!cursor)return;
      const row=cursor.value as Entry;
      if(row.snapshot!==snapshot || row.at<=now-ttl || count>=24 || bytes+row.body.size>limit)cursor.delete();
      else{bytes+=row.body.size;count++}
      cursor.continue();
    };
  }catch{ /* Private browsing and low disk space must not block playback. */ }
}
