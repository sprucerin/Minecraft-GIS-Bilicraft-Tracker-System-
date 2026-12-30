import type {TeleportZone} from "../travel.ts";
import { equals, type Extent } from "ol/extent.js";
import Map from "ol/Map.js";
import Feature from "ol/Feature.js";
import type MapEvent from "ol/MapEvent.js";
import ScaleLine from "ol/control/ScaleLine.js";
import { defaults } from "ol/interaction/defaults.js";
import DragBox from "ol/interaction/DragBox.js";
import Select from "ol/interaction/Select.js";
import { never, singleClick } from "ol/events/condition.js";
import Interaction, { pan } from "ol/interaction/Interaction.js";
import { fromExtent as polygon } from "ol/geom/Polygon.js";
import Layer from "ol/layer/Layer.js";
import { liveVectors } from "./vectorOptions.ts";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import { Circle, Fill, Stroke, Style, Text } from "ol/style.js";
import { unByKey } from "ol/Observable.js";
import { camera, fromExtent, fromMap, toExtent, worldView, type Bounds, type Camera, type ViewState } from "./coordinates.ts";
import { gridFeatures, replace, vectorLayers } from "./vectors.ts";
import { fmt } from "../utils/api.ts";

class BlockScale extends ScaleLine {
  override render(event: MapEvent) {
    super.render(event);
    const inner = this.element?.firstElementChild;
    const match = inner?.textContent?.match(/^([\d.]+) (km|m|mm)$/);
    if (inner && match) {
      const blocks = Number(match[1]) * (match[2] === "km" ? 1000 : match[2] === "mm" ? .001 : 1);
      inner.textContent = fmt(blocks) + " 米";
    }
  }
}

type Handlers = {
  heat?:boolean;
  pan?:()=>void;
  moved: (c: Camera) => void; select: (b: Bounds | null) => void; player: (name: string) => void;
  hover: (x: number, z: number, label?: string) => void; leave: () => void;
};

// ImageLayer defers loading a new image during view interactions. Use
// OpenLayers' frame transform directly, including while dragging. Only a
// new heat bitmap changes the backing pixels; normal frames use CSS.
export function bitmapLayer(){
  const root=document.createElement("div");
  root.className="snapshot-heat";
  root.style.cssText="position:absolute;inset:0;pointer-events:none;overflow:hidden";
  const canvas=document.createElement("canvas");
  canvas.style.cssText="position:absolute;left:0;top:0;transform-origin:0 0";
  root.appendChild(canvas);
  let extent:Extent|undefined;
  const layer=new Layer({zIndex:1,render(frame){
    if(!extent)return root;
    const [a,b,c,d,e,f]=frame.coordinateToPixelTransform;
    const [left,bottom,right,top]=extent;
    const dx=(right-left)/canvas.width,dy=(bottom-top)/canvas.height;
    canvas.style.transform="matrix("+[a*dx,b*dx,c*dy,d*dy,a*left+c*top+e,b*left+d*top+f].join(",")+")";
    return root;
  }});
  return {
    layer,
    update(image:ImageBitmap,bounds:Bounds,clip:Extent){
      extent=toExtent(bounds);
      const [left,bottom,right,top]=extent,w=right-left,h=top-bottom;
      canvas.style.clipPath="inset("+[(top-clip[3])/h,(right-clip[2])/w,(clip[1]-bottom)/h,(clip[0]-left)/w]
        .map(n=>Math.max(0,n*100)+"%").join(" ")+")";
      if(canvas.width!==image.width)canvas.width=image.width;
      if(canvas.height!==image.height)canvas.height=image.height;
      const ctx=canvas.getContext("2d")!;
      ctx.globalCompositeOperation="copy";
      ctx.drawImage(image,0,0);
      layer.changed();
    },
    opacity(value:number){root.style.opacity=String(value)},
    dispose(){canvas.width=canvas.height=1;layer.dispose()}
  };
}

