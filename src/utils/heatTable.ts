import {hoverBuckets} from "./frames.ts";
import type {FeedHeader,FeedPacket} from "../heatFeed.ts";

export type HeatPoints={points:Float64Array;xy:Float32Array;names:string[];buckets:ReturnType<typeof hoverBuckets>};
export type FeedRequest={query:string;snapshotId:string;generation:number;revision:number};
export type FeedResult={data?:HeatPoints;error?:string;elapsed?:number;at:number};

// Only the data worker holds record IDs and timestamps. Apply updates by ID,
// never position: several players can stand on precisely the same block.
export class HeatTable {
  header:FeedHeader;
  private rows:Float64Array;
  private nextChange=Infinity;
  private time:number;
  constructor({header,rows}:FeedPacket){
    this.header=header;
    this.rows=rows;
    this.time=header.at;
  }

  update({header,rows}:FeedPacket){
    if(!header.delta || this.header.generation!==header.generation || this.header.snapshotId!==header.snapshotId ||
       this.header.rolling!==header.rolling || header.revision<this.header.revision)throw Error("热力数据版本已变更");
    const stride=header.rolling?6:4,previous=this.rows;
    const names=this.header.names;
    const ids=new Map(names.map((name,i)=>[name,i]));
    const remap=header.names.map(name=>{
      if(!ids.has(name)){ids.set(name,names.length);names.push(name)}
      return ids.get(name)!;
    });
    let changed=false;
    if(rows.length){
      const incoming=new Map<number,number>();
      for(let j=0;j<rows.length;j+=stride)incoming.set(rows[j],j);
      let keep=0;
      for(let i=0;i<previous.length;i+=stride){
        const j=incoming.get(previous[i]);
        if(j!==undefined){
          incoming.delete(previous[i]);
          if(rows[j+3]<0){changed=true;continue}
          // Existing records only extend their stop time. Replace once rather
          // than charging another hit for every poll of a stationary player.
          if(header.rolling)previous[i+5]=rows[j+5];
        }
        if(keep!==i)previous.copyWithin(keep,i,i+stride);
        keep+=stride;
      }
      const appended=[...incoming.values()].filter(j=>rows[j+3]>=0);
      if(appended.length){
        changed=true;
        const next=new Float64Array(keep+appended.length*stride);
        next.set(previous.subarray(0,keep));
        for(const j of appended){
          next.set(rows.subarray(j,j+stride),keep);
          next[keep+3]=remap[rows[j+3]];
          keep+=stride;
        }
        this.rows=next;
      }else this.rows=previous.subarray(0,keep);
    }
    this.header={...header,names};
    return this.read(header.at,changed);
  }

  read(now:number,force=true):HeatPoints|undefined{
    const {rolling,from,to,names}=this.header;
    if(!force && (!rolling || (now>=this.time && now<this.nextChange)))return;
    this.time=now;
    this.nextChange=Infinity;
    const stride=rolling?6:4,span=to-from,rows=this.rows;
    let size=rows.length/stride;
    if(rolling){
      size=0;
      let keep=0;
      for(let i=0;i<rows.length;i+=stride){
        const expires=rows[i+5]+span+1;
        if(expires<=now)continue;
        if(rows[i+4]>now)this.nextChange=Math.min(this.nextChange,rows[i+4]);
        else {size++;this.nextChange=Math.min(this.nextChange,expires)}
        if(keep!==i)rows.copyWithin(keep,i,i+stride);
        keep+=stride;
      }
      this.rows=rows.subarray(0,keep);
    }
    const points=new Float64Array(size*3),xy=new Float32Array(size*2);
    for(let i=0,k=0,j=0;i<this.rows.length;i+=stride){
      if(rolling && this.rows[i+4]>now)continue;
      xy[k++]=points[j++]=rows[i+1];
      xy[k++]=points[j++]=rows[i+2];
      points[j++]=rows[i+3];
    }
    return {points,xy,names,buckets:hoverBuckets(points)};
  }
}
