import {useEffect, useRef, useState, type FormEvent} from "react";
import {usePageVisible} from "../usePageVisible";
import {AlertTriangle, Route, Save, Trash2} from "lucide-react";
import {worldBounds} from "../map/coordinates";
import {validLimits,worlds,type AlertPage,type Limits,type PositionAlert} from "../positionAlerts";
import {api, post, atInstant, errorText, instant} from "../utils/api";
import {duration} from "../utils/playerUtils";
import {Toggle, type PageProps} from "./common";

const key="bilicraft.positionLimits.v1";
const names={Paralon:"帕拉伦",HyperionVoid:"海伯利安"};
function loadLimits():Limits {
  try {
    const raw=JSON.parse(localStorage.getItem(key)??"null");
    if (validLimits(raw)) return raw;
  } catch { /* A browser may disable local storage. */ }
  return {
    Paralon:{...worldBounds("Paralon"),enabled:false},
    HyperionVoid:{...worldBounds("HyperionVoid"),enabled:false}
  };
}

function Results({app,active,limits}:{limits:Limits} & PageProps) {
  const [cursors,turn]=useState<number[]>([]);
  const before=cursors.at(-1);
  const [page,show]=useState<AlertPage>();
  const [problem,fail]=useState("");
  const [pending,prepare]=useState<PositionAlert>();
  const [deleting,busy]=useState(false);
  const [retry,refresh]=useState(0);
  const revision=useRef(app.status.heatRevision);
  revision.current=app.status.heatRevision;
  const visible=usePageVisible();
  useEffect(()=>{show(undefined)},[active,limits,before,retry,app.manual,pending]);
  useEffect(()=>{
    if(!visible || !active || pending)return;
    const controller=new AbortController();
    const {signal}=controller;
    fail("");
    let timer:number;
    let seen=-1;
    async function read(){
      if(seen!==revision.current){
        const version=revision.current;
        try{
          const data=await api<AlertPage>("position-alerts",{
            method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({limits,before}),signal
          });
          signal.throwIfAborted();
          seen=version;
          show(data);
          fail("");
        }catch(e){
          if(!signal.aborted)fail(errorText(e));
          return;
        }
      }
      // Refresh just the first indexed page, including merged stops and retention changes.
      if(!before && !signal.aborted)timer=window.setTimeout(read,2500);
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[active,limits,before,retry,app.manual,pending,visible]);

  useEffect(()=>{prepare(undefined)},[active,app.manual]);

  async function remove(point:PositionAlert){
    if(deleting)return;
    if(!pending){prepare(point);return}
    if(pending!==point)return;
    busy(true);
    try {
      await api("position-alerts/"+point.id,{
        method:"DELETE", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({point,limits,snapshotId:app.status.snapshotId})
      });
      app.notify("已删除 "+point.name+" 的一个轨迹点");
      await app.refresh();
    } catch(e) {
      app.notify("删除失败 · "+errorText(e));
    } finally {
      busy(false);
      prepare(undefined);
    }
  }

  function replay(point:PositionAlert){
    const t=point.timestamp;
    const start=atInstant({kind:"custom",start:"",end:""},"start",Math.max(0,t-300000));
    app.go("trajectory",point.name,point.world,atInstant(start,"end",t+300000),point);
  }
  return <div className="panel alertTable">
    <div className="row between"><h2><AlertTriangle/>异常位置</h2>
      <small>{app.timeZone} · 按写入顺序倒序</small></div>
    <small>再次点击确认后直接删除源记录，不另做备份。合并点包含整段停留，删除后按前后位置重新计算轨迹和移动里程。</small>
    {problem && <div className="row warning">{problem}<button onClick={()=>refresh(retry+1)}>重试</button></div>}
    {!problem && !page && <small role="status">正在检查历史记录…</small>}
    {page && (page.rows.length ? <div className="scroll"><table>
      <thead><tr><th>玩家</th><th>记录时间</th><th>世界</th><th>X</th><th>Z</th><th>操作</th></tr></thead>
      <tbody>{page.rows.map(p=>{
        const b=limits[p.world];
        return <tr key={p.id}><td><b>{p.name}</b></td><td>{instant(p.timestamp)}
            {p.endTime>p.timestamp && <small className="mergedTime">合并停留 · {duration(p.endTime-p.timestamp)}</small>}</td><td>{p.world}</td>
          <td className={p.x<b.minX||p.x>b.maxX?"outside":""}>{p.x}</td>
          <td className={p.z<b.minZ||p.z>b.maxZ?"outside":""}>{p.z}</td>
          <td><div className="row pointActions">
            {pending===p
              ? <button disabled={deleting} aria-label="取消删除" onClick={()=>prepare(undefined)}>取消</button>
              : <button disabled={!!pending || deleting} onClick={()=>replay(p)} title="定位到记录时刻，查看前后各 5 分钟的轨迹"><Route/>回放</button>}
            <button type="button" className={"removePoint"+(pending===p?" confirming":"")}
              disabled={deleting || !!pending && pending!==p} onClick={()=>void remove(p)}>
              <Trash2/>{pending!==p?"删除此点":deleting?"删除中…":"确认删除"}
            </button></div></td></tr>;
      })}</tbody></table></div> : <small>未发现超出已保存范围的记录。</small>)}
    <div className="row between">
      <small>第 {cursors.length+1} 页{page && " · 本页 "+page.rows.length+" 条"}{!before && " · 自动检查新记录"}</small>
      <div className="row">
        <button disabled={!before || !!pending} onClick={()=>turn(cursors.slice(0,-1))}>上一页</button>
        <button disabled={!page?.more || !!pending} onClick={()=>page && turn([...cursors,page.rows.at(-1)!.id])}>下一页</button>
      </div>
    </div>
  </div>;
}

export function PositionAlerts({app,active}:PageProps){
  const [limits,apply]=useState(()=>app.status.positionLimits??loadLimits());
  const [saving,busy]=useState(false);
  const [draft,set]=useState(limits);
  const [saved,note]=useState("");
  const dirty=JSON.stringify(limits)!==JSON.stringify(draft);
  async function save(e:FormEvent){
    e.preventDefault();
    if(!validLimits(draft))return;
    busy(true);
    try{
      const data=await post<Limits>("position-alerts/rules",{limits:draft});
      apply(data);set(data);
      note("告警范围已保存");
      await app.refresh();
    }catch(e){note(errorText(e))}
    finally{busy(false)}
  }
  return <div className="positionAlerts">
    <form className="panel alertRules" onSubmit={save}>
      <h2><AlertTriangle/>正常坐标范围</h2>
      <small>范围包含边界。任意一轴越界即列出该记录，两轴都越界也只计一次。规则保存在服务器数据库中。首次启用或更改范围时检查历史记录，之后只检查新增点。</small>
      {worlds.map(world=>{
        const b=draft[world];
        const change=(patch:Partial<typeof b>)=>{note("");set({...draft,[world]:{...b,...patch}})};
        const field=(k:"minX"|"maxX"|"minZ"|"maxZ",text:string)=>
          <label>{text}<input type="number" step="any" required disabled={!b.enabled}
            aria-label={world+" "+text} value={Number.isFinite(b[k])?b[k]:""}
            onChange={e=>change({[k]:e.target.valueAsNumber})}/></label>;
        return <div className="limitWorld" key={world}>
          <Toggle label={names[world]+" · "+world} on={b.enabled} change={enabled=>change(!enabled && !validLimits(draft)?{...limits[world],enabled}:{enabled})}/>
          <div className="fields">{field("minX","X 最小值")}{field("maxX","X 最大值")}
            {field("minZ","Z 最小值")}{field("maxZ","Z 最大值")}</div>
          {(b.minX>b.maxX || b.minZ>b.maxZ) && <small className="warning">最小值不能大于最大值</small>}
        </div>;
      })}
      <button className="primary" disabled={saving || !dirty || !validLimits(draft)}><Save/>保存告警范围</button>
      <small role="status">{saving?"正在保存…":saved || (dirty?"保存后将按新的范围重新检查。":"")}</small>
    </form>
    {worlds.some(w=>limits[w].enabled)
      ? <Results key={app.status.snapshotId+JSON.stringify(limits)} app={app} active={active} limits={limits}/>
      : <div className="panel alertTable"><h2>异常位置</h2>
        <small>告警尚未开启。启用需要检查的世界，确认坐标范围后保存即可查看。</small></div>}
  </div>;
}
