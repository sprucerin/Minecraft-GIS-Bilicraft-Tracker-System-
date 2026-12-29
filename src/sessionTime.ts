import type {OnlineSession} from "./types.ts";

export function sessionEnd(s:OnlineSession) {
  return s.endTime ?? s.startTime + Math.round(s.durationSeconds*1000)
    + (s.gaps?.reduce((total,[a,b])=>total+b-a,0)??0);
}

export function* observedParts(s:OnlineSession):Generator<[number,number]> {
  let start=s.startTime;
  for(const [a,b] of s.gaps??[]){
    yield [start,a];
    start=b;
  }
  yield [start,sessionEnd(s)];
}
