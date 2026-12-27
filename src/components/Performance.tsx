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
        <div>近期采集成功率<b>{data.attempts?fmt(100*data.ok/data.attempts)+"%":"—"}</b><small>本次服务运行 · {data.ok} / {data.attempts} 次</small></div>
        <div>地图交互帧率<b>{timings.fps!=null?fmt(timings.fps)+" FPS":"—"}</b><small>本页最近一次连续拖动或缩放</small></div>
      </div>
      <div className="perfGrid">
        <div className="panel"><h2><Database/>存储与增长</h2>
          <dl><dt>数据库逻辑大小</dt><dd>{size(data.current)}</dd>
          <dt>预计 30 天后</dt><dd>{forecast(30)}</dd><dt>预计 365 天后</dt><dd>{forecast(365)}</dd>
          <dt>服务端底图缓存</dt><dd>{size(data.tiles.bytes)} / {size(data.tiles.limit)}</dd></dl>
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
      {data.traffic && <Traffic data={data.traffic}/>}
    </>}
    {!data && !error && <small>正在读取运行指标…</small>}
  </div>;
}

const hourLabel=(at:number)=>new Date(at).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
function Traffic({data:{routes,hourly,started}}:{data:Report["traffic"]}){
  const total=routes.reduce((sum,r)=>sum+r.bytes,0);
  const requests=routes.reduce((sum,r)=>sum+r.requests,0);
  return <section className="panel traffic">
    <h2><Radio/>接口与出站流量</h2>
    <small>自 {hourLabel(started)} 服务启动以来共 {requests.toLocaleString()} 次请求，发送 {size(total)}。本小时 {size(hourly.at(-1)?.bytes??0)}。</small>
    <div className="trafficScroll">
      <table>
        <thead><tr>{["来源","接口","请求数","失败","平均耗时","累计发送","缓存命中率"].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{routes.map(r=>{
          const [role,...path]=r.key.split(" ");
          return <tr key={r.key}><td>{role==="visitor"?"访客":"管理"}</td><td>{path.join(" ")}</td>
            <td>{r.requests.toLocaleString()}</td><td>{r.errors}</td><td>{ms(r.meanMs)}</td><td>{size(r.bytes)}</td>
            <td title={r.lookups?r.hits+" / "+r.lookups:undefined}>{r.lookups?fmt(100*r.hits/r.lookups)+"%":"—"}</td></tr>;
        })}</tbody>
      </table>
    </div>
    <details><summary>每小时发送量 · 最近 24 小时</summary>
      <dl>{hourly.slice().reverse().map(h=><div key={h.at}><dt>{hourLabel(h.at)} 起</dt><dd>{size(h.bytes)}</dd></div>)}</dl>
    </details>
    <small>按浏览器当地时间显示。计入应用发出的响应正文，包含应用内压缩，不含响应头和代理处理。失败含请求中断与 HTTP 错误。命中率仅统计服务端参与缓存的查询和瓦片。</small>
  </section>;
}
