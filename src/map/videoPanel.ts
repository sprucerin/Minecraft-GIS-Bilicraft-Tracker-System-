import type {VideoJob} from "./videoScene";
import type {ReplayJob} from "./replayScene";
import type {HeatJob,HeatFrame} from "./heatVideo";
import type {atTime} from "../utils/replay";
import {getPaletteGradientLUT} from "../utils/heatmapBaker";
import {speedAt} from "../utils/track";
import {clock,date,instant} from "../utils/timeZone";
import {heatModes} from "../utils/videoPlan";
import {overlapColor} from "./overlap";

const light="#f0f5fb",dim="#9bafc6",gold="#ffc06c",mint="#60e9ce";
const compact=(n:number)=>String(Number(n.toPrecision(5)));
function duration(ms:number){
  if(ms<1000)return compact(ms/1000)+" 秒";
  const seconds=Math.floor(ms/1000);
  if(seconds<60)return seconds+" 秒";
  const pad=(v:number)=>String(v).padStart(2,"0");
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(pad).join(":");
}

// Draw in a separate, clipped 250 × 900 logical column. Even unusually
// long player names and world labels never cross the map boundary.
export function videoPanel(ctx:CanvasRenderingContext2D,left:number,job:VideoJob){
  const w=ctx.canvas.width-left,h=ctx.canvas.height;
  const palette="heat" in job?getPaletteGradientLUT(job.heat.colorPalette):null;
  let gradient:CanvasGradient|undefined;
  const online="heat" in job && job.layers.radar?job.players.filter(p=>p.isOnline &&
    p.currentWorld===job.camera.world && (p.lastX || p.lastZ)):[];
  function text(value:string,x:number,y:number,size:number,color=light,weight=500,max=210,right=false){
    ctx.font=weight+" "+size+'px "Segoe UI","Microsoft YaHei UI",sans-serif';
    ctx.fillStyle=color;
    ctx.textAlign=right?"right":"left";
    ctx.fillText(value,x,y,max);
  }
  function line(y:number){
    ctx.fillStyle="#2a3c50";
    ctx.fillRect(20,y,210,1);
  }
  function begin(world:string,title:string,time:number){
    ctx.save();
    ctx.translate(left,0);
    ctx.scale(w/250,h/900);
    ctx.beginPath();ctx.rect(0,0,250,900);ctx.clip();
    ctx.fillStyle="#0e1826";ctx.fillRect(0,0,250,900);
    ctx.fillStyle="#263951";ctx.fillRect(0,0,1.5,900);
    ctx.textBaseline="middle";
    ctx.fillStyle=mint;
    for(const [x,y] of [[20,24],[31,24],[20,35]])ctx.fillRect(x,y,9,9);
    ctx.fillStyle=gold;ctx.fillRect(31,35,9,9);
    text("Minecraft GIS",51,35,21,light,650,179);
    line(67);
    text(title,20,96,17,mint,600);
    text(world,20,132,27,light,650);
    text(clock(time),18,187,44,light,650);
    const zone=instant(time).split(" UTC").at(-1);
    text(date(time).split(" ")[0],20,225,16,dim,500,104);
    text("UTC"+zone,230,225,15,dim,500,102,true);
    line(251);
  }
  function end(progress:number){
    line(804);
    text(compact(job.rate)+"×",20,842,18,light,600,135);
    text(Math.floor(progress*100)+"%",230,842,18,gold,650,70,true);
    ctx.fillStyle="#2b4056";ctx.fillRect(20,868,210,7);
    ctx.fillStyle=gold;ctx.fillRect(20,868,210*progress,7);
    ctx.restore();
  }
  function metric(label:string,value:string,y:number,color=light){
    text(label,20,y,16,dim,500,89);
    text(value,230,y,17,color,600,120,true);
  }
  function range(label:string,t:number,y:number){
    text(label,20,y,16,dim);
    text(date(t),20,y+28,18,light,600);
  }
  return {
    heat(heat:HeatJob,frame:HeatFrame,progress:number){
      begin(heat.camera.world,heatModes[heat.mode],frame.time);
      range(heat.mode==="blend"?"本段开始":"记录开始",frame.from,284);
      range(heat.mode==="accumulate"?"累积至":heat.mode==="blend"?"本段结束":"记录结束",frame.to,357);
      line(424);
      if(heat.mode==="blend"){
        metric("当前时段",frame.slice+" / "+heat.count,458,mint);
        metric("单段时长",duration(heat.step),500);
      }else{
        if(heat.mode==="trail")metric("半衰期",duration(heat.halfLifeMs),458,mint);
        else metric("已累积",duration(frame.time-heat.start),458,mint);
        metric("单点增益",compact(heat.gain)+"×",500);
      }
      metric(heat.mode==="blend"?"本段点数":"已读点数",frame.points.toLocaleString("zh-CN"),542);
      line(580);
      text("热力强度",20,614,17,light,600);
      if(palette){
        if(!gradient){
          gradient=ctx.createLinearGradient(20,0,230,0);
          for(let i=0;i<256;i+=3){
            const k=4*i;
            gradient.addColorStop(i/255,"rgba("+palette[k]+","+palette[k+1]+","+palette[k+2]+","+palette[k+3]/255+")");
          }
        }
        ctx.fillStyle=gradient;ctx.fillRect(20,645,210,10);
      }
      text("低",20,680,15,dim);
      text("高",230,680,15,dim,500,45,true);
      if(heat.layers.radar){
        metric("导出时在线",online.length+" 人",734);
        const names=online.slice(0,2).map(p=>p.name).join(" · ")+(online.length>2?" …":"");
        text(names,20,768,15,dim);
      }
      end(progress);
    },
    replay(replay:ReplayJob,world:string,time:number,cursors:ReturnType<typeof atTime>[],progress:number,
      score:(i:number,time:number)=>number|undefined){
      begin(world,"轨迹回放",time);
      const {style,layers}=replay;
      text("回放玩家",20,283,16,dim);
      text(String(cursors.length),230,283,17,light,600,60,true);
      cursors.forEach((f,i)=>{
        const player=style.roster[i],y=321+97*i;
        const tint=cursors.length>1?player.tint:style.mode==="solid"?style.solid:f?.idle?gold:mint;
        ctx.fillStyle=tint;ctx.beginPath();ctx.arc(25,y,5,0,Math.PI*2);ctx.fill();
        text(player.name,39,y,19,light,650,191);
        if(!f || f.gap){
          text(f?.teleport?"传送中":!f || !replay.axis.online(time)?"离线":"无定位",20,y+31,16,dim);
        }else{
          const speed=speedAt(replay.records[i].trajectory,f,style.speed);
          text(speed.toFixed(1)+" 米/秒",20,y+29,16,light,500,108);
          text("海拔 "+Math.round(f.y)+" 米",230,y+29,16,light,500,100,true);
          text(f.world!==world?f.world:f.idle?"挂机":"在线",20,y+55,15,f.idle?gold:dim,500,100);
          if(layers.rail && layers.overlap && f.world===world){
            const value=score(i,time);
            text("重合度 "+(value===undefined?"—":value+"%"),230,y+55,15,overlapColor(value),500,106,true);
          }
        }
        if(i<cursors.length-1)line(y+76);
      });
      if(cursors.length<=3){
        line(600);
        range("回放开始",replay.axis.time(0),634);
        range("回放结束",replay.axis.time(replay.axis.length),710);
      }
      end(progress);
    }
  };
}
