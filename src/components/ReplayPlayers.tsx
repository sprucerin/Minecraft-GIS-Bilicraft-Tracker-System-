import {ColorField} from "./StrokePad";
import {useMemo,useState} from "react";
import {ExternalLink,Users,X} from "lucide-react";
import {PlayerAvatar} from "./PlayerAvatar";
import {getNameMCProfileUrl,sortPlayers} from "../utils/playerUtils";
import {playerColors,type ReplayPlayer} from "../utils/replay";
import type {PlayerStats} from "../types";
import {fmt} from "../utils/api";

type Props={
  players:PlayerStats[];
  roster:ReplayPlayer[];
  recolor:(name:string,tint:string)=>void;
  toggle:(name:string)=>void;
};

export function ReplayPlayers({players,roster,toggle,recolor}:Props){
  const [search,find]=useState("");
  const list=useMemo(()=>{
    const text=search.trim().toLowerCase();
    return sortPlayers(players.filter(p=>p.name.toLowerCase().includes(text)),"distance");
  },[players,search]);
  const multi=roster.length>1;
  const full=roster.length>=playerColors.length;
  return <details className="group playerPicker" open>
    <summary><Users/>玩家<small>{roster.length} / {playerColors.length}</small></summary>
    <input aria-label="搜索玩家 ID" type="search" placeholder="搜索玩家 ID" value={search} onChange={e=>find(e.target.value)}/>
    <select aria-label="选择玩家" value="" onChange={e=>{toggle(e.target.value);find("")}}>
      <option value="" disabled>{!list.length?"没有匹配的玩家":full?"已选满，选择已选玩家可移除":"选择玩家 · 可多选"}</option>
      {list.map(p=>{
        const selected=roster.some(r=>r.name===p.name);
        return <option key={p.name} value={p.name} disabled={full && !selected}>
          {selected?"✓ ":""}{p.name} · {fmt(p.totalDistanceTraveled)} 米{p.isOnline?" · 在线":""}
        </option>;
      })}
    </select>
    {!!roster.length && <div className="roster">
      {roster.map(({name,tint})=><div key={name} className="rosterPlayer" style={{color:multi?tint:undefined}}>
        <a href={getNameMCProfileUrl(name)} target="_blank" rel="noreferrer" title={name+" · NameMC"}>
          <PlayerAvatar name={name} size={28}/>
          {multi && <i aria-hidden="true"/>}<b>{name}</b><ExternalLink/>
        </a>
        {multi && <ColorField label={name} value={tint} change={c=>recolor(name,c)}/>}
        <button aria-label={"移除 "+name} onClick={()=>toggle(name)}><X/></button>
      </div>)}
    </div>}
  </details>;
}
