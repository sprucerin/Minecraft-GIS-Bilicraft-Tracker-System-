import {useMemo,useState} from "react";
import {ArrowLeft,Flame,MapPin,Pencil,RefreshCw,Scan,Save,Trash2,X} from "lucide-react";
import {LayerList,Sidebar,WorldSelect,type PageProps} from "./common";
import {MapView} from "./MapView";
import {defaultLayers} from "../map/vectors";
import type {Bounds,XY} from "../map/coordinates";
import {errorText,fmt,post} from "../utils/api";
import {modes} from "../learning";
import {endpointModes,type EndpointMode} from "../utils/jumpEndpoints";
import {Help} from "./Help";
import {useZoneHeat} from "./zoneHeat";

const describe=(b:Bounds)=>"X "+b.minX+" ～ "+b.maxX+" · Z "+b.minZ+" ～ "+b.maxZ;

export function TeleportZones({app,active,close}:PageProps & {close:()=>void}){
  const [world,choose]=useState("Paralon");
  const [layers,setLayers]=useState(defaultLayers);
  const heat=useZoneHeat({app,active},world);
  const [box,select]=useState<Bounds|null>(null);
  const [drawing,draw]=useState(false);
  const [focus,locate]=useState<XY>();
  const [name,rename]=useState("");
  const [editing,edit]=useState<{id:string;previousName:string;name:string}>();
  const [busy,save]=useState(false);
  const zones=useMemo(()=>app.settings.teleportZones.filter(z=>z.world===world),[app.settings.teleportZones,world]);
  const nextName="传送区 "+(zones.length+1);
  function switchWorld(w:string){
    if(w===world)return;
    draw(false);select(null);rename("");edit(undefined);locate(undefined);heat.choosePlayer("");choose(w);
  }
  async function update(data:{action:"add";zone:Bounds & {world:string;name:string}}|{action:"remove";id:string}|
    {action:"rename";id:string;previousName:string;name:string}){
    if(busy)return;
    save(true);
    try{
      await post("teleport-zones",data);
      if(data.action==="add"){select(null);rename("")}
      if(data.action==="rename")edit(undefined);
      await app.refresh();
      app.notify({add:"已保存传送区",rename:"已重命名传送区",remove:"已移除传送区"}[data.action]);
    }catch(e){app.notify(errorText(e))}
    finally{save(false)}
  }
  return <div className="workbench zoneEditor">
    <Sidebar title="传送区标记" icon={<Scan/>} footer={
      <button onClick={close} disabled={busy}><ArrowLeft/>返回系统设置</button>}>
      <div className="group">
        <WorldSelect world={world} onWorld={switchWorld}/>
        <small>拖动地图框选矩形。保存后，在回放或玩家统计的传送识别设置中开启「传送区识别」。</small>
        <button className="primary" aria-pressed={drawing} disabled={busy} onClick={()=>{select(null);draw(!drawing)}}>
          {drawing?<><X/>取消绘制</>:<><Scan/>{box?"重新绘制":"绘制传送区"}</>}
        </button>
        {box && <form className="zoneDraft" onSubmit={e=>{
          e.preventDefault();
          void update({action:"add",zone:{...box,world,name:name.trim()||nextName}});
        }}>
          <label>传送区名称<input value={name} onChange={e=>rename(e.target.value)} placeholder={nextName} maxLength={60}/></label>
          <small>{describe(box)}</small>
          <div className="row"><button className="primary" disabled={busy}><Save/>保存传送区</button>
            <button type="button" disabled={busy} onClick={()=>{select(null);rename("")}}>取消</button></div>
        </form>}
      </div>
      <div className="group zoneHeat">
        <h3><Flame/>传送热力图
          <Help label="传送热力图">按回放当前的模型或规则和灵敏度，统计当前世界保留的全部历史，排除黑名单。每次传送的起点和终点各计一次。找 home 时，选择玩家并查看「仅终点」，放大反复到达的热点后框选。点击刷新可纳入最新采集记录。</Help>
          <label className="toggle"><input type="checkbox" aria-label="传送热力图" checked={heat.enabled}
            onChange={e=>heat.toggle(e.target.checked)}/></label>
        </h3>
        {heat.enabled && <>
          <div className="choices" role="group" aria-label="传送端点">
            {(Object.keys(endpointModes) as EndpointMode[]).map(key=><button key={key}
              aria-pressed={heat.mode===key} onClick={()=>heat.chooseMode(key)}>{endpointModes[key]}</button>)}
          </div>
          <select aria-label="传送热力图玩家" value={heat.player} disabled={!heat.groups.length}
            onChange={e=>heat.choosePlayer(e.target.value)}>
            <option value="">全部玩家</option>
            {heat.groups.map(g=><option key={g.name} value={g.name}>{g.name} · {fmt(g.points.length/4)} 次</option>)}
          </select>
          <div className="row">
            <div role="status">
              <strong>{heat.busy?"正在统计传送…":heat.count?fmt(heat.count)+" 次传送":heat.error?"统计失败":"暂无传送记录"}</strong>
              <small>全部历史 · {modes[app.travel.active?.mode??"manual"]} ≥ {app.travel.rule.threshold} 分</small>
            </div>
            <button className="icon" title="刷新传送热力图" aria-label="刷新传送热力图" disabled={heat.busy}
              onClick={heat.refresh}><RefreshCw className={heat.busy?"spin":""}/></button>
          </div>
          {heat.error && <small role="alert">{heat.error}{heat.count?"，仍显示上次结果。":""}</small>}
          {!app.travel.loading && app.travel.warning && <small>{app.travel.warning}</small>}
        </>}
      </div>
      <div className="group">
        <h3><MapPin/>当前世界 · {zones.length} 个传送区</h3>
        {!zones.length && <small>尚未标记传送区</small>}
        {zones.map(z=>editing?.id===z.id?<form className="zoneDraft" key={z.id} onSubmit={e=>{
          e.preventDefault();
          const next=editing.name.trim();
          if(next && next!==editing.previousName)void update({action:"rename",...editing,name:next});
        }}>
          <label>重命名传送区<input autoFocus required maxLength={60} disabled={busy} value={editing.name}
            onFocus={e=>e.currentTarget.select()} onChange={e=>edit({...editing,name:e.target.value})}
            onKeyDown={e=>{if(e.key==="Escape" && !e.nativeEvent.isComposing)edit(undefined)}}/></label>
          <small>{describe(z)}</small>
          <div className="row">
            <button className="primary" disabled={busy || !editing.name.trim() || editing.name.trim()===editing.previousName}><Save/>保存名称</button>
            <button type="button" disabled={busy} onClick={()=>edit(undefined)}>取消</button>
          </div>
        </form>:<div key={z.id} className="zoneRow">
          <button title={"定位 "+z.name} onClick={()=>locate({x:(z.minX+z.maxX)/2,z:(z.minZ+z.maxZ)/2})}>
            <strong>{z.name}</strong><small>{describe(z)}</small>
          </button>
          <button className="icon" title="重命名传送区" aria-label={"重命名 "+z.name} disabled={busy}
            onClick={()=>edit({id:z.id,previousName:z.name,name:z.name})}><Pencil/></button>
          <button className="icon" aria-label={"删除 "+z.name} disabled={busy} onClick={()=>{
            if(confirm("删除传送区「"+z.name+"」？此操作不会删除玩家记录。"))void update({action:"remove",id:z.id});
          }}><Trash2/></button>
        </div>)}
      </div>
      <LayerList layers={layers} set={setLayers}/>
    </Sidebar>
    <MapView world={world} switchWorld={switchWorld} active={active} empty={false} app={app} layers={layers}
      enableRail={()=>setLayers(l=>({...l,rail:true}))} focus={focus} zones={zones}
      heat={heat.image?.picture} heatBounds={heat.image?.bounds} onCamera={heat.moved}
      legend={heat.image && <span className="legend">少<i className="thermal"/>多</span>}
      box={box} select={select} drawing={{active:drawing,set:draw}}/>
  </div>;
}
