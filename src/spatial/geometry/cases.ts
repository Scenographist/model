/**
 * Hand-derived cases. Every expected value has its derivation beside it and
 * none was produced by running code. Tolerances are part of the case and were
 * fixed before any candidate ran.
 */
import type { Source, Tolerance, Unit, Value } from './contract.ts';
import type { P3 } from './exact.ts';
import { boxMesh, plateWithOpening, type Mesh } from './mesh.ts';
import type { Polygon } from './polygon.ts';
import { defineCase, type GeometryCase, type OperationName, type Operations } from './suite.ts';

/** One nanometre plus one part in 10¹²: rounding at building scale stays well inside it. */
export const LENGTH: Tolerance = { abs: 1e-9, rel: 1e-12 };
/** For quantities that must be exact: booleans, counts, classifications. */
const NONE: Tolerance = { abs: 0, rel: 0 };

const hand = (method: string): Source => ({ implementation: 'hand', version: '1', method });
const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const unit = rect(0, 0, 1, 1);
/** 3 × 3 with the 2 × 2 top right corner removed: area 5. */
const ell: Polygon = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
const cube = (x: number, s = 1): Mesh => boxMesh([x, 0, 0], [x + s, s, s]);
const without = (m: Mesh, f: number): Mesh => ({ ...m, triangles: m.triangles.filter((_, i) => i !== f) });
const flipped = (m: Mesh, f: number): Mesh => ({ ...m, triangles: m.triangles.map((t, i) => (i === f ? [t[0], t[2], t[1]] as const : t)) });
/** Two unit cubes, the second moved by `by`, with positions merged. */
function weldedPair(by: P3): Mesh {
  const a = cube(0), b = boxMesh(by, [by[0] + 1, by[1] + 1, by[2] + 1]), vertices = [...a.vertices];
  const index = b.vertices.map((v) => {
    const i = vertices.findIndex((w) => w.every((x, k) => x === v[k as 0]));
    return i >= 0 ? i : vertices.push(v) - 1;
  });
  return { vertices, triangles: [...a.triangles, ...b.triangles.map((t) => t.map((i) => index[i]!) as unknown as [number, number, number])] };
}
const unwelded = (m: Mesh): Mesh => ({ vertices: m.triangles.flatMap((t) => t.map((i) => m.vertices[i]!)), triangles: m.triangles.map((_, f) => [3 * f, 3 * f + 1, 3 * f + 2] as const) });

type Kind = GeometryCase['kind'];
function c<N extends OperationName>(
  id: string, operation: N, kind: Kind, input: Parameters<Operations[N]>, expected: Value, unitName: Unit, inputScale: number, why: string,
  component?: (a: ReturnType<Operations[N]>) => Value,
): GeometryCase {
  return defineCase<N>({
    id, operation, kind, input, expected, unit: unitName, inputScale, quantity: operation, reference: hand(why),
    tolerance: typeof expected === 'number' && unitName !== 'count' ? LENGTH : NONE, ...(component ? { component } : {}),
  });
}
const S = Math.SQRT1_2;

