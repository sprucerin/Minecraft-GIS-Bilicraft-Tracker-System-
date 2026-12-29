import {useEffect,useState} from "react";
import {Database,ChartNoAxesCombined,Monitor,Radio} from "lucide-react";
import {api,errorText,fmt} from "../utils/api";
import type {TileCache} from "../../server/tileCache";
import {timings} from "../utils/performance";
import type {monitor} from "../../server/performance";
import {usePageVisible} from "../usePageVisible";

type Report=ReturnType<ReturnType<typeof monitor>["report"]> & {tiles:ReturnType<TileCache["report"]>};
const ms=(n?:number)=>n==null?"—":n.toFixed(2)+" ms";
const size=(n:number)=>n>=1024**3?(n/1024**3).toFixed(2)+" GiB":n>=1024**2?(n/1024**2).toFixed(2)+" MiB":(n/1024).toFixed(1)+" KiB";

export function Performance(){
  const visible=usePageVisible();
  const [data,set]=useState<Report>(),[error,fail]=useState("");
  useEffect(()=>{
    if(!visible)return;
    const controller=new AbortController(), {signal}=controller;
    let timer:number;
    async function read(){
      try {
        const result=await api<Report>("performance",{signal});
        if(!signal.aborted){set(result);fail("")}
      }catch(e){if(!signal.aborted)fail(errorText(e))}
      finally{if(!signal.aborted)timer=window.setTimeout(read,10000)}
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[visible]);
  const forecast=(days:number)=>data?.points?size(data.current*(1+days*data.added/data.points)):"—";
  return <div className="perf">
    <div className="row between"><h2><Radio/>运行状态</h2><small>服务数据每 10 秒更新 · 暂无测量时显示 —</small></div>
    {error && <p className="warning">{error}</p>}
    {data && <>
      <div className="metrics perfMain">
        <div>数据库占用<b>{size(data.disk)}</b><small>包含 SQLite 日志与共享内存文件</small></div>
        <div>保留轨迹点<b>{fmt(data.points)}</b><small>近 24 小时新增 {fmt(data.added)} 点</small></div>
        <div>近期采集成功率<b>{data.attempts?fmt(100*data.ok/data.attempts)+"%":"—"}</b><small>最近 {data.attempts} 次 · 成功 {data.ok} 次</small></div>
        <div>地图交互帧率<b>{timings.fps!=null?fmt(timings.fps)+" FPS":"—"}</b><small>本页最近一次连续拖动或缩放</small></div>
      </div>
      <div className="perfGrid">
        <div className="panel"><h2><Database/>存储与增长</h2>
          <dl><dt>数据库逻辑大小</dt><dd>{size(data.current)}</dd>
          <dt>预计 30 天后</dt><dd>{forecast(30)}</dd><dt>预计 365 天后</dt><dd>{forecast(365)}</dd>
          <dt>内存瓦片缓存</dt><dd>{size(data.tiles.bytes)} / {size(data.tiles.limit)}</dd>
          <dt>地图磁盘缓存</dt><dd>{data.tiles.disk?.enabled?size(data.tiles.disk.bytes)+" / "+size(data.tiles.disk.limit):"未启用"}</dd>
          <dt>磁盘瓦片命中</dt><dd>{fmt(data.tiles.diskHits)} 次</dd></dl>
          {data.tiles.disk?.lowSpace && <p className="warning">可用空间不足 1 GiB，已暂停写缓存。</p>}
          {!!data.tiles.disk?.failures && <p className="warning">缓存读写异常 {data.tiles.disk.failures} 次</p>}
          <small>按近 24 小时新增且仍保留的点数和当前平均占用估算。未扣除未来淘汰，不含备份和日志。底图统计服务端压缩瓦片，不含浏览器内存。</small>
        </div>
        <div className="panel"><h2><ChartNoAxesCombined/>数据库查询</h2>
          <dl><dt>上次查询</dt><dd>{data.last?.name??"—"}</dd>
          <dt>上次耗时</dt><dd>{ms(data.last?.ms)}</dd>
          <dt>95% 查询耗时不超过</dt><dd>{ms(data.p95)}</dd>
          <dt>近期样本</dt><dd>{data.queries} 次</dd></dl>
          <small>统计最近 100 次列表、轨迹、热力和统计查询，含服务端结果整理，不含网络和 JSON 传输。</small>
        </div>
        <div className="panel"><h2><Monitor/>地图与回放</h2>
          <dl><dt>热力图查询</dt><dd>{ms(timings.heatQuery)}</dd><dt>热力密度计算</dt><dd>{ms(timings.heatRender)}</dd>
          <dt>瓦片缓存命中</dt><dd>{data.tiles.hits + data.tiles.misses ? fmt(100*data.tiles.hits/(data.tiles.hits+data.tiles.misses))+"%" : "—"}</dd>
          <dt>上游瓦片平均耗时</dt><dd>{ms(data.tiles.meanMs ?? undefined)}</dd>
          <dt>上游异常 / 合并请求</dt><dd>{data.tiles.errors} / {data.tiles.merged}</dd>
          <dt>轨迹图层生成</dt><dd>{ms(timings.layers)}</dd></dl>
          <small>瓦片按服务启动后累计，其他为本页最近一次实测。热力查询含传输、解析和本地合并，密度耗时取自视野静止后的高清计算。轨迹图层含首次定位与索引构建。查看监控不会下载地图或刷新热力图。</small>
        </div>
      </div>
      {data.railMonitor && <RailHealth rail={data.railMonitor}/>}
      <Sources data={data}/>
      {data.traffic && <Traffic data={data.traffic}/>}
    </>}
    {!data && !error && <small>正在读取运行指标…</small>}
  </div>;
}

const hourLabel=(at:number)=>new Date(at).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
const timeLabel=(at:number)=>new Date(at).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
const pct=(n:number,total:number)=>total?fmt(n*100/total)+"%":"—";
function RailHealth({rail:r}:{rail:NonNullable<Report["railMonitor"]>}){
  const plugin=r.pluginOnline===undefined?"未知":r.pluginOnline?"在线":"离线";
  const mode={idle:"未启动",connecting:"连接中",ws:"实时推送",http:"HTTP 轮询"}[r.mode];
  return <section className="panel traffic">
    <h2><Radio/>铁路采集</h2>
    <div className="metrics perfMain">
      <div>铁路插件<b>{plugin}</b><small>最近确认 {r.metaAt?timeLabel(r.metaAt):"—"}</small></div>
      <div>列车数据<b>{r.failed?"重试中":mode}</b><small>推送重连 {r.reconnects} 次 · HTTP 失败 {r.pollErrors} / {r.polls}</small></div>
      <div>列车 / 已匹配乘客<b>{r.trains} / {r.riders}</b><small>异常采样 {r.rejected} 次</small></div>
      <div>铁路路网<b>{r.geometry?"已载入":"等待载入"}</b><small style={{overflowWrap:"anywhere"}}>版本 {r.geoVersion||"未知"}</small></div>
    </div>
    <small>最近列车数据 {r.at?timeLabel(r.at):"—"} · 最近推送或心跳 {r.lastFrame?timeLabel(r.lastFrame):"—"} · 铁路服务器时钟偏差约 {r.clockOffset==null?"—":r.clockOffset+" ms"}</small>
  </section>;
}
const mbps=(bytes:number)=>(bytes*8/1e6).toFixed(3)+" Mbps";
const names={poll:"Dynmap 玩家位置",dynmap:"Dynmap 配置与地标",railway:"铁路配置与线路",dynmapTiles:"Dynmap 瓦片",railwayTiles:"铁路瓦片"};
const reasons={timeout:"超时",connection:"连接失败",http:"HTTP 错误",invalid:"响应异常",local:"本地写入失败"};
function Sources({data:{sources,tiles,pollHours,incidents}}:{data:Report}){
  return <section className="panel traffic">
    <h2><Radio/>数据源与采集</h2>
    <small>瓦片请求中 {tiles.active} · 排队 {tiles.queued} · Dynmap 并发上限 {tiles.limits.dynmap.cap} · 铁路并发上限 {tiles.limits.railway.cap} · 两源合计最多 6 个。仅统计服务端请求，不含浏览器直连铁路图床。</small>
    <div className="trafficScroll"><table>
      <thead><tr>{["来源","上游请求","成功率","平均","P95","P99","缓存命中","使用旧缓存","暂缓","超时","连接失败","HTTP 错误","其他异常","上次成功"].map(k=><th key={k}>{k}</th>)}</tr></thead>
      <tbody>{sources.map(s=><tr key={s.channel}>
        <td>{names[s.channel]}</td><td>{fmt(s.attempts)}</td><td>{pct(s.ok,s.attempts)}</td>
        <td>{ms(s.meanMs)}</td><td>{ms(s.p95)}</td><td>{ms(s.p99)}</td><td>{pct(s.hits,s.lookups)}</td>
        <td>{s.stale}</td><td>{s.throttled}</td><td>{s.timeout}</td><td>{s.connection}</td>
        <td>{s.http}{s.lastHTTP?" · "+s.lastHTTP:""}</td><td>{s.invalid+s.local}</td><td>{s.lastOK?timeLabel(s.lastOK):"—"}</td>
      </tr>)}</tbody>
    </table></div>
    <small>上游请求不含纯缓存读取。缺图占位按有效响应统计。P95 和 P99 分别是最近最多 512 次请求中 95% 和 99% 的耗时上限。</small>
    <details><summary>每小时采集成功率 · 最近 24 小时</summary>
      <div className="trafficScroll"><table><thead><tr>{["开始时间","成功 / 总数","成功率","平均耗时","超时","连接失败","HTTP 错误","响应异常","写入失败"].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{pollHours.map(h=><tr key={h.at}><td>{hourLabel(h.at)}</td><td>{h.ok} / {h.attempts}</td><td>{pct(h.ok,h.attempts)}</td>
          <td>{ms(h.elapsed/h.attempts)}</td><td>{h.timeout}</td><td>{h.connection}</td><td>{h.http}</td><td>{h.invalid}</td><td>{h.local}</td></tr>)}</tbody>
      </table></div>{!pollHours.length && <small>暂无采集记录</small>}
    </details>
    <details><summary>采集中断记录 · 最近 {incidents.length} 段</summary>
      <div className="trafficScroll"><table><thead><tr><th>首次失败</th><th>结束时间</th><th>连续失败</th><th>首个原因</th></tr></thead>
        <tbody>{incidents.map((r,i)=><tr key={i}><td>{timeLabel(r.start)}</td><td>{r.end?timeLabel(r.end):"尚未恢复"}</td>
          <td>{r.failures}</td><td>{reasons[r.reason]} {r.status}</td></tr>)}</tbody>
      </table></div><small>连续失败归为一段，恢复或暂停采集时结束。每小时采集汇总与最近 100 段记录保存在本机服务器缓存中。其余指标从服务启动时开始统计。</small>
    </details>
  </section>;
}
function Traffic({data:{routes,hourly,started,perMinute,activeTabs,mapLoad,peak}}:{data:Report["traffic"]}){
  const total=routes.reduce((sum,r)=>sum+r.bytes,0);
  const requests=routes.reduce((sum,r)=>sum+r.requests,0);
  return <section className="panel traffic">
    <h2><Radio/>接口与出站流量</h2>
    <div className="perfSummary">
      <span>近 1 分钟活跃访客页 <b>{activeTabs}</b></span>
      <span>应用秒峰值 <b>{mbps(peak)}</b></span>
      <span>访客底图 P95 / P99 <b>{ms(mapLoad.p95)} / {ms(mapLoad.p99)}</b></span>
    </div>
    <small>按活跃标签页估算，非独立人数。底图从进入地图到首屏渲染完成，由浏览器上报，最近 {mapLoad.samples} 次。秒峰值按应用每秒送出的正文计算，不代表网卡瞬时速率。</small>
    <small>自 {hourLabel(started)} 服务启动以来共 {requests.toLocaleString()} 次请求，发送 {size(total)}。本小时 {size(hourly.at(-1)?.bytes??0)}。</small>
    <div className="trafficScroll">
      <table>
        <thead><tr>{["来源","接口","请求数","失败","平均耗时","P95","P99","累计发送","缓存命中率"].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{routes.map(r=>{
          const [role,...path]=r.key.split(" ");
          return <tr key={r.key}><td>{role==="visitor"?"访客":"管理"}</td><td>{path.join(" ")}</td>
            <td>{r.requests.toLocaleString()}</td><td>{r.errors}</td><td>{ms(r.meanMs)}</td><td>{ms(r.p95)}</td><td>{ms(r.p99)}</td><td>{size(r.bytes)}</td>
            <td title={r.lookups?r.hits+" / "+r.lookups:undefined}>{r.lookups?fmt(100*r.hits/r.lookups)+"%":"—"}</td></tr>;
        })}</tbody>
      </table>
    </div>
    <details><summary>每分钟流量与秒峰值 · 最近 60 分钟</summary>
      <div className="trafficScroll"><table><thead><tr><th>开始时间</th><th>请求数</th><th>发送量</th><th>秒峰值</th></tr></thead>
        <tbody>{perMinute.map(m=><tr key={m.at}><td>{hourLabel(m.at)}</td><td>{m.requests}</td><td>{size(m.bytes)}</td><td>{mbps(m.peak)}</td></tr>)}</tbody>
      </table></div>
    </details>
    <details><summary>每小时发送量 · 最近 24 小时</summary>
      <dl>{hourly.slice().reverse().map(h=><div key={h.at}><dt>{hourLabel(h.at)} 起</dt><dd>{size(h.bytes)}</dd></div>)}</dl>
    </details>
    <small>按浏览器当地时间显示。计入应用发出的响应正文，包含应用内压缩，不含响应头和代理处理。失败含请求中断与 HTTP 错误。命中率仅统计服务端参与缓存的查询和瓦片。</small>
  </section>;
}
