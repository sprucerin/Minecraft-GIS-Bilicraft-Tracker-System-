import {useSyncExternalStore} from "react";

function subscribe(update:()=>void){
  document.addEventListener("visibilitychange",update);
  return ()=>document.removeEventListener("visibilitychange",update);
}
const visible=()=>!document.hidden;

// Suspend polling effects without unmounting their views or changing playback.
export function usePageVisible(){
  return useSyncExternalStore(subscribe,visible);
}
