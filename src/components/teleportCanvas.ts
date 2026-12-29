import type {ForceY} from "d3-force";
import type {Edge,Layout,Vertex} from "../utils/teleportGraph";
import {jumpColors} from "../travel";

export type Focus=Vertex|Edge|undefined;
export const colors={gate:jumpColors.gate,zone:jumpColors.zone};
export const placeLabel=({place:p}:Vertex)=>p.name || "X "+Math.round(p.x)+" · Z "+Math.round(p.z);
type View={width:number;height:number;scale:number;left:number;top:number};
const radius=(v:Vertex,scale:number)=>v.r*Math.max(.27,Math.min(1.3,Math.sqrt(scale)));
const project=(v:Vertex,view:View)=>({x:v.x*view.scale+view.left,y:v.y*view.scale+view.top});
const loopSize=(r:number)=>r+8;

function fit({nodes}:Layout,width:number,height:number):View{
  let x=Infinity,y=Infinity,x2=-Infinity,y2=-Infinity;
  for(const v of nodes){
    x=Math.min(x,v.x);x2=Math.max(x2,v.x);
    y=Math.min(y,v.y);y2=Math.max(y2,v.y);
  }
  const scale=Math.min(2.4,Math.max(1,width-(width<500?62:108))/(x2-x||1),Math.max(1,height-102)/(y2-y||1));
  return {width,height,scale,left:(width-(x+x2)*scale)/2,top:(height-(y+y2)*scale)/2};
}

function hit(layout:Layout,view:View,x:number,y:number):Focus{
  let best=Infinity,focus:Focus;
  for(const v of layout.nodes){
    const p=project(v,view),d=Math.hypot(p.x-x,p.y-y);
    if(d<best && d<=Math.max(10,radius(v,view.scale)+5)){focus=v;best=d}
  }
  if(focus)return focus;
  for(const e of layout.links){
    const a=project(e.source,view),b=project(e.target,view),dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy||1)));
    const loop=loopSize(radius(e.source,view.scale));
    const d=e.source===e.target?Math.abs(Math.hypot(x-a.x,y-a.y+loop)-loop):Math.hypot(x-a.x-t*dx,y-a.y-t*dy);
    if(d<=5+2*e.weight && d<=best){focus=e;best=d}
  }
  return focus;
}

function draw(g:CanvasRenderingContext2D,layout:Layout,view:View,focus:Focus){
  const {nodes,links}=layout,{width,height,scale}=view;
  g.clearRect(0,0,width,height);
  const related=(v:Vertex)=>!focus || ("place" in focus?focus===v || focus.neighbors.has(v):focus.source===v || focus.target===v);
  const dot=(x:number,y:number,r:number,color:string)=>{
    g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fillStyle=color;g.fill();
  };
  g.lineCap="round";
  for(const e of links){
    const {source,target,weight}=e;
    const a=project(source,view),b=project(target,view);
    const active=focus===e || focus===source || focus===target;
    const line=(.85+4.4*weight)*Math.max(.35,Math.min(1,Math.sqrt(scale)));
    g.beginPath();
    if(source===target){
      const size=loopSize(radius(source,scale));
      g.arc(a.x,a.y-size,size,0,Math.PI*2);
    }else{g.moveTo(a.x,a.y);g.lineTo(b.x,b.y)}
    g.strokeStyle=active?"#ffca73":weight>.8?"#8ce7ff":"#68b5ff";
    if(active || !focus && weight>.35){
      g.globalAlpha=active?.18:.08*weight;
      g.lineWidth=line+6;g.stroke();
    }
    g.globalAlpha=active?1:focus?.07:.26+.65*weight;
    g.lineWidth=active?line+1.4:line;g.stroke();
  }
  for(let i=nodes.length-1;i>=0;i--){
    const v=nodes[i],{x,y}=project(v,view),r=radius(v,scale);
    if(x<-40 || y<-40 || x>width+40 || y>height+40)continue;
    const color=colors[v.place.kind],lit=related(v);
    g.globalAlpha=lit?1:.2;
    if(r>3 || focus && lit){
      dot(x,y,r*1.95,color+"12");dot(x,y,r*1.39,color+"24");
    }
    dot(x,y,r+1.4,"#1a1d24");
    dot(x,y,r,color);
    if(r>4){
      dot(x,y,r*.76,"#1d3344");dot(x,y,r*.55,color);dot(x-r*.11,y-r*.14,r*.21,"#ffffffd9");
    }
    if(focus===v){
      g.strokeStyle="#ffca73";g.lineWidth=1.5;
      g.beginPath();g.arc(x,y,r+5,0,Math.PI*2);g.stroke();
    }
  }
  g.globalAlpha=1;
  g.font="600 12px 'Segoe UI','Microsoft YaHei UI',sans-serif";
  g.textAlign="center";g.lineJoin="round";
  const labels:{x:number;y:number;half:number}[]=[];
  // Prefer hubs, and never let a low priority name overlap a previous one.
  const limit=width<500?7:22;
  const order=focus && "place" in focus?[focus,...nodes.filter(v=>v!==focus)]:nodes;
  for(const v of order){
    if(labels.length>=limit)break;
    if(!related(v) || (!focus && !v.place.name && nodes.length>8 && labels.length>=3))continue;
    const p=project(v,view);
    if(p.x<0 || p.y<0 || p.x>width || p.y>height)continue;
    const text=placeLabel(v),label=text.length>20?text.slice(0,18)+"…":text;
    const half=g.measureText(label).width/2+5;
    const x=Math.round(Math.max(half,Math.min(width-half,p.x))),y=Math.round(p.y+radius(v,scale)+18);
    if(y>height-4 || labels.some(t=>Math.abs(t.y-y)<17 && Math.abs(t.x-x)<half+t.half))continue;
    labels.push({x,y,half});
    g.lineWidth=4;g.strokeStyle="#1a1d24";g.strokeText(label,x,y);
    g.fillStyle=v===focus?"#ffcb71":v.place.name?"#eef5ff":"#b3cde3";
    g.fillText(label,x,y);
  }
}

