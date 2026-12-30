import type {RailLineTotals,TravelTotals} from "../travelStats.ts";

type Row=TravelTotals & {id:string;label:string};
export type RailSystemRow=Row & {lines:Row[]};
const text=(v:unknown)=>typeof v==="string"?v.trim():"";
const row=(id:string,label:string):Row=>({id,label,count:0,meters:0,ms:0});
function add(target:TravelTotals,values:TravelTotals){
  target.count+=values.count;
  target.meters+=values.meters;
  target.ms+=values.ms;
}

// Join the small per-line aggregates to the same catalogue as the map.
// Old fixes only have names. Never assign one ride to two namesakes.
export function railSystems(values:RailLineTotals[],lines:unknown,systems:unknown,by:keyof TravelTotals){
  const groups=new Map<string,RailSystemRow>();
  const labels=new Map<string,string>();
  const exact=new Map<string,Row>(),named=new Map<string,Row|null>();
  function group(id:string,label:string){
    let g=groups.get(id);
    if(!g)groups.set(id,g={...row(id,label),lines:[]});
    return g;
  }
  if(Array.isArray(systems))for(const s of systems){
    if(text(s?.id) && text(s.name))labels.set(text(s.id),text(s.name));
  }
  if(Array.isArray(lines))for(const l of lines){
    const id=text(l?.id),system=text(l?.systemId),name=text(l?.name)||id;
    if(!id || id==="contact" || system==="contact" || exact.has(id))continue;
    const g=system?group("system:"+system,labels.get(system)??system):group("other","未归属线路");
    const item=row(id,name);
    g.lines.push(item);
    exact.set(id,item);
    named.set(name,named.has(name)?null:item);
  }
  const unmatched=new Map<string,Row>();
  for(const v of values){
    let target=!v.express && (v.lineId?exact.get(v.lineId):named.get(v.label));
    if(!target){
      const key=JSON.stringify([v.express,v.lineId,v.label]);
      target=unmatched.get(key);
      if(!target){
        const g=v.express?group("express","快速车"):group("other","未归属线路");
        unmatched.set(key,target=row(key,v.label));
        g.lines.push(target);
      }
    }
    add(target,v);
  }
  const order=(a:Row,b:Row)=>b[by]-a[by] || b.count-a.count || a.label.localeCompare(b.label,"zh-CN",{numeric:true});
  for(const g of groups.values()){
    g.lines.sort(order);
    for(const l of g.lines)add(g,l);
  }
  return [...groups.values()].sort(order);
}
