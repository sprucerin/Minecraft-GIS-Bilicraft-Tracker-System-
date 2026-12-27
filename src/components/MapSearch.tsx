import {useState} from "react";
import {Search} from "lucide-react";
import {lookup,type Place} from "../map/tools";
import {fmt} from "../utils/api";

export function MapSearch({index,world,choose}:{index:Place[];world:string;choose:(p:Place)=>void}) {
  const [text,set]=useState(""), [open,show]=useState(false), [pos,select]=useState(0);
  const hits=open?lookup(index,world,text):[];
  function pick(p:Place) {
    set(p.name); show(false); choose(p);
    if(document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  return <div className="placeSearch topSearch" onBlur={e=>{
    if(!e.currentTarget.contains(e.relatedTarget)) show(false);
  }}>
    <Search/>
    <input type="search" aria-label="地图搜索" placeholder="坐标、玩家、地标等" title="搜索坐标、玩家、车站、线路、星门或地标"
      value={text} onChange={e=>{set(e.target.value);show(true);select(0)}}
      onFocus={e=>{show(true);e.target.select()}} onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return;
        if(e.key==="Escape"){show(false);e.currentTarget.blur()}
        if(e.key==="Enter" && hits[pos]) pick(hits[pos]);
        if(["ArrowDown","ArrowUp"].includes(e.key) && hits.length){
          e.preventDefault();
          const i=(pos+(e.key==="ArrowDown"?1:-1)+hits.length)%hits.length;
          select(i);
          e.currentTarget.parentElement?.querySelectorAll("button")[i]?.scrollIntoView({block:"nearest"});
        }
      }}/>
    {open && text.trim() && <div className="placeResults">
      {!hits.length && <small>未找到位置。站点和地标使用当前世界的缓存，请先开启对应图层。</small>}
      {hits.map((p,i)=><button key={i} className={pos===i?"highlight":""} onMouseDown={e=>e.preventDefault()} onClick={()=>pick(p)}>
        <b>{p.name}{p.alias && " · "+p.alias}</b><small>{p.kind} · {p.world} · {fmt(p.x)}, {fmt(p.z)}</small></button>)}
    </div>}
  </div>;
}
