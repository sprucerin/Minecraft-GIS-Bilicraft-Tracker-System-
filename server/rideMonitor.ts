import type {RailFix} from "../src/types.ts";
import {maxRideGap,maxRideSpeed,possibleMotion,validKph} from "../src/ride.ts";
import {normalizeUUID} from "../src/shared.ts";
import {RailFeed,initialRailStatus,snapshots} from "./railFeed.ts";
import type {Remote} from "./remote.ts";
import {locateTrain,railGraph,serviceInfo,trainName,type Located,type Train} from "./rideRoute.ts";
import type {Player,Store} from "./store.ts";

type Seen={pointId:number;train:string;session:number;world:string;fix:RailFix;position:Located;head:Train["head"];age?:number;stale:boolean};

function passengers(players:Player[],trains:Map<string,Train>){
  const aliases=new Map<string,Player|null>(),matched=new Map<string,Train|null>();
  function alias(id:string,p:Player) {
    if(!id)return;
    const key=id.toLowerCase();
    aliases.set(key,aliases.has(key) && aliases.get(key)!==p?null:p);
  }
  for(const p of players){
    alias(p.name,p);alias(p.account,p);if(p.uuid)alias(p.uuid,p);
  }
  for(const t of trains.values())for(const rider of t.passengers){
    const uuid=normalizeUUID(rider.uuid);
    const p=uuid && aliases.has(uuid)?aliases.get(uuid):aliases.get(typeof rider.name==="string"?rider.name.toLowerCase():"");
    if(!p || p.currentWorld!==t.world || uuid && p.uuid && uuid!==normalizeUUID(p.uuid))continue;
    if(!p.isOnline && (!uuid || uuid!==normalizeUUID(p.uuid)))continue;
    const prior=matched.get(p.name);
    matched.set(p.name,prior===undefined || prior===t?t:null);
  }
  return matched;
}

