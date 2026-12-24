import {decodeFeed} from "../heatFeed";
import {HeatTable,type FeedResult,type FeedRequest} from "./heatTable";

let cache:HeatTable|undefined,offset=0;
let reading=false,waiting:FeedRequest|undefined;
function send(result:FeedResult){
  const d=result.data;
  self.postMessage(result,{transfer:d?[d.points.buffer,d.xy.buffer,d.buckets.next.buffer]:[]});
}

async function sync(request:FeedRequest){
  const start=performance.now();
  const cursor=cache?.header;
  const query=new URLSearchParams(request.query);
  if(cursor?.generation===request.generation && cursor.snapshotId===request.snapshotId){
    if(cursor.revision>=request.revision){
      const at=performance.now()+offset;
      send({data:cache?.read(at,false),at});
      return;
    }
    query.set("since",String(cursor.revision));
    query.set("generation",String(cursor.generation));
    query.set("snapshotId",cursor.snapshotId);
  }
  const response=await fetch("/api/heatmap/live?"+query);
  if(!response.ok)throw Error((await response.json()).error || "无法读取热力点");
  const packet=decodeFeed(await response.arrayBuffer());
  const {header}=packet;
  if(header.snapshotId!==request.snapshotId)throw Error("数据库已更改，正在等待最新状态");
  offset=header.at-start;
  if(!header.delta)cache=new HeatTable(packet);
  if(!cache)throw Error("缺少热力数据");
  const data=header.delta?cache.update(packet):cache.read(header.at);
  send({data,elapsed:performance.now()-start,at:header.at});
}

// The owning hook creates a fresh worker on a range/world change. Coalesce
// overlapping status notifications instead of reading the same revision twice.
self.onmessage=async({data}:{data:FeedRequest})=>{
  waiting=data;
  if(reading)return;
  reading=true;
  while(waiting){
    const request=waiting;
    waiting=undefined;
    try{await sync(request)}
    catch(e){send({error:e instanceof Error?e.message:"热力数据加载失败",at:Date.now()})}
  }
  reading=false;
};
