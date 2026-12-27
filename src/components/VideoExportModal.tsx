import {useEffect,useRef,useState} from "react";
import {FolderOpen,Video} from "lucide-react";
import {Modal,Toggle} from "./common";
import {errorText,instant,local,localTimes} from "../utils/api";
import {showTiming,videoClock,replayTiming,type TimingInput} from "../utils/replayTiming";
import type {ReplayJob} from "../map/replayScene";
import type {Profile} from "../map/encodeVideo";

import type {HeatView} from "../map/heatVideo";
import type {VideoJob} from "../map/videoScene";
import type {Bounds} from "../map/coordinates";
import {displayZone} from "../utils/timeZone";
import {videoBounds} from "../map/videoBounds";
import {continuousHeat,heatModes,heatSequence,panelWidth,videoSize,type HeatMode,type HeatProgram} from "../utils/videoPlan";

type Picker = (options:{
  suggestedName:string; types:{description:string;accept:Record<string,string[]>}[];
  excludeAcceptAllOption:boolean;
})=>Promise<FileSystemFileHandle>;

const picker=(window as Window & {showSaveFilePicker?:Picker}).showSaveFilePicker;
const resolutions=[720,1080,1440,2160];

export function VideoExportModal({job,close}:{job:ReplayJob|HeatView;close:()=>void}){
  const heat="heat" in job?job:undefined;
  const [preset,setPreset]=useState(1080);
  const [full,setFull]=useState(false);
  const [border,setBorder]=useState<Bounds>();
  const [borderError,borderFail]=useState("");
  const [start,setStart]=useState(()=>heat?local(heat.from):"");
  const [later,setLater]=useState(()=>!!heat && localTimes(start)[1]===heat.from);
  const [mode,setMode]=useState<HeatMode>("blend");
  const [end,setEnd]=useState(()=>heat?local(heat.to):"");
  const [endLater,setEndLater]=useState(()=>!!heat && localTimes(end)[1]===heat.to);
  const [initial,setInitial]=useState("0");
  const [halfLife,setHalfLife]=useState("");
  const [gain,setGain]=useState({accumulate:"1",trail:"5"});
  const [minutes,setMinutes]=useState(()=>heat?showTiming(Math.max(1,Math.floor((heat.to-heat.from)/24))/60000):"");
  const [count,setCount]=useState("24");
  const [timing,setTiming]=useState<TimingInput>({field:"seconds",value:"12"});
  const [fps,setFps]=useState(30);
  const [profile,setProfile]=useState<Profile>();
  const [file,setFile]=useState<FileSystemFileHandle>();
  const [error,fail]=useState("");
  const [progress,report]=useState("");
  const [fraction,update]=useState(0);
  const task=useRef<AbortController|null>(null);
  const world=job.camera.world;
  const bounds=full?border:undefined;
  const {width,height}=videoSize(preset,bounds);
  const times=localTimes(start);
  const from=times[later && times.length===2?1:0];
  const ends=localTimes(end);
  const to=ends[endLater && ends.length===2?1:0];
  const length=mode==="blend"?Math.round(+minutes*60000)*Number(count):
    to-from-(mode==="accumulate"?Math.round(+initial*60000):0);
  const autoHalfLife=Number.isFinite(length)?Math.max(1,Math.round(length/30000)):1;
  const linked=replayTiming(length,timing);
  const value=(field:TimingInput["field"])=>timing.field===field?timing.value:linked?showTiming(linked[field]):"";
  let sequence:HeatProgram|undefined, issue="", frames=0;
  try{
    if(heat)sequence=mode==="blend"?{mode,...heatSequence(from,+minutes,+count,timing,fps)}:
      continuousHeat(mode,from,to,timing,+initial,halfLife===""?autoHalfLife:+halfLife,+gain[mode]);
    frames=videoClock("axis" in job?job.seconds:sequence!.seconds,fps).frames;
  }catch(e){issue=errorText(e)}
  const pending=full && !bounds;
  const ready=profile && profile.width===width && profile.height===height && profile.fps===fps && !pending && !issue;
  useEffect(()=>{
    if(!full || border)return;
    const ctrl=new AbortController();
    borderFail("");
    videoBounds(world,ctrl.signal).then(rect=>{
      if(!ctrl.signal.aborted)setBorder(rect);
    }).catch(e=>{if(!ctrl.signal.aborted)borderFail(errorText(e))});
    return ()=>ctrl.abort();
  },[world,full,border]);
  const extension=profile?.extension;
  const name="Minecraft-GIS-"+("axis" in job?job.axis.time(0):"Heat-"+mode+"-"+from)+"."+extension;
  const validFile=file && extension && file.name.toLowerCase().endsWith("."+extension)?file:undefined;
  useEffect(()=>{
    let current=true;
    setProfile(undefined);fail("");
    import("../map/encodeVideo").then(async m=>{
      const result=await m.videoProfile({width,height,fps});
      if(current)setProfile(result);
    }).catch(e=>{if(current)fail(errorText(e))});
    return ()=>{current=false};
  },[width,height,fps]);
  useEffect(()=>()=>task.current?.abort(),[]);

  async function choose(){
    if(!picker || !profile || !ready)return;
    try{
      const handle=await picker.call(window,{suggestedName:name,excludeAcceptAllOption:true,
        types:[{description:heat?"热力图视频":"轨迹回放视频",accept:{[profile.mime]:["."+profile.extension]}}]});
      if(!handle.name.toLowerCase().endsWith("."+profile.extension))throw Error("请选择 ."+profile.extension+" 文件");
      setFile(handle);fail("");
    }catch(e){if(!(e instanceof DOMException && e.name==="AbortError"))fail(errorText(e))}
  }
  async function startExport(){
    if(!profile || !ready || task.current)return;
    const output:VideoJob="axis" in job?{...job,full:bounds}:{...job,...sequence!,full:bounds};
    const token=new AbortController();
    task.current=token;
    report(heat?"准备地图和热力点…":"准备地图和轨迹…");fail("");update(0);
    try{
      const {encodeVideo}=await import("../map/encodeVideo");
      await encodeVideo(output,profile,validFile,name,token.signal,(done,total)=>{
        report(done===total?"正在保存视频…":"正在渲染  "+done+" / "+total+" 帧");
        update(done/total);
      });
      if(!token.signal.aborted)close();
    }catch(e){
      if(!token.signal.aborted)fail(errorText(e));
      token.abort();
    }finally{task.current=null;report("")}
  }
  const busy=!!progress;
  function cancel(){
    if(task.current)task.current.abort();
    else close();
  }
  return <Modal title={heat?"导出热力图视频":"导出回放视频"} close={cancel}>
    {"axis" in job && <div className="videoRange">
      <div className="row between"><b>完整时间轴</b><strong>{showTiming(job.seconds)} 秒 · {showTiming(job.rate)}×</strong></div>
      <small>{instant(job.axis.time(0))}<br/>{instant(job.axis.time(job.axis.length))}</small>
    </div>}
    <fieldset disabled={busy}>
      {heat && <>
        <div className="heatModes" role="group" aria-label="热力图模式">
          {(Object.keys(heatModes) as HeatMode[]).map(id=>
            <button type="button" key={id} aria-pressed={mode===id} onClick={()=>setMode(id)}>{heatModes[id]}</button>)}
        </div>
        <small className="modeHint">{mode==="blend"?"将记录分成连续时段，相邻两张热力图平滑交替。":
          mode==="accumulate"?"固定起点，随播放不断加入新点。首帧可先展示一段已有记录。":
          "每个点从出现时开始减弱。半衰期越长，拖尾保留越久。"}</small>
        <label>{mode==="blend"?"首张开始时间":"开始时间"} · {displayZone()}
          <input type="datetime-local" step="0.001" value={start} onChange={e=>{setStart(e.target.value);setLater(false)}}/>
        </label>
        {times.length===2 && <Toggle label="开始时刻采用第二次" on={later} change={setLater}/>}
        {mode!=="blend" && <>
          <label>结束时间 · {displayZone()}
            <input type="datetime-local" step="0.001" value={end} onChange={e=>{setEnd(e.target.value);setEndLater(false)}}/>
          </label>
          {ends.length===2 && <Toggle label="结束时刻采用第二次" on={endLater} change={setEndLater}/>}
        </>}
        <div className="fields">
          {mode==="blend"?<>
            <label>每张覆盖时长（分钟）<input type="number" min="0" step="any" value={minutes} onChange={e=>setMinutes(e.target.value)}/></label>
            <label>热力图张数<input type="number" min="2" max="10000" value={count} onChange={e=>setCount(e.target.value)}/></label>
          </>:<>
            {mode==="accumulate"?
              <label>首帧预先累积（分钟）<input type="number" min="0" step="any" value={initial} onChange={e=>setInitial(e.target.value)}/></label>:
              <label>余辉半衰期（秒）<input type="number" min="0" step="any" value={halfLife} placeholder={"自动 · "+autoHalfLife} onChange={e=>setHalfLife(e.target.value)}/></label>}
            <label>单点增益（×）<input type="number" min="0" max="100" step="any" value={gain[mode]} onChange={e=>setGain({...gain,[mode]:e.target.value})}/></label>
          </>}
          <label>视频时长（秒）<input type="number" min="0" step="any" value={value("seconds")} onChange={e=>setTiming({field:"seconds",value:e.target.value})}/></label>
          <label>播放倍速（×）<input type="number" min="0" step="any" value={value("rate")} onChange={e=>setTiming({field:"rate",value:e.target.value})}/></label>
        </div>
        <div className="videoRange">
          <div className="row between"><b>{heatModes[mode]}</b><strong>{frames?frames+" 帧":"—"}</strong></div>
          {sequence && <small>{sequence.mode==="trail"?
            "每过 "+sequence.halfLifeMs/1000+" 秒记录时间，单点热量减半，相当于视频中 "+Number((sequence.halfLifeMs/1000/sequence.rate).toPrecision(3))+" 秒。":
            sequence.mode==="accumulate"?"首帧累积至 "+instant(sequence.start+sequence.initialMs):
            "结束于 "+instant(sequence.end)+"（不含）"}</small>}
          {sequence?.mode==="trail" && sequence.halfLifeMs*fps<sequence.rate*1000 &&
            <small className="warning">半衰期短于一帧对应的时间，建议增大半衰期或延长视频。</small>}
          <small>在本机渲染，沿用当前配色、热力参数和图层。{heat.layers.radar && "雷达标记固定为打开导出时的在线位置。"}</small>
        </div>
      </>}
      <Toggle label="全图范围" on={full} change={setFull}/>
      {full && <small>{bounds?world+" · "+showTiming(bounds.maxX-bounds.minX)+" × "+showTiming(bounds.maxZ-bounds.minZ)+" 米 · 固定全图视野":
        borderError?"无法确定地图范围":"正在读取 "+world+" 的世界边界…"}</small>}
      <div className="fields">
        <label>分辨率<select disabled={pending} value={preset} onChange={e=>setPreset(+e.target.value)}>
          {resolutions.map(h=>{
            const size=videoSize(h,bounds);
            return <option key={h} value={h}>{pending?"读取中…":size.width+" × "+size.height+(size.width===3840?" · 4K":"")}</option>;
          })}
        </select></label>
        <label>帧率<select value={fps} onChange={e=>setFps(+e.target.value)}>
          {[15,24,25,30,50,60].map(n=><option key={n} value={n}>{n} 帧/秒</option>)}
        </select></label>
      </div>
      {!pending && <small>地图 {width-panelWidth(height)} × {height}　右侧信息栏 {panelWidth(height)} 像素</small>}
      <div className="videoSave">
        <div className="row between"><b>保存位置</b><small>{profile ? profile.extension.toUpperCase()+" · "+(profile.codec==="avc"?"H.264":profile.codec.toUpperCase()):error?"":"检测编码支持…"}</small></div>
        {picker && <button onClick={choose} disabled={!ready}><FolderOpen/><span>{validFile?.name??"选择保存位置和文件名"}</span></button>}
        {validFile?<button className="link" onClick={()=>setFile(undefined)}>改用浏览器下载</button>:
          <small>{picker?"未指定时使用浏览器下载。长视频建议选择保存位置，直接写入磁盘。":"当前浏览器使用下载设置保存文件。如需指定位置，请在浏览器中开启下载前询问。"}</small>}
      </div>
    </fieldset>
    {busy && <div className="videoStatus" role="status"><span>{progress}</span><progress max="1" value={fraction}/></div>}
    {(issue || full && borderError || error) && <p className="warning" role="alert">{issue || full && borderError || error}</p>}
    <div className="row end"><button onClick={cancel}>{busy?"取消导出":"取消"}</button>
      <button className="primary" onClick={startExport} disabled={busy || !ready}><Video/>{busy?"导出中…":"开始导出"}</button>
    </div>
  </Modal>;
}
