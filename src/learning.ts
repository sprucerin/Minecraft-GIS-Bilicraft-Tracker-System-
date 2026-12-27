import type {PlayerTrajectoryPoint as Point} from "./types.ts";
import type {ScoreDetail} from "./travel.ts";

export const featureLabels={
  v:"移动速度",d:"三维位移",ms:"移动间隔",horizontal:"水平位移",vertical:"高度变化",
  median:"邻段速度中位数",ratio:"相对速度",angle:"平均转角",coherence:"连续性",neighbors:"邻段数",
  before:"前段速度",after:"后段速度",turnIn:"起点转角",turnOut:"终点转角",waitIn:"起点停留",waitOut:"终点停留",
  gateA:"起点距星门",gateB:"终点距星门",same:"同一星门",zoneA:"起点在传送区",zoneB:"终点在传送区",
  backD:"返回距离",backT:"返回间隔",backRank:"候选顺序",backScore:"历史分数",backFit:"返回匹配强度",
  linked:"铁路连通",alignment:"铁路位置与走向",route:"轨道距离",trainSpeed:"沿轨所需速度",
  speed:"速度得分",displacement:"位移得分",spike:"突增得分",turn:"转向得分",gate:"星门强度",
  zone:"区域强度",back:"返回强度",rail:"铁路抵扣",continuous:"连续抵扣"
};
export type FeatureKey=keyof typeof featureLabels;
export type Features=Record<FeatureKey,number>;
export const featureKeys=Object.keys(featureLabels) as FeatureKey[];
export const weights={speed:"速度",displacement:"位移",spike:"突增",turn:"转向",gate:"星门",zone:"传送区",back:"返回",rail:"铁路",continuous:"连续性"};
export type Weight=keyof typeof weights;
export const modes={manual:"手动规则",tuned:"规则自动优化",tree:"LightGBM"};
export type Mode=keyof typeof modes;
export type Profile={speed:number;radius:number;displacement:number|null;back:number;zones:boolean;threshold:number};
export type Tuning=Record<Weight,number> & {velocity:number;distance:number|null;radius:number;halfLife:number};
// Pure numeric model interchange. Branches contain feature index, split, left cover fraction and children.
export type Tree=number | [number,number,number,Tree,Tree];
export type Report={count:number;tp:number;tn:number;fp:number;fn:number;accuracy:number;precision:number;recall:number;f1:number;
  ap:number|null;distanceError:number;objective:number;errors:{key:string;score:number;label:number}[]};
export type Result={threshold:number;validation:Report;test:Report;challenge?:Report;hard?:Report;foldScores?:number[]};
export type ComparisonMode=Mode|"speed";
export type Distribution={
  total:number;meters:number;disagreements:number;examples:Sample[];
  models:Record<ComparisonMode,{jumps:number;excluded:number}>;
};
export type TrainingRun={
  id:string;date:number;profile:Profile;count:number;train:number;groups:number;missing:number;
  evaluation?:{folds:number;speed:Result};
  winner:Mode;results:Record<Mode,Result>;tuning:Tuning;importance:number[];trees:Tree[];
};
export type Summary=Omit<TrainingRun,"trees">;
export type Active={id:string;mode:Exclude<Mode,"manual">;threshold:number;profile:Profile};
export type Prediction={mode:Active["mode"];base:number;references?:Pick<Tuning,"velocity"|"distance"|"radius"|"halfLife">;contributions?:[FeatureKey,number][];bias?:number};
export type Tag="move"|"jump"|"unsure";
export const tags={move:"正常移动",jump:"传送",unsure:"无法确定"};
export type Target={name:string;id:number;time:number};
export type Sample=Target & {blind?:"natural"|"challenge";key:string;world:string;session:number;meters:number;ms:number;score:number;reason:string;tag?:Tag};
export type Example={sample:Sample;rows:Point[];speeds:(number|null)[];index:number;detail:ScoreDetail;features:Features};
export type LabStatus={counts:Record<Tag,number>;development:{move:number;jump:number};holdout:number;blindCounts:Record<"natural"|"challenge",{move:number;jump:number}>;active?:Active;available:boolean;
  runs:Summary[];job?:{progress:number;message:string;running:boolean;error?:string}};
