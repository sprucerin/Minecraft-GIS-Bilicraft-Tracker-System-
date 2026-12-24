import {useEffect,useRef,useState} from "react";
import {FolderOpen,Video} from "lucide-react";
import {Modal} from "./common";
import {errorText,instant} from "../utils/api";
import {showTiming,videoClock} from "../utils/replayTiming";
import type {ReplayJob} from "../map/replayScene";
import type {Profile} from "../map/encodeVideo";

type Picker = (options:{
  suggestedName:string; types:{description:string;accept:Record<string,string[]>}[];
  excludeAcceptAllOption:boolean;
})=>Promise<FileSystemFileHandle>;

const picker=(window as Window & {showSaveFilePicker?:Picker}).showSaveFilePicker;
const resolutions=[720,1080,1440,2160];

export function VideoExportModal({job,close}:{job:ReplayJob;close:()=>void}){
  const [height,setHeight]=useState(1080);
  const [fps,setFps]=useState(30);
  const [profile,setProfile]=useState<Profile>();
  const [file,setFile]=useState<FileSystemFileHandle>();
  const [error,fail]=useState("");
  const [progress,report]=useState("");
  const [fraction,update]=useState(0);
  const task=useRef<AbortController|null>(null);
  const width=height*16/9;
  const extension=profile?.extension;
  const name="Minecraft-GIS-"+job.axis.time(0)+"."+extension;
  const validFile=file && extension && file.name.toLowerCase().endsWith("."+extension)?file:undefined;
  useEffect(()=>{
    let current=true;
    setProfile(undefined);fail("");
    import("../map/encodeVideo").then(async m=>{
      videoClock(job.seconds,fps);
      const result=await m.videoProfile({width,height,fps});
      if(current)setProfile(result);
    }).catch(e=>{if(current)fail(errorText(e))});
    return ()=>{current=false};
  },[width,height,fps,job]);
  useEffect(()=>()=>task.current?.abort(),[]);

  async function choose(){
    if(!picker || !profile)return;
    try{
      const handle=await picker.call(window,{suggestedName:name,excludeAcceptAllOption:true,
        types:[{description:"轨迹回放视频",accept:{[profile.mime]:["."+profile.extension]}}]});
      if(!handle.name.toLowerCase().endsWith("."+profile.extension))throw Error("请选择 ."+profile.extension+" 文件");
      setFile(handle);fail("");
    }catch(e){if(!(e instanceof DOMException && e.name==="AbortError"))fail(errorText(e))}
  }
  async function start(){
    if(!profile || task.current)return;
    const token=new AbortController();
    task.current=token;
    report("准备地图和轨迹…");fail("");update(0);
    try{
      const {encodeVideo}=await import("../map/encodeVideo");
      await encodeVideo(job,profile,validFile,name,token.signal,(done,total)=>{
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
  return <Modal title="导出回放视频" close={cancel}>
    <div className="videoRange">
      <div className="row between"><b>完整时间轴</b><strong>{showTiming(job.seconds)} 秒 · {showTiming(job.rate)}×</strong></div>
      <small>{instant(job.axis.time(0))}<br/>{instant(job.axis.time(job.axis.length))}</small>
    </div>
    <fieldset disabled={busy}>
      <div className="fields">
        <label>分辨率<select value={height} onChange={e=>setHeight(+e.target.value)}>
          {resolutions.map(h=><option key={h} value={h}>{h*16/9} × {h}{h===2160?" · 4K":""}</option>)}
        </select></label>
        <label>帧率<select value={fps} onChange={e=>setFps(+e.target.value)}>
          {[15,24,25,30,50,60].map(n=><option key={n} value={n}>{n} 帧/秒</option>)}
        </select></label>
      </div>
      <div className="videoSave">
        <div className="row between"><b>保存位置</b><small>{profile ? profile.extension.toUpperCase()+" · "+(profile.codec==="avc"?"H.264":profile.codec.toUpperCase()):error?"":"检测编码支持…"}</small></div>
        {picker && <button onClick={choose} disabled={!profile}><FolderOpen/><span>{validFile?.name??"选择保存位置和文件名"}</span></button>}
        {validFile?<button className="link" onClick={()=>setFile(undefined)}>改用浏览器下载</button>:
          <small>{picker?"未指定时使用浏览器下载。长视频建议选择保存位置，直接写入磁盘。":"当前浏览器使用下载设置保存文件。如需指定位置，请在浏览器中开启下载前询问。"}</small>}
      </div>
    </fieldset>
    {busy && <div className="videoStatus" role="status"><span>{progress}</span><progress max="1" value={fraction}/></div>}
    {error && <p className="warning" role="alert">{error}</p>}
    <div className="row end"><button onClick={cancel}>{busy?"取消导出":"取消"}</button>
      <button className="primary" onClick={start} disabled={busy || !profile}><Video/>{busy?"导出中…":"开始导出"}</button>
    </div>
  </Modal>;
}
