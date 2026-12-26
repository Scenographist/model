/**
 * Hand-derived cases. Every expected value has its derivation beside it and
 * none was produced by running code. Tolerances are part of the case and were
 * fixed before any candidate ran.
 */
import type { Source, Tolerance, Unit, Value } from './contract.ts';
import type { P3 } from './exact.ts';
import { boxMesh, plateWithOpening, type Mesh } from './mesh.ts';
import type { Polygon } from './polygon.ts';
import { defineCase, type GeometryCase, type OperationName, type Operations, type Unanswerable } from './suite.ts';

/** In the unit of the case. For metres one nanometre plus one part in 10¹²: rounding at building scale stays well inside it. */
export const LENGTH: Tolerance = { abs: 1e-9, rel: 1e-12 };
/** For quantities that must be exact: booleans, counts, classifications. */
const NONE: Tolerance = { abs: 0, rel: 0 };

const hand = (method: string): Source => ({ implementation: 'hand', version: '1', method });
const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const unit = rect(0, 0, 1, 1);
/** 3 × 3 with the 2 × 2 top right corner removed: area 5. */
const ell: Polygon = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
/** A 4 × 4 square with the triangle over its top side taken out, down to (2, 1): area 10. */
const dart: Polygon = [[0, 0], [4, 0], [4, 4], [2, 1], [0, 4]];
/** Two legs, 1 m wide and 1 m apart, on a foot. */
const ewe: Polygon = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]];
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
const inward = (m: Mesh): Mesh => ({ ...m, triangles: m.triangles.map(([a, b, d]) => [d, b, a] as const) });
const joined = (a: Mesh, b: Mesh): Mesh => ({ vertices: [...a.vertices, ...b.vertices], triangles: [...a.triangles, ...b.triangles.map(([i, j, k]) => [i + a.vertices.length, j + a.vertices.length, k + a.vertices.length] as const)] });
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
  c('area/dart', 'polygon.area', 'counterexample', [dart], 10, 'm2', 4, '4·4 − 4·3/2. The hull is 16, and unsigned triangles from the first corner add up to 14'),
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
  c('intersection-area/in-the-notch', 'polygon.intersectionArea', 'counterexample', [ell, rect(1.5, 1.5, 2.5, 2.5)], 0, 'm2', 3, 'the bounding boxes share 1 m², the shapes nothing'),
  c('intersection-area/two-pieces', 'polygon.intersectionArea', 'counterexample', [ewe, rect(-1, 2, 4, 2.5)], 1, 'm2', 4, 'both legs: 2·(1·0.5). One convex piece would be 1.5'),
  c('intersection-area/diamond', 'polygon.intersectionArea', 'normal', [[[1, 0], [0, 1], [-1, 0], [0, -1]], rect(0, -1, 2, 1)], 1, 'm2', 2, 'half of a diamond of area 2'),
  c('distance/three-four-five', 'polygon.distance', 'normal', [unit, rect(4, 5, 5, 6)], 5, 'm', 6, 'corner to corner √(3² + 4²)'),
  c('distance/contact', 'polygon.distance', 'boundary', [unit, rect(1, 0, 2, 1)], 0, 'm', 2, 'touching'),
  c('distance/rotated', 'polygon.distance', 'normal', [unit, [[3, 0.5], [4, -0.5], [5, 0.5], [4, 1.5]]], 2, 'm', 5, 'vertex (3, 0.5) to edge x = 1'),
  c('distance/in-the-notch', 'polygon.distance', 'counterexample', [ell, rect(2, 2, 2.5, 2.5)], 1, 'm', 3, 'to the edge x = 1. The bounding boxes overlap, and the nearest pair of corners is √1.25 apart'),
  c('distance/nested', 'polygon.distance', 'counterexample', [rect(0.25, 0.25, 0.75, 0.75), unit], 0, 'm', 1, 'one lies in the other, though the outlines are 0.25 m apart'),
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
  c('rotation/quarter-about-y-joins-x-and-z', 'rotation.apply', 'boundary', [[30, 90, 30], [0, 1, 0]], 1, 'm', 1, 'X: (0, √3/2, 1/2). Y: (1/2, √3/2, 0), at 60° in plan. Z adds 30°: (0, 1, 0)', (v) => v[1]),
  c('rotation/half-turn', 'rotation.apply', 'boundary', [[0, 0, 180], [1, 0, 0]], 0, 'm', 1, '(−1, 0, 0); a rounded sin π may not show', (v) => v[1]),
  c('rotation/two-turns', 'rotation.apply', 'boundary', [[720, 0, 0], [0, 1, 0]], 1, 'm', 1, 'back at the start', (v) => v[1]),
  c('aabb/yaw-45', 'box.aabb', 'normal', [{ centre: [10, 0, 0], size: [1, 1, 1], rotation: [0, 45, 0] }], 10 + S, 'm', 11, 'half diagonal of a unit square', (b) => b.max[0]),
  c('aabb/quarter-swaps-sides', 'box.aabb', 'normal', [{ centre: [0, 0, 0], size: [4, 1, 2], rotation: [0, 90, 0] }], 1, 'm', 2, 'depth 2 lies along x', (b) => b.max[0]),
  c('aabb/not-turned', 'box.aabb', 'boundary', [{ centre: [1, 2, 3], size: [4, 1, 2], rotation: [0, 0, 0] }], 1.5, 'm', 4, '2 − 1/2', (b) => b.min[1]),
  c('aabb/sheet', 'box.aabb', 'boundary', [{ centre: [0, 0, 0], size: [2, 0, 4], rotation: [90, 0, 0] }], 0, 'm', 2, 'a sheet of no thickness, now upright, stays without thickness', (b) => b.max[2] - b.min[2]),
  c('aabb/cube-on-its-corner', 'box.aabb', 'counterexample', [{ centre: [0, 0, 0], size: [1, 1, 1], rotation: [45, 0, (Math.atan(S) * 180) / Math.PI] }], Math.sqrt(3) / 2, 'm', 1, 'half the space diagonal, straight up. A turn in plan only never gives more than 1/2', (b) => b.max[1]),
  c('aabb-overlap/half', 'aabb.overlapVolume', 'normal', [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [0.5, 0, 0], max: [1.5, 1, 1] }], 0.5, 'm3', 1.5, '0.5 × 1 × 1'),
  c('aabb-overlap/face-contact', 'aabb.overlapVolume', 'boundary', [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [1, 0, 0], max: [2, 1, 1] }], 0, 'm3', 2, 'a face has no volume'),
  c('aabb-overlap/apart-on-two-axes', 'aabb.overlapVolume', 'counterexample', [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [2, 2, 0], max: [3, 3, 1] }], 0, 'm3', 3, 'the extents are −1, −1 and 1; multiplied without a check they give +1'),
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
  c('mesh/cavity', 'mesh.volume', 'counterexample', [joined(boxMesh([0, 0, 0], [3, 3, 3]), inward(boxMesh([1, 1, 1], [2, 2, 2])))], 26, 'm3', 3, '27 − 1. Unsigned shells add up to 28, and the outside alone is 27'),
  c('mesh/box-watertight', 'mesh.watertight', 'normal', [cube(0)], true, '1', 1, 'every edge has two faces'),
  c('mesh/missing-face', 'mesh.watertight', 'counterexample', [without(cube(0), 0)], false, '1', 1, 'three boundary edges'),
  c('mesh/flipped-face', 'mesh.watertight', 'counterexample', [flipped(cube(0), 0)], false, '1', 1, 'three edges are walked twice the same way'),
  c('mesh/cubes-sharing-an-edge', 'mesh.watertight', 'boundary', [weldedPair([1, 1, 0])], false, '1', 2, 'four faces meet at the shared edge'),
  c('mesh/cubes-sharing-a-corner', 'mesh.watertight', 'boundary', [weldedPair([1, 1, 1])], false, '1', 2, 'two separate fans meet at one vertex'),
  c('mesh/unwelded-seams', 'mesh.watertight', 'counterexample', [unwelded(cube(0))], false, '1', 1, 'closed to the eye, but no two faces share a vertex'),
  c('mesh/box-genus', 'mesh.genus', 'normal', [cube(0)], 0, 'count', 1, '8 − 18 + 12 = 2 = 2 − 2g'),
  c('mesh/plate-genus', 'mesh.genus', 'normal', [plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 })], 1, 'count', 4, '16 − 48 + 32 = 0 = 2 − 2g'),
  c('mesh/tetrahedron-genus', 'mesh.genus', 'boundary', [{ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], triangles: [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] }], 0, 'count', 1, 'the smallest closed mesh: 4 − 6 + 4 = 2'),
  c('mesh/plate-and-cube-genus', 'mesh.genus', 'counterexample', [joined(plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 }), boxMesh([6, 0, 0], [7, 1, 1]))], 1, 'count', 7, 'handles add up: 1 + 0. With χ = 0 + 2 = 2, the formula for one shell gives 0'),
  // Booleans: two unit cubes 0.5 m apart along x
  c('boolean/cubes-intersection', 'mesh.intersectionVolume', 'normal', [cube(0), cube(0.5)], 0.5, 'm3', 1.5, '(1 − 0.5)·1·1'),
  c('boolean/cubes-union', 'mesh.unionVolume', 'normal', [cube(0), cube(0.5)], 1.5, 'm3', 1.5, '1 + 1 − 0.5'),
  c('boolean/face-contact', 'mesh.intersectionVolume', 'boundary', [cube(0), cube(1)], 0, 'm3', 2, 'a shared face has no volume'),
  c('boolean/coincident', 'mesh.unionVolume', 'boundary', [cube(0), cube(0)], 1, 'm3', 1, 'all six faces are coplanar'),
  c('boolean/nested', 'mesh.unionVolume', 'counterexample', [boxMesh([0, 0, 0], [3, 3, 3]), boxMesh([1, 1, 1], [2, 2, 2])], 27, 'm3', 3, 'the inner cube adds nothing; a plain sum is 28'),
  c('boolean/far-apart', 'mesh.unionVolume', 'counterexample', [cube(0), cube(5)], 2, 'm3', 6, '1 + 1; the box around both is 6'),
  c('boolean/through-the-hole', 'mesh.intersectionVolume', 'counterexample', [plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 }), boxMesh([1.25, 1, -1], [1.75, 2, 1])], 0, 'm3', 4, 'the bar passes through the opening; the bounding boxes overlap'),
  // Analytic
  c('cylinder/volume', 'cylinder.volume', 'normal', [0.5, 2], Math.PI / 2, 'm3', 2, 'π·0.5²·2'),
  c('cylinder/one-millimetre', 'cylinder.volume', 'boundary', [0.001, 1], Math.PI * 1e-6, 'm3', 1, 'π·10⁻⁶, the smallest radius the product takes'),
  c('cylinder/not-its-facets', 'cylinder.volume', 'counterexample', [1, 1], Math.PI, 'm3', 1, 'π. The inscribed prism with 4,096 sides lacks 1.2·10⁻⁶ m³, and 1 read as a diameter gives π/4'),
  c('offset/square', 'polygon.offsetArea', 'normal', [unit, 0.5], 3 + Math.PI / 4, 'm2', 1.5, 'A + P·r + π·r² = 1 + 2 + π/4'),
  c('offset/zero', 'polygon.offsetArea', 'boundary', [unit, 0], 1, 'm2', 1, 'unchanged'),
  c('offset/clockwise-triangle', 'polygon.offsetArea', 'counterexample', [[[0, 0], [0, 3], [4, 0]], 1], 18 + Math.PI, 'm2', 5, '6 + 12·1 + π. Mitred corners give more, and a signed area takes 6 off'),
  c('frame/x', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], 1000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[0]),
  c('frame/y', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], -3000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[1]),
  c('frame/z', 'frame.sceneToZUpMillimetres', 'normal', [[1, 2, 3]], 2000, 'mm', 3, '(x, −z, y)·1000', (p: P3) => p[2]),
  c('frame/origin', 'frame.sceneToZUpMillimetres', 'boundary', [[0, 0, 0]], 0, 'mm', 0, 'both frames share it', (p: P3) => p[1]),
  c('frame/ten-kilometres', 'frame.sceneToZUpMillimetres', 'boundary', [[10_000, 0, 0]], 1e7, 'mm', 10_000, 'the largest coordinate taken', (p: P3) => p[0]),
  c('frame/behind-becomes-ahead', 'frame.sceneToZUpMillimetres', 'counterexample', [[0, 0, -2]], 2000, 'mm', 2, '−(−2)·1000. Two axes swapped without the sign mirror the scene', (p: P3) => p[1]),
];

