import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {resolve} from "node:path";
import {createInterface} from "node:readline";
import {featureKeys,weights,type Profile,type TrainingRun} from "../../src/learning.ts";
import {validateRun} from "./storage.ts";
import {treeScore,tuned} from "./predict.ts";
import type {TrainingRow} from "./samples.ts";

const python=resolve(".venv",process.platform==="win32"?"Scripts/python.exe":"bin/python");
const script=resolve("training/train.py");
export const available=()=>existsSync(python) && existsSync(script);

export async function train(rows:TrainingRow[],profile:Profile,missing:number,signal:AbortSignal,
  progress:(percent:number,message:string)=>void){
  if(!available())throw Error("服务器缺少训练环境，请先运行 npm run setup:training");
  signal.throwIfAborted();
  const child=spawn(python,["-I","-B","-u",script],{windowsHide:true,signal,
    env:{...process.env,OPENBLAS_NUM_THREADS:"1",OMP_NUM_THREADS:"2"}});
  let error="",result:TrainingRun|undefined;
  child.stderr.setEncoding("utf8").on("data",s=>{error=(error+s).slice(-600)});
  child.stdin.on("error",()=>{});
  const done=new Promise<number|null>(resolve=>{
    child.once("error",e=>{error=e.message;resolve(null)});
    child.once("close",resolve);
  });
  const reader=createInterface({input:child.stdout});
  // No names, absolute coordinates, account IDs, file paths or URLs.
  child.stdin.end(JSON.stringify({profile,keys:featureKeys,weights:Object.keys(weights),rows:rows.map(r=>({
    group:r.group,test:r.test,challenge:!!r.challenge,y:r.y,score:r.score,x:featureKeys.map(k=>r.features[k])
  }))}));
  try{
    for await(const line of reader){
      const event=JSON.parse(line);
      if(event.error)throw Error(String(event.error));
      if(event.progress)progress(event.progress,event.message);
      if(!event.result)continue;
      const run={...event.result,id:randomUUID(),date:Date.now(),profile,count:rows.length,missing} as TrainingRun;
      if(!run.evaluation)throw Error("训练器未返回分组评估，请检查服务器的训练环境");
      for(const report of [...Object.values(run.results),run.evaluation.speed]){
        for(const metrics of [report.validation,report.test,report.challenge,report.hard]){
          if(!metrics)throw Error("训练评估结果不完整");
          metrics.errors=metrics.errors.map(value=>{
            const {index,score,label}=value as unknown as {index:number;score:number;label:number};
            return {key:rows[index].key,score,label};
          });
        }
      }
      result=validateRun(run);
      for(const [i,row] of rows.entries()){
        if(tuned(row.features,run.tuning).score!==event.verify[0][i] || treeScore(run.trees,row.features)!==event.verify[1][i])
          throw Error("服务器推理与训练打分不一致，已放弃本次结果");
      }
    }
    const code=await done;
    signal.throwIfAborted();
    if(code!==0 || !result)throw Error("训练未完成 "+error);
    return result;
  }finally{if(child.exitCode===null)child.kill()}
}
