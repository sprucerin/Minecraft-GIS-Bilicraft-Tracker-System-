import Projection from "ol/proj/Projection.js";
import { addProjection } from "ol/proj.js";
import View from "ol/View.js";
import { getArea, getCenter, getHeight, getIntersection, getWidth } from "ol/extent.js";
import type { Extent } from "ol/extent.js";
import type { Coordinate } from "ol/coordinate.js";
import type Map from "ol/Map.js";

// One local unit = one block. The metric unit only calibrates the scale control.
export const minecraft = new Projection({
  code: "MINECRAFT:XZ", units: "m", global: false, getPointResolution: r => r
});
addProjection(minecraft);

export type XY = { x: number; z: number };
export type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };
export type ViewState = XY & { zoom: number };
export type Camera = {
  world: string; width: number; height: number; resolution: number;
  bounds: Bounds; view: ViewState;
};

export const toMap = (x: number, z: number): Coordinate => [x, -z];
export const fromMap = ([x, y]: Coordinate): XY => ({ x, z: -y });
export const toExtent = (b: Bounds): Extent => [b.minX, -b.maxZ, b.maxX, -b.minZ];
export const fromExtent = ([left, bottom, right, top]: Extent): Bounds =>
  ({ minX: left, maxX: right, minZ: -top, maxZ: -bottom });

export function worldBounds(world: string): Bounds {
  return world === "HyperionVoid"
    ? { minX: 0, maxX: 7800, minZ: 0, maxZ: 7800 }
    : { minX: 1000, maxX: 21000, minZ: -16800, maxZ: 5600 };
}

// Clip the displayed layers without changing the source bitmap's georeferencing.
export function snapshotExtent(world:string, bounds:Bounds) {
  const overlap=getIntersection(toExtent(bounds),toExtent(worldBounds(world)));
  return getArea(overlap)>0 ? overlap : undefined;
}

export function homeResolution(world: string, size: number[]) {
  const extent = toExtent(worldBounds(world));
  return Math.max(getWidth(extent) / size[0], getHeight(extent) / size[1]) / .88;
}

export function worldView(world: string, size: number[], saved?: ViewState) {
  const resolution = homeResolution(world, size);
  return new View({
    projection: minecraft, enableRotation: false,
    center: saved ? toMap(saved.x, saved.z) : getCenter(toExtent(worldBounds(world))),
    resolution: resolution / (saved?.zoom ?? 1),
    minResolution: Math.min(.25, resolution / 96), maxResolution: resolution / .2,
    smoothResolutionConstraint: false
  });
}

export function camera(map: Map, world: string): Camera {
  const size = map.getSize()!, view = map.getView();
  const resolution = view.getResolution()!;
  return {
    world, width: size[0], height: size[1], resolution,
    bounds: fromExtent(view.calculateExtent(size)),
    view: { ...fromMap(view.getCenter()!), zoom: homeResolution(world, size) / resolution }
  };
}

// A tile of the export canvas can have fractional block bounds on both axes.
export function slice(b: Bounds, width: number, height: number, x: number, y: number, w: number, h: number): Bounds {
  const dx = (b.maxX - b.minX) / width, dz = (b.maxZ - b.minZ) / height;
  return { minX: b.minX + x * dx, maxX: b.minX + (x + w) * dx,
    minZ: b.minZ + y * dz, maxZ: b.minZ + (y + h) * dz };
}
