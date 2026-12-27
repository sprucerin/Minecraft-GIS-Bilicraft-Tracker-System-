import {useEffect,useId,useState} from "react";
import {sensitivityThreshold} from "../travel";
import {Help} from "./Help";
import {RangeInput} from "./RangeInput";
import "./travelFilter.css";

export function Sensitivity({value,apply,help}:{value:number;apply:(n:number)=>void;help:string}){
  const id=useId();
  const [draft,preview]=useState<number>();
  const level=draft??value;
  useEffect(()=>{
    if(draft===undefined)return;
    const timer=setTimeout(()=>{apply(draft);preview(undefined)},120);
    return ()=>clearTimeout(timer);
  },[draft,apply]);
  return <div className="travelField sensitivity">
    <div className="travelName">
      <label htmlFor={id}>传送识别灵敏度</label>
      <Help label="传送识别灵敏度">{help}</Help>
      <output htmlFor={id}>{level}</output>
    </div>
    <RangeInput id={id} min={0} max={100} value={level} onChange={e=>preview(e.target.valueAsNumber)}
      onBlur={()=>{if(draft!==undefined){apply(draft);preview(undefined)}}}/>
    <div className="scoreTicks">{[0,50,75,100].map((n,i)=><button type="button" key={n}
      aria-pressed={level===n} onClick={()=>{preview(undefined);apply(n)}}>{["保守","标准","灵敏","最高"][i]}</button>)}</div>
    <div className="scoreCut">总分 ≥ <b>{sensitivityThreshold(level)}</b> 判为传送</div>
  </div>;
}
