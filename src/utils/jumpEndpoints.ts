import type {JumpEndpoints} from "../travel.ts";

export const endpointModes={both:"起终点",from:"仅起点",to:"仅终点"};
export type EndpointMode=keyof typeof endpointModes;

// The heat worker accepts X,Z pairs. Keep duplicates so repeated visits add up.
export function endpointPositions(groups:JumpEndpoints[],mode:EndpointMode){
  const count=groups.reduce((n,g)=>n+g.points.length/4,0);
  const xy=new Float32Array(count*(mode==="both"?4:2));
  let j=0;
  for(const {points} of groups){
    for(let i=0;i<points.length;i+=4){
      if(mode!=="to"){xy[j++]=points[i];xy[j++]=points[i+1]}
      if(mode!=="from"){xy[j++]=points[i+2];xy[j++]=points[i+3]}
    }
  }
  return xy;
}
