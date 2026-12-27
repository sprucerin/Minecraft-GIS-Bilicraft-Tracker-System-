// The first 8 bytes store the unpadded header length. The remaining bytes after
// the UTF-8 header are aligned Float64 rows: id, X, Z, name index and, only
// for rolling windows or explicitly timed snapshots, timestamp and endTime. A negative name removes an ID.
export type FeedHeader={
  snapshotId:string;generation:number;revision:number;delta:boolean;
  names:string[];at:number;from:number;to:number;rolling:boolean;timed?:boolean;
};
export type FeedPacket={header:FeedHeader;rows:Float64Array};

export function decodeFeed(bytes:ArrayBuffer):FeedPacket{
  const length=new DataView(bytes).getUint32(0,true);
  const header:FeedHeader=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,8,length)));
  const rows=new Float64Array(bytes,8+Math.ceil(length/8)*8);
  if(rows.length%(header.rolling||header.timed?6:4))throw Error("热力数据不完整");
  return {header,rows};
}
