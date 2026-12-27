import type { Railway } from "./railway.ts";
import { railLayers } from "./railLayers.ts";
import Feature from "ol/Feature.js";
import Point from "ol/geom/Point.js";
import LineString from "ol/geom/LineString.js";
import { liveVectors } from "./vectorOptions.ts";
import VectorLayer from "ol/layer/Vector.js";
import VectorSource from "ol/source/Vector.js";
import { Circle, Fill, Stroke, Style, Text } from "ol/style.js";
import type { Coordinate } from "ol/coordinate.js";
import type { MapMarkerItem, PlayerStats } from "../types.ts";
import { toMap, type Bounds } from "./coordinates.ts";

export const defaultLayers = {
  grid: true, markers: false, landmarks: true, stargates: true, rail: false, radar: false, light: 30, railWidth: 100, railAlpha: 85, overlap: false, trackWidth: 100, trackAlpha: 100, heatAlpha: 95
};
export type Layers = typeof defaultLayers;
export type Vectors = { markers?: MapMarkerItem[]; rail?: Railway };

export function markerFeatures(markers: MapMarkerItem[], layers: Pick<Layers,"landmarks"|"stargates">) {
  return markers.filter(m => m.type === "stargate" ? layers.stargates : layers.landmarks).map(m => new Feature({
    geometry: new Point(toMap(m.x, m.z)), label: m.cleanLabel,
    color: m.type === "stargate" ? "#d6a5ff" : "#ffca65"
  }));
}

export function radarFeatures(players: PlayerStats[], world: string) {
  return players.filter(p => p.isOnline && p.currentWorld === world && (p.lastX || p.lastZ))
    .map(p => new Feature({ geometry: new Point(toMap(p.lastX, p.lastZ)), player: p.name,
      label: p.name + (p.isAfk ? " · AFK" : ""), color: p.isAfk ? "#fabb66" : "#61efbb" }));
}

export function symbols(kind: "markers" | "radar") {
  const dots = new Map<string, Style>();
  const text = new Text({ font: "600 12px system-ui", textAlign: "left", offsetX: 9,
    fill: new Fill(), stroke: new Stroke({ color: "#101926", width: 3 }) });
  const label = new Style({ text, zIndex: 2 });
  const radius = kind === "radar" ? 5 : 4;
  return new VectorLayer({ ...liveVectors,
    source: new VectorSource<Feature>({ wrapX: false }), declutter: kind, renderBuffer: 150,
    style: (feature, resolution) => {
      const color = feature.get("color") as string;
      if (!dots.has(color)) dots.set(color, new Style({ zIndex: 1, image: new Circle({
        radius, fill: new Fill({ color }), stroke: new Stroke({ color:"#101926", width:1.6 }), declutterMode: "none"
      }) }));
      const dot = dots.get(color)!;
      if (!feature.get("label") || (kind !== "radar" && resolution > 1 / .065)) return dot;
      text.setText(feature.get("label"));
      text.getFill()!.setColor(color);
      return [dot, label];
    }
  });
}

// Graticule is geographic. Use a small local vector grid with Minecraft labels.
export function gridFeatures(b: Bounds, resolution: number) {
  const power = 10 ** Math.floor(Math.log10(95 * resolution));
  const step = ([1, 2, 5, 10].find(i => power * i >= 95 * resolution) ?? 10) * power;
  const features: Feature[] = [];
  const stroke = new Style({ stroke: new Stroke({ color: "#b6d6ef25", width: 1 }) });
  function line(a: Coordinate, end: Coordinate, at: Coordinate, label: string) {
    const feature = new Feature(new LineString([a, end]));
    feature.setStyle([stroke, new Style({ geometry: new Point(at), text: new Text({
      text: label, font: "11px Consolas, monospace", fill: new Fill({color:"#d8e6f4a8"}), textAlign:"left"
    }) })]);
    features.push(feature);
  }
  for (let x = Math.ceil(b.minX / step) * step; x <= b.maxX; x += step) {
    line(toMap(x,b.minZ-step), toMap(x,b.maxZ+step), toMap(x+5*resolution,b.minZ+14*resolution), "X " + x);
  }
  for (let z = Math.ceil(b.minZ / step) * step; z <= b.maxZ; z += step) {
    line(toMap(b.minX-step,z), toMap(b.maxX+step,z), toMap(b.minX+8*resolution,z-9*resolution), "Z " + z);
  }
  return features;
}

export function vectorLayers() {
  const grid = new VectorLayer({ ...liveVectors, source: new VectorSource<Feature>({ wrapX: false }) });
  const markers = symbols("markers"), radar = symbols("radar");
  return { grid, ...railLayers(), markers, radar };
}
export type VectorLayers = ReturnType<typeof vectorLayers>;

export function replace(layer: VectorLayers[keyof VectorLayers], features: Feature[]) {
  const source = layer.getSource()!;
  source.clear(true);
  if (features.length) source.addFeatures(features);
}

export function visibility(v: VectorLayers, options: Layers) {
  for (const k of ["grid","rail","markers","radar"] as const) v[k].setVisible(options[k]);
  v.stations.setVisible(options.rail);
  v.stations.setOpacity(options.railAlpha / 100);
  v.rail.setOpacity(options.railAlpha / 100);
}
