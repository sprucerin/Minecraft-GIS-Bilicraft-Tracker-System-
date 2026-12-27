import type {ComponentPropsWithoutRef,CSSProperties} from "react";

type Props=Omit<ComponentPropsWithoutRef<"input">,"type"|"min"|"max"|"value"> & {
  min:number;max:number;value:number;
};

// Keep native keyboard, touch and accessibility behaviour. Only the thumb's
// emphasis is animated, never the value or the timeline's playback position.
export function RangeInput({min,max,value,style,...props}:Props){
  const progress=max>min?Math.min(1,Math.max(0,(value-min)/(max-min))):0;
  return <input {...props} type="range" min={min} max={max} value={value}
    style={{...style,"--fill":progress*100+"%"} as CSSProperties}/>;
}
