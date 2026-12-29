export const timings:{heatQuery?:number;heatRender?:number;layers?:number;fps?:number}={};

// Ephemeral tab identifier, never written to browser storage. Piggyback on status polls.
let tab:string|undefined,load:number|undefined;
export function mapLoaded(ms:number){load=Math.round(ms)}
export function visitorMetrics(){
  tab??=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
  const headers:Record<string,string>={"X-MGIS-Tab":tab};
  if(load){headers["X-MGIS-Map-Ms"]=String(load);load=undefined}
  return headers;
}