const u = <N extends OperationName>(id: string, operation: N, input: Parameters<Operations[N]>, why: string) => ({ id, operation, input, why }) as unknown as Unanswerable;
const bowTie: Polygon = [[0, 0], [1, 1], [1, 0], [0, 1]];
const box = (size: P3, centre: P3 = [0, 0, 0]) => ({ centre, size, rotation: [0, 0, 0] as P3 });
const outOfIndex: Mesh = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 3]] };
/** A cube, and beside it a triangle with its reversed copy on the same corners. */
const nested = joined(boxMesh([0, 0, 0], [3, 3, 3]), boxMesh([1, 1, 1], [2, 2, 2]));
/** Two unit cubes that share the edge from (1, 1, 0) to (1, 1, 1), on the same two indices. */
const weldedAtEdge: Mesh = (() => {
  const a = cube(0), b = boxMesh([1, 1, 0], [2, 2, 1]), all = joined(a, b), at = (i: number) => all.vertices.findIndex((v) => v.join() === all.vertices[i]!.join());
  return { vertices: all.vertices, triangles: all.triangles.map(([i, j, k]) => [at(i), at(j), at(k)] as const) };
})();
const cubeBesideSheet: Mesh = joined(cube(0), { vertices: [[5, 0, 0], [6, 0, 0], [5, 1, 0]], triangles: [[0, 1, 2], [2, 1, 0]] });