// A sleeping simulation does no rendering work. Dragging reheats the same
// layout and releases the node with its neighbours still in motion.
export function attachGraph(canvas:HTMLCanvasElement,layout:Layout,inspect:(focus:Focus)=>void,initial?:View){
  const g=canvas.getContext("2d")!,sim=layout.simulation;
  const motion=matchMedia("(prefers-reduced-motion: reduce)");
  let view:View,focus:Focus,auto=!initial;
  let drag:{id:number;node?:Vertex;x:number;y:number}|undefined;
  const paint=()=>draw(g,layout,view,focus);
  const render=()=>{
    if(auto)view=fit(layout,view.width,view.height);
    paint();
  };
  const zoom=(factor:number,x=view.width/2,y=view.height/2)=>{
    const scale=Math.max(.015,Math.min(10,view.scale*factor));
    auto=false;
    view.left=x-(x-view.left)*scale/view.scale;
    view.top=y-(y-view.top)*scale/view.scale;
    view.scale=scale;
    paint();
  };
  function size(){
    const width=canvas.clientWidth,height=canvas.clientHeight,ratio=Math.min(2,window.devicePixelRatio||1);
    if(!width || !height)return;
    const changed=!view || view.width!==width || view.height!==height;
    if(changed){
      // Use extra horizontal space without stretching the image or its nodes.
      const wide=Math.max(0,Math.min(1,(width/height-1)/1.65));
      const count=layout.nodes.length;
      sim.force<ForceY<Vertex>>("y")!.strength(.04+wide*(count>120?.22:count<12?.06:.12));
      if(!view && !initial && layout.fresh){
        for(const v of layout.nodes){v.x*=1+wide*1.6;v.y*=1-wide*.35}
      }
      if(motion.matches)sim.alpha(.85).tick(90);
      else if(!view && !initial && layout.fresh)sim.tick(count>700?5:22);
      else sim.alpha(.35).restart();
    }
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    g.setTransform(ratio,0,0,ratio,0,0);
    if(initial && initial.width===width && initial.height===height)view=initial;
    else if(changed){
      auto=true;
      view=fit(layout,width,height);
    }
    initial=undefined;
    paint();
  }
  function select(target:Focus){
    if(focus===target)return;
    focus=target;
    inspect(target);
    canvas.style.cursor=target?"place" in target?"grab":"pointer":"move";
    paint();
  }
  function at(e:PointerEvent){return hit(layout,view,e.offsetX,e.offsetY)}
  function down(e:PointerEvent){
    if(e.button!==0 || drag)return;
    const target=at(e);
    select(target);
    const node=target && "place" in target?target:undefined;
    drag={id:e.pointerId,node,x:e.offsetX,y:e.offsetY};
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor="grabbing";
    auto=false;
    if(node){
      node.fx=node.x;node.fy=node.y;
      sim.alphaTarget(.48).alpha(.48).restart();
    }
  }
  function move(e:PointerEvent){
    if(!drag){select(at(e));return}
    if(e.pointerId!==drag.id)return;
    const dx=e.offsetX-drag.x,dy=e.offsetY-drag.y,node=drag.node;
    drag.x=e.offsetX;drag.y=e.offsetY;
    if(node){
      node.fx=node.x+=dx/view.scale;
      node.fy=node.y+=dy/view.scale;
    }else{view.left+=dx;view.top+=dy}
    paint();
  }
  function release(e:PointerEvent){
    if(!drag || drag.id!==e.pointerId)return;
    const {node}=drag;
    drag=undefined;
    if(node){
      node.fx=node.fy=null;
      sim.alphaTarget(0);
      if(motion.matches){sim.stop().tick(65);render()}
    }
    canvas.style.cursor=node?"grab":"move";
    if(e.pointerType==="mouse")select(at(e));
  }
  function leave(){if(!drag)select(undefined)}
  function wheel(e:WheelEvent){
    if(drag)return;
    e.preventDefault();
    zoom(Math.exp(-Math.max(-120,Math.min(120,e.deltaY))*.002),e.offsetX,e.offsetY);
  }
  const abort=new AbortController(),options={signal:abort.signal};
  canvas.addEventListener("pointerdown",down,options);
  canvas.addEventListener("pointermove",move,options);
  canvas.addEventListener("pointerleave",leave,options);
  canvas.addEventListener("lostpointercapture",release,options);
  canvas.addEventListener("wheel",wheel,{...options,passive:false});
  sim.on("tick",render);
  size();
  const observer=new ResizeObserver(size);
  observer.observe(canvas);
  if(!motion.matches)sim.alpha(Math.min(.36,sim.alpha())).restart();
  return {zoom,reset:()=>{auto=true;render()},view:()=>auto?undefined:view,
    dispose:()=>{sim.stop();abort.abort();observer.disconnect()}};
}