export const CASES: readonly GeometryCase[] = [
  // Orientation and area
  c('area/unit-square', 'polygon.area', 'normal', [unit], 1, 'm2', 1, '1 × 1'),
  c('area/clockwise', 'polygon.area', 'normal', [[...unit].reverse()], 1, 'm2', 1, 'winding does not change area'),
  c('area/concave', 'polygon.area', 'normal', [ell], 5, 'm2', 3, '3·3 − 2·2'),
  c('area/sliver', 'polygon.area', 'boundary', [[[0, 0], [1000, 0], [500, 1e-6]]], 5e-4, 'm2', 1000, '1000·10⁻⁶/2'),
  c('area/far-from-origin', 'polygon.area', 'boundary', [rect(9000, 9000, 9001, 9001)], 1, 'm2', 9001, 'translation leaves area unchanged'),
  // Validity
  c('valid/square', 'polygon.valid', 'normal', [unit], true, '1', 1, 'simple'),
  c('valid/collinear-vertex', 'polygon.valid', 'boundary', [[[0, 0], [0.5, 0], [1, 0], [1, 1], [0, 1]]], true, '1', 1, 'a vertex on a straight edge is allowed'),
  c('valid/bow-tie', 'polygon.valid', 'counterexample', [[[0, 0], [1, 1], [1, 0], [0, 1]]], false, '1', 1, 'two edges cross at (0.5, 0.5)'),
  c('valid/spike', 'polygon.valid', 'counterexample', [[[0, 0], [2, 0], [1, 0], [1, 1]]], false, '1', 2, 'edge 2 folds back along edge 1'),
  c('valid/pinched', 'polygon.valid', 'counterexample', [[[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 1]]], false, '1', 2, 'the ring meets itself at (1, 1)'),
  c('valid/repeated-vertex', 'polygon.valid', 'counterexample', [[[0, 0], [1, 0], [1, 0], [1, 1]]], false, '1', 1, 'an edge has no length'),
  // Containment
  c('contains/centre', 'polygon.contains', 'normal', [[0.5, 0.5], unit], true, '1', 1, 'interior'),
  c('contains/vertex', 'polygon.contains', 'boundary', [[1, 1], unit], true, '1', 1, 'the boundary is included'),
  c('contains/edge', 'polygon.contains', 'boundary', [[1, 0.25], unit], true, '1', 1, 'the boundary is included'),
  c('contains/notch', 'polygon.contains', 'counterexample', [[2, 2], ell], false, '1', 3, 'inside the bounding box, outside the L'),
  c('contains/ray-through-vertex', 'polygon.contains', 'boundary', [[-1, 1], ell], false, '1', 3, 'the +x ray runs along an edge at y = 1'),
  c('contains/micron-outside', 'polygon.contains', 'boundary', [[1.000001, 0.5], unit], false, '1', 1, '1 µm beyond the edge'),
  // Intersection
  c('intersects/edge-contact', 'polygon.intersects', 'boundary', [unit, rect(1, 0, 2, 1)], true, '1', 2, 'touching counts'),
  c('intersects/corner-contact', 'polygon.intersects', 'boundary', [unit, rect(1, 1, 2, 2)], true, '1', 2, 'touching counts'),
  c('intersects/nested', 'polygon.intersects', 'normal', [rect(0.25, 0.25, 0.75, 0.75), unit], true, '1', 1, 'no edges cross, one contains the other'),
  c('intersects/micron-gap', 'polygon.intersects', 'boundary', [unit, rect(1.000001, 0, 2, 1)], false, '1', 2, '1 µm apart'),
  c('intersects/in-the-notch', 'polygon.intersects', 'counterexample', [ell, rect(1.5, 1.5, 2.5, 2.5)], false, '1', 3, 'the bounding boxes overlap, the shapes do not'),
  c('intersection-area/half', 'polygon.intersectionArea', 'normal', [unit, rect(0.5, 0, 1.5, 1)], 0.5, 'm2', 1.5, '0.5 × 1'),
  c('intersection-area/mixed-winding', 'polygon.intersectionArea', 'normal', [unit, [...rect(0.5, 0, 1.5, 1)].reverse()], 0.5, 'm2', 1.5, 'winding does not matter'),
  c('intersection-area/coincident', 'polygon.intersectionArea', 'boundary', [unit, unit], 1, 'm2', 1, 'identical'),
  c('intersection-area/edge-contact', 'polygon.intersectionArea', 'boundary', [unit, rect(1, 0, 2, 1)], 0, 'm2', 2, 'a shared edge has no area'),
  c('intersection-area/concave', 'polygon.intersectionArea', 'normal', [ell, rect(0.5, 0.5, 2.5, 2.5)], 1.75, 'm2', 3, 'foot 2·0.5 + leg 0.5·1.5'),
  c('intersection-area/diamond', 'polygon.intersectionArea', 'normal', [[[1, 0], [0, 1], [-1, 0], [0, -1]], rect(0, -1, 2, 1)], 1, 'm2', 2, 'half of a diamond of area 2'),
  c('distance/three-four-five', 'polygon.distance', 'normal', [unit, rect(4, 5, 5, 6)], 5, 'm', 6, 'corner to corner √(3² + 4²)'),
  c('distance/contact', 'polygon.distance', 'boundary', [unit, rect(1, 0, 2, 1)], 0, 'm', 2, 'touching'),
  c('distance/rotated', 'polygon.distance', 'normal', [unit, [[3, 0.5], [4, -0.5], [5, 0.5], [4, 1.5]]], 2, 'm', 5, 'vertex (3, 0.5) to edge x = 1'),
  c('segment/crossing', 'segment.relation', 'normal', [[0, 0], [2, 2], [0, 2], [2, 0]], 'crossing', '1', 2, 'cross at (1, 1)'),
  c('segment/t-contact', 'segment.relation', 'boundary', [[0, 0], [2, 0], [1, 0], [1, 1]], 'touch', '1', 2, 'an endpoint on the other interior'),
  c('segment/collinear-overlap', 'segment.relation', 'boundary', [[0, 0], [2, 0], [1, 0], [3, 0]], 'overlap', '1', 3, 'share [1, 2]'),
  c('segment/collinear-apart', 'segment.relation', 'counterexample', [[0, 0], [1, 0], [2, 0], [3, 0]], 'disjoint', '1', 3, 'same line, 1 m gap'),
  c('segment/end-to-end', 'segment.relation', 'boundary', [[0, 0], [1, 0], [1, 0], [2, 0]], 'touch', '1', 2, 'one common point'),
  // Sweeps in plan
  c('clearance/centred-in-1m-door', 'path.clearance', 'normal', [[[0, -1], [0, 1]], [rect(-2, -0.1, -0.5, 0.1), rect(0.5, -0.1, 2, 0.1)]], 0.5, 'm', 2, 'half of 1.0 m'),
  c('clearance/between-waypoints', 'path.clearance', 'counterexample', [[[-5, 0], [5, 0]], [rect(-0.5, 0.2, 0.5, 1)]], 0.2, 'm', 5, 'both waypoints are 4.5 m away; the middle of the leg is 0.2 m away'),
  c('clearance/diagonal', 'path.clearance', 'normal', [[[2, 0], [0, 2]], [rect(-1, -1, 0, 0)]], Math.SQRT2, 'm', 2, 'corner (0, 0) to x + y = 2'),
  c('clearance/tangent', 'path.clearance', 'boundary', [[[-1, 1], [2, 1]], [unit]], 0, 'm', 2, 'runs along the edge'),
  c('clearance/crosses-thin-wall', 'path.clearance', 'counterexample', [[[-1, 0], [1, 0]], [rect(-0.0005, -1, 0.0005, 1)]], 0, 'm', 1, 'through a 1 mm wall'),
  // Rotations and boxes
  c('rotation/order', 'rotation.apply', 'normal', [[90, 90, 90], [0, 1, 0]], 1, 'm', 1, 'X: (0,0,1). Y: (1,0,0). Z: (0,1,0). The opposite order gives y = −1', (v) => v[1]),
  c('rotation/x-quarter', 'rotation.apply', 'normal', [[90, 0, 0], [0, 1, 0]], 1, 'm', 1, 'Y goes to +Z', (v) => v[2]),
  c('rotation/degrees', 'rotation.apply', 'counterexample', [[0, 0, 45], [1, 0, 0]], S, 'm', 1, 'cos 45°. Read as radians it would be cos 45 = 0.525', (v) => v[0]),
  c('rotation/negative', 'rotation.apply', 'normal', [[0, -90, 0], [1, 0, 0]], 1, 'm', 1, '−90° about Y takes +X to +Z', (v) => v[2]),
  c('aabb/yaw-45', 'box.aabb', 'normal', [{ centre: [10, 0, 0], size: [1, 1, 1], rotation: [0, 45, 0] }], 10 + S, 'm', 11, 'half diagonal of a unit square', (b) => b.max[0]),
  c('aabb/quarter-swaps-sides', 'box.aabb', 'normal', [{ centre: [0, 0, 0], size: [4, 1, 2], rotation: [0, 90, 0] }], 1, 'm', 2, 'depth 2 lies along x', (b) => b.max[0]),
  c('aabb-overlap/half', 'aabb.overlapVolume', 'normal', [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [0.5, 0, 0], max: [1.5, 1, 1] }], 0.5, 'm3', 1.5, '0.5 × 1 × 1'),
  c('aabb-overlap/face-contact', 'aabb.overlapVolume', 'boundary', [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [1, 0, 0], max: [2, 1, 1] }], 0, 'm3', 2, 'a face has no volume'),
  c('ray/axis-box', 'segment.boxEntry', 'normal', [[0, 0, 0], [10, 0, 0], { centre: [5, 0, 0], size: [2, 2, 2], rotation: [0, 0, 0] }], 0.4, '1', 10, 'enters at x = 4 of 10'),
  c('ray/yaw-45-box', 'segment.boxEntry', 'normal', [[0, 0, 0], [10, 0, 0], { centre: [5, 0, 0], size: [2, 2, 2], rotation: [0, 45, 0] }], (5 - Math.SQRT2) / 10, '1', 10, 'enters at the vertical edge, x = 5 − √2'),
  c('ray/miss', 'segment.boxEntry', 'counterexample', [[0, 0, 0], [10, 0, 0], { centre: [5, 3, 0], size: [2, 2, 2], rotation: [0, 0, 0] }], -1, '1', 10, 'passes 2 m below'),
  c('ray/stops-short', 'segment.boxEntry', 'counterexample', [[0, 0, 0], [3, 0, 0], { centre: [5, 0, 0], size: [2, 2, 2], rotation: [0, 0, 0] }], -1, '1', 6, 'the target is in front of the box'),
  c('ray/graze-face', 'segment.boxEntry', 'boundary', [[0, 0, 1], [10, 0, 1], { centre: [5, 0, 0], size: [2, 2, 2], rotation: [0, 0, 0] }], 0.4, '1', 10, 'runs in the face z = 1; a closed box is met'),
  // Meshes
  c('mesh/box-volume', 'mesh.volume', 'normal', [boxMesh([0, 0, 0], [2, 3, 4])], 24, 'm3', 4, '2·3·4'),
  c('mesh/box-far', 'mesh.volume', 'boundary', [boxMesh([4096, 4096, 4096], [4097, 4097, 4097])], 1, 'm3', 4097, 'translation leaves volume unchanged; coordinates are exact doubles'),
  c('mesh/box-mm', 'mesh.volume', 'normal', [boxMesh([0, 0, 0], [2000, 3000, 4000])], 2.4e10, 'mm3', 4000, '24 m³ = 24·10⁹ mm³'),
  c('mesh/wall-with-opening', 'mesh.volume', 'normal', [plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 })], 2.5, 'm3', 4, '(4·3 − 1·2)·0.25'),
  c('mesh/box-watertight', 'mesh.watertight', 'normal', [cube(0)], true, '1', 1, 'every edge has two faces'),
  c('mesh/missing-face', 'mesh.watertight', 'counterexample', [without(cube(0), 0)], false, '1', 1, 'three boundary edges'),
  c('mesh/flipped-face', 'mesh.watertight', 'counterexample', [flipped(cube(0), 0)], false, '1', 1, 'three edges are walked twice the same way'),
  c('mesh/cubes-sharing-an-edge', 'mesh.watertight', 'boundary', [weldedPair([1, 1, 0])], false, '1', 2, 'four faces meet at the shared edge'),
  c('mesh/cubes-sharing-a-corner', 'mesh.watertight', 'boundary', [weldedPair([1, 1, 1])], false, '1', 2, 'two separate fans meet at one vertex'),
  c('mesh/unwelded-seams', 'mesh.watertight', 'counterexample', [unwelded(cube(0))], false, '1', 1, 'closed to the eye, but no two faces share a vertex'),
  c('mesh/box-genus', 'mesh.genus', 'normal', [cube(0)], 0, 'count', 1, '8 − 18 + 12 = 2 = 2 − 2g'),
  c('mesh/plate-genus', 'mesh.genus', 'normal', [plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 })], 1, 'count', 4, '16 − 48 + 32 = 0 = 2 − 2g'),
  // Booleans: two unit cubes 0.5 m apart along x
  c('boolean/cubes-intersection', 'mesh.intersectionVolume', 'normal', [cube(0), cube(0.5)], 0.5, 'm3', 1.5, '(1 − 0.5)·1·1'),
  c('boolean/cubes-union', 'mesh.unionVolume', 'normal', [cube(0), cube(0.5)], 1.5, 'm3', 1.5, '1 + 1 − 0.5'),
  c('boolean/face-contact', 'mesh.intersectionVolume', 'boundary', [cube(0), cube(1)], 0, 'm3', 2, 'a shared face has no volume'),
  c('boolean/coincident', 'mesh.unionVolume', 'boundary', [cube(0), cube(0)], 1, 'm3', 1, 'all six faces are coplanar'),
  c('boolean/through-the-hole', 'mesh.intersectionVolume', 'counterexample', [plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 }), boxMesh([1.25, 1, -1], [1.75, 2, 1])], 0, 'm3', 4, 'the bar passes through the opening; the bounding boxes overlap'),
  // Analytic
  c('cylinder/volume', 'cylinder.volume', 'normal', [0.5, 2], Math.PI / 2, 'm3', 2, 'π·0.5²·2'),
  c('offset/square', 'polygon.offsetArea', 'normal', [unit, 0.5], 3 + Math.PI / 4, 'm2', 1.5, 'A + P·r + π·r² = 1 + 2 + π/4'),
  c('offset/zero', 'polygon.offsetArea', 'boundary', [unit, 0], 1, 'm2', 1, 'unchanged'),
  c('frame/x', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], 1000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[0]),
  c('frame/y', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], -3000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[1]),
  c('frame/z', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], 2000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[2]),
];