// One server-side stream for all viewers, independent of the Dynmap poll.
// Keep only per-player evidence attached to an existing visible position.
export class RideMonitor {
  private store:Store;
  private remote?:Remote;
  private feed?:RailFeed;
  private active=new Map<string,Seen>();
  private clocks=new Map<string,{age:number;changedAt:number}>();
  private roster?:{revision:number;stale:boolean;players:Player[]};
  private graph=railGraph(null);
  private lines=new Map<string,string>();
  status=initialRailStatus();
  constructor(store:Store,remote?:Remote){this.store=store;this.remote=remote}
  network(raw:unknown,lines?:unknown){
    if(lines)this.lineNames(lines);
    this.graph=railGraph(raw);
    this.status.geometry=this.graph.size>0;
  }
  lineNames(raw:unknown){
    if(!Array.isArray(raw))return;
    const lines=new Map<string,string>();
    for(const line of raw){
      const name=trainName(line?.name);
      if(name && typeof line.id==="string" && line.id!=="contact")lines.set(line.id,name);
    }
    this.lines=lines;
  }
  private close(seen:Seen,reason:NonNullable<RailFix["end"]>){
    this.store.sql("UPDATE rail_fixes SET sample=json_set(sample,'$.end',?) WHERE pointId=? AND at=?")
      .run(reason,seen.pointId,seen.fix.time);
  }
  interrupt(){
    if(this.active.size)this.store.tx(()=>{for(const seen of this.active.values())this.close(seen,"lost")});
    this.active.clear();
    this.status.riders=0;
  }
  observe(value:unknown,now:number) {
    this.receive(snapshots(value),now);
  }
  receive(trains:Map<string,Train>,now:number,changed?:Set<string>){
    const store=this.store;
    const stale=store.sourceStale;
    // The railway server may keep returning a timed-out train until its
    // own sweeper runs. Do not start a new trip from the same frozen fix.
    const frozen=new Set<string>();
    for(const id of this.clocks.keys())if(!trains.has(id))this.clocks.delete(id);
    for(const [id,train] of trains){
      const age=train.secondsLived;
      if(age==null || !Number.isFinite(age) || age<0)continue;
      const clock=this.clocks.get(id);
      if(!clock || age>clock.age)this.clocks.set(id,{age,changedAt:now});
      else if(now-clock.changedAt>maxRideGap)frozen.add(id);
    }
    // Keep recording through a Dynmap outage. Only associate passengers with
    // existing, visible players. Never manufacture a player, position or login.
    if(!this.active.size && !trains.size){
      Object.assign(this.status,{at:now,trains:0,riders:0,failed:false});
      return;
    }
    if(this.roster?.revision!==store.playersRevision || this.roster.stale!==stale){
      const players=stale?store.all():store.online();
      this.roster={revision:store.playersRevision,stale,players:players.filter(p=>!p.unlocated)};
    }
    const players=this.roster.players.filter(p=>!store.cfg.blacklist.some(n=>n.toLowerCase()===p.name.toLowerCase()));
    const aboard=passengers(players,trains);
    const next=new Map<string,Seen>();
    const pending=new Map<string,ReturnType<typeof locateTrain>>();
    if(this.active.size || aboard.size)store.tx(()=>{
      for(const player of players){
        const {name,currentWorld:world}=player;
        const train=aboard.get(name),old=this.active.get(name);
        // Incremental frames contain only the trains that actually changed.
        if(changed && (!train || !changed.has(train.trainId))){
          if(old && !changed.has(old.train) && now-old.fix.time<=maxRideGap)next.set(name,old);
          continue;
        }
        if(!train || frozen.has(train.trainId))continue;
        const anchor=store.last(name);
        if(!anchor?.id || anchor.world!==world)continue;
        const session=anchor.sessionStart;
        const same=old && old.train===train.trainId && old.world===world &&
          (old.session===session || old.stale);
        const dt=old?now-old.fix.time:0;
        const age=train.secondsLived;
        const elapsed=same && age!=null && old.age!=null?Math.round((age-old.age)*1000):undefined;
        // A snapshot can repeat an old train for many polls. Never advance
        // the cursor or extend the ride on an unchanged train clock.
        const badAge=age!=null && (!Number.isFinite(age) || age<0);
        const recent=same && dt>0 && dt<=maxRideGap && (elapsed==null || elapsed<=maxRideGap);
        const interval=elapsed==null?dt:Math.min(dt,elapsed);
        const limit=maxRideSpeed*interval/1000;
        const badSpeed=train.speedKph!=null && !validKph(train.speedKph);
        if(badAge || badSpeed || now<anchor.timestamp || old && dt<=0 || elapsed!=null && elapsed<=0 ||
          recent && !possibleMotion(Math.hypot(train.head.x-old.head.x,train.head.z-old.head.z),interval)){
          if(elapsed!==0 || badSpeed || badAge)this.status.rejected++;
          if(old && dt<=maxRideGap)next.set(name,old);
          continue;
        }
        if(!recent && Math.hypot(anchor.x-train.head.x,anchor.z-train.head.z)>
          64+(validKph(train.speedKph)?train.speedKph/3.6:0)+maxRideSpeed*Math.max(0,now-anchor.endTime)/1000)continue;
        const key=train.trainId+"@"+(recent?old.fix.time:0);
        let location=pending.get(key);
        if(!location){
          location=locateTrain(this.graph,train,recent?old.position:undefined,limit);
          pending.set(key,location);
        }
        const {position,via}=location;
        if(recent && !possibleMotion(Math.hypot(position.point[0]-old.fix.x,position.point[1]-old.fix.z),interval)){
          this.status.rejected++;
          next.set(name,old);
          continue;
        }
        const service=serviceInfo(this.graph,this.lines,train);
        const fix:RailFix={time:now,run:recent?old.fix.run:now,x:position.point[0],z:position.point[1],
          matched:!!position.snap && (!recent || !!via),station:position.station,
          ...service,kph:train.speedKph??undefined,
          via:via?.length?via:undefined};
        store.sql("INSERT INTO rail_fixes(pointId,at,sample) VALUES(?,?,?)").run(anchor.id,now,JSON.stringify(fix));
        if(old?.pointId!==anchor.id)store.markPlayerChanged(name);
        next.set(name,{pointId:anchor.id,session,train:train.trainId,world,fix,position,head:train.head,age,stale});
      }
      for(const [name,old] of this.active){
        if(next.get(name)?.fix.run===old.fix.run)continue;
        const known=players.some(p=>p.name===name && (stale || p.currentSessionStart===old.session) && p.currentWorld===old.world);
        this.close(old,!known || aboard.get(name)===null || now-old.fix.time>maxRideGap ||
          next.get(name)?.train===old.train?"lost":trains.has(old.train)?"left":"gone");
      }
    });
    this.active=next;
    Object.assign(this.status,{at:now,trains:trains.size,riders:next.size,failed:false});
  }
  cancel(){
    this.feed?.cancel();
    this.feed=undefined;
    try{this.interrupt()}
    finally{
      this.active.clear();
      this.roster=undefined;
      this.clocks.clear();
      this.graph.clear();this.lines.clear();
      this.status=initialRailStatus();
    }
  }
  start(){
    const cfg=this.store.cfg;
    if(this.feed || !cfg.autoTrack || !cfg.railwayUrl)return;
    this.feed=new RailFeed(cfg.railwayUrl,this,this.remote);
    this.feed.start();
  }
}