export function createEngine(target: HTMLElement, scale: HTMLElement, handlers: Handlers) {
  const vectors = vectorLayers();
  Object.values(vectors).forEach((layer, index) => layer.setZIndex(index + 2));
  const selection = new VectorLayer({ ...liveVectors,
    zIndex: 20, source: new VectorSource({wrapX:false}),
    style: new Style({ stroke: new Stroke({color:"#ffc366",lineDash:[6,4],width:1.5}),
      fill: new Fill({color:"#fdb85e24"}) })
  });
  const border = new VectorLayer({ ...liveVectors, className:"snapshot-boundary", zIndex:9,
    source:new VectorSource({wrapX:false}),
    style:new Style({stroke:new Stroke({color:"#ffffffcb",width:1.6,lineDash:[7,6]})})
  });
  const drag = new DragBox({ className:"regionBox" });
  drag.setActive(false);
  const selectable = [vectors.radar, vectors.markers];
  const pick = new Select({
    layers: selectable, hitTolerance: 6, toggleCondition: never,
    condition: event => !drag.getActive() && singleClick(event),
    style: feature => new Style({
      zIndex: 3, stroke: new Stroke({color:"#ffc366",width:4}),
      image: new Circle({ radius:7, fill:new Fill({color:feature.get("color")}),
        stroke:new Stroke({color:"#fff",width:2}), declutterMode:"none" }),
      text: new Text({ text:feature.get("label"), font:"bold 13px system-ui", offsetY:-17,
        fill:new Fill({color:"#fff"}), stroke:new Stroke({color:"#101926",width:3}), declutterMode:"none" })
    })
  });
  const map = new Map({
    maxTilesLoading: 10, view: worldView("Paralon", [800,600]), pixelRatio: Math.min(devicePixelRatio || 1, 2.5),
    layers: [...Object.values(vectors), border, selection],
    controls: [new BlockScale({ target: scale, className: "blockScale", minWidth: 48 })],
    keyboardEventTarget: document,
    interactions: defaults({ doubleClickZoom:!handlers.heat, altShiftDragRotate:false, pinchRotate:false, shiftDragZoom:false }).extend([pick,drag])
  });
  let world = "";
  const views = new globalThis.Map<string, ViewState>();
  function read() { return camera(map, world); }
  function moved() {
    if (!world || !map.getSize()?.every(Boolean)) return;
    const c = read();
    views.set(world,c.view);
    handlers.moved(c);
  }
  function activate(next: string, saved?: ViewState) {
    world = next;
    const size = [target.clientWidth || 800,target.clientHeight || 600];
    map.setView(worldView(world,size,views.get(world) ?? saved));
    map.setTarget(target);
    map.updateSize();
    moved();
  }
  function deactivate() {
    if (world && map.getSize()?.every(Boolean)) views.set(world,read().view);
    world = "";
    map.getView().cancelAnimations();
    pick.clearSelection();
    drag.setActive(false);
    map.setTarget(undefined);
    handlers.leave();
  }
  const directions: Record<string,number[]> = { w:[0,1], a:[-1,0], s:[0,-1], d:[1,0] };
  map.addInteraction(new Interaction({
    handleEvent(e) {
      if (e.type !== "keydown") return true;
      const key = e.originalEvent as KeyboardEvent;
      if (document.querySelector("dialog[open]") || (key.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true]")) return false;
      if (key.key === "Escape") {
        pick.clearSelection();
        if (drag.getActive()) handlers.select(null);
      }
      const dir = directions[key.key.toLowerCase()];
      if(!key.defaultPrevented && (dir || /^Arrow(Left|Right|Up|Down)$/.test(key.key)) &&
          !key.ctrlKey && !key.metaKey && !key.altKey)handlers.pan?.();
      if (dir && !key.ctrlKey && !key.metaKey && !key.altKey) {
        key.preventDefault();
        pan(map.getView(),dir.map(d => d * 96 * map.getView().getResolution()!),100);
      }
      return true;
    }
  }));
  // The frame extent is already in Minecraft map units. Keep the labels pinned
  // to the current viewport without updating the entire React tree each frame.
  let gridExtent: Extent | undefined, gridResolution = 0;
  const keys = [
    map.on("precompose", e => {
      const state = e.frameState;
      if (!state?.extent || !vectors.grid.getVisible()) return;
      const {extent,viewState:{resolution}} = state;
      if (gridExtent && equals(gridExtent,extent) && gridResolution === resolution) return;
      gridExtent = extent.slice();
      gridResolution = resolution;
      replace(vectors.grid, gridFeatures(fromExtent(extent),resolution));
    }),
    map.on("movestart", handlers.leave),
    map.on("pointerdrag",()=>handlers.pan?.()),
    map.on("moveend", moved),
    map.on("change:size", moved),
    drag.on("boxend", () => {
      const b = fromExtent(drag.getGeometry().getExtent().map(Math.round));
      handlers.select(b.minX < b.maxX && b.minZ < b.maxZ ? b : null);
    }),
    ...selectable.flatMap(layer => {
      function clearPick() {
        const selected = pick.getFeatures().item(0);
        if (selected && pick.getLayer(selected) === layer) pick.clearSelection();
      }
      return [layer.getSource()!.on("clear", clearPick), layer.on("change:visible", clearPick)];
    }),
    pick.on("select", e => {
      const name = e.selected[0]?.get("player");
      if (name) handlers.player(name);
    }),
    map.on("pointermove", e => {
      if (e.dragging) return;
      const {x,z} = fromMap(e.coordinate);
      const label = map.forEachFeatureAtPixel(e.pixel, f => f.get("label") as string || undefined, {
        layerFilter: l => l === vectors.markers || l === vectors.rail || l === vectors.stations || l === vectors.radar, hitTolerance: 3
      });
      target.style.cursor = label && pick.getActive() && !drag.getActive() ? "pointer" : "";
      handlers.hover(Math.round(x),Math.round(z),label);
    })
  ];
  target.addEventListener("pointerleave",handlers.leave);
  return {
    map, vectors, drag, pick, read, activate, deactivate,
    home() { map.setView(worldView(world,map.getSize()!)); },
    boundary(extent?:Extent) {
      const source=border.getSource()!;
      source.clear(true);
      if(extent) source.addFeature(new Feature(polygon(extent)));
    },
    box(b?: Bounds | null,zones?:TeleportZone[]) {
      const s = selection.getSource()!;
      s.clear(true);
      if(zones)for(const zone of zones){
        const f=new Feature(polygon(toExtent(zone)));
        f.setStyle(new Style({
          stroke:new Stroke({color:"#48e28c",width:2}),fill:new Fill({color:"#48e28c28"}),
          text:new Text({text:zone.name,font:"bold 13px system-ui",overflow:true,
            fill:new Fill({color:"#9affcb"}),stroke:new Stroke({color:"#0c1e19",width:3})})
        }));
        s.addFeature(f);
      }
      if (b) s.addFeature(new Feature(polygon(toExtent(b))));
    },
    dispose() {
      unByKey(keys);
      target.removeEventListener("pointerleave",handlers.leave);
      map.dispose();
      for (const layer of [...Object.values(vectors),border,selection]) {
        layer.getSource()?.dispose();
        layer.dispose();
      }
    }
  };
}
export type Engine = ReturnType<typeof createEngine>;