/** At least one input per operation that has no answer. A number here would be believed. */
export const UNANSWERABLE: readonly Unanswerable[] = [
  u('area/bow-tie', 'polygon.area', [bowTie], 'its two halves cancel to 0'),
  u('area/two-corners', 'polygon.area', [[[0, 0], [1, 0]]], 'no ring'),
  u('valid/not-a-number', 'polygon.valid', [[[0, 0], [1, NaN], [1, 1]]], 'no such point'),
  u('contains/bow-tie', 'polygon.contains', [[0.5, 0.4], bowTie], 'inside depends on the fill rule'),
  u('contains/not-a-number', 'polygon.contains', [[NaN, 0], unit], 'no such point'),
  u('intersects/bow-tie', 'polygon.intersects', [bowTie, unit], 'not a region'),
  u('intersection-area/bow-tie', 'polygon.intersectionArea', [bowTie, unit], 'not a region'),
  u('distance/bow-tie', 'polygon.distance', [bowTie, rect(5, 5, 6, 6)], 'not a region'),
  u('segment/not-a-number', 'segment.relation', [[0, 0], [NaN, 0], [1, 1], [2, 2]], 'no such point'),
  u('clearance/nothing-there', 'path.clearance', [[[0, 0], [1, 0]], []], 'without obstacles the smallest distance does not exist'),
  u('clearance/one-waypoint', 'path.clearance', [[[2, 0]], [unit]], 'a point is no route'),
  u('rotation/not-a-number', 'rotation.apply', [[NaN, 0, 0], [1, 0, 0]], 'no such angle'),
  u('aabb/negative-size', 'box.aabb', [box([-1, 1, 1])], 'minimum and maximum change places'),
  u('aabb-overlap/inverted', 'aabb.overlapVolume', [{ min: [1, 0, 0], max: [0, 1, 1] }, { min: [0, 0, 0], max: [1, 1, 1] }], 'the minimum exceeds the maximum'),
  u('ray/not-a-number', 'segment.boxEntry', [[NaN, 0, 0], [5, 0, 0], box([1, 1, 1])], 'every comparison is false, which would read as a miss'),
  u('ray/negative-size', 'segment.boxEntry', [[-5, 0, 0], [5, 0, 0], box([-1, 1, 1])], 'not a box'),
  u('mesh-volume/cube-beside-doubled-sheet', 'mesh.volume', [cubeBesideSheet], 'the sheet encloses nothing; the raw sum is 1 (#61)'),
  u('mesh-volume/open', 'mesh.volume', [without(cube(0), 0)], 'no inside'),
  u('mesh-volume/cube-twice', 'mesh.volume', [joined(cube(0), cube(0))], 'the same place on other indices: the raw sum counts it twice'),
  u('mesh-volume/overlapping-shells', 'mesh.volume', [joined(cube(0), cube(0.5))], 'the raw sum is 2, the solid 1.5'),
  u('mesh-volume/inside-out', 'mesh.volume', [inward(cube(0))], 'the raw sum is −1'),
  u('mesh-volume/cube-inside-a-cube', 'mesh.volume', [nested], 'both face outwards: the raw sum is 28, the solid 27'),
  u('mesh-volume/inverted-cube-beside-a-cube', 'mesh.volume', [joined(boxMesh([0, 0, 0], [3, 3, 3]), inward(cube(5)))], 'the raw sum is 26 and no solid has it'),
  u('mesh-volume/cubes-welded-at-an-edge', 'mesh.volume', [weldedAtEdge], 'four faces meet at one edge, so inside and outside are not told apart there'),
  u('mesh-watertight/missing-vertex', 'mesh.watertight', [outOfIndex], 'names a vertex that is not there'),
  u('mesh-genus/open', 'mesh.genus', [without(cube(0), 0)], 'not closed'),
  u('mesh-genus/cube-beside-doubled-sheet', 'mesh.genus', [cubeBesideSheet], 'a repeated face (#61)'),
  u('boolean-union/open', 'mesh.unionVolume', [without(cube(0), 0), cube(0)], 'not a solid'),
  u('boolean-intersection/doubled-sheet', 'mesh.intersectionVolume', [cubeBesideSheet, cube(0)], 'not a solid'),
  u('boolean-intersection/cube-inside-a-cube', 'mesh.intersectionVolume', [nested, boxMesh([0, 0, 0], [3, 3, 3])], 'the sum would be 28, more than the second solid holds'),
  u('cylinder/negative-radius', 'cylinder.volume', [-1, 1], 'the square hides the sign'),
  u('cylinder/no-height', 'cylinder.volume', [1, 0], 'a disc, not a cylinder'),
  u('offset/concave', 'polygon.offsetArea', [ell, 0.1], 'the closed formula holds for convex outlines only'),
  u('offset/inwards', 'polygon.offsetArea', [unit, -0.1], 'an inset is another operation'),
  u('frame/infinite', 'frame.sceneToZUpMillimetres', [[Infinity, 0, 0]], 'no such point'),
];
