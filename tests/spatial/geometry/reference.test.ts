// The exact reference against hand-derived values and against its own refusals.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES, UNANSWERABLE } from '../../../src/spatial/geometry/cases.ts';
import { GeometryError, judge, type Case } from '../../../src/spatial/geometry/contract.ts';
import { Q } from '../../../src/spatial/geometry/exact.ts';
import {
  booleanVolumes, boxMesh, faceAdjacency, locateInSolid, plateWithOpening, reversed, selfIntersection, signedVolumeQ, solidDefect, topology, volumeQ, type Mesh,
} from '../../../src/spatial/geometry/mesh.ts';
import { containment, intersectionAreaQ, locate, offsetDeviation, pointSegmentDistance, polygonDefect, rectangleInsetArea, roundOffsetArea, signedArea, type Polygon } from '../../../src/spatial/geometry/polygon.ts';
import { exactReference } from '../../../src/spatial/geometry/reference.ts';
import { coverage, runCases, runUnanswerable, summarize, type Candidate, type Operations } from '../../../src/spatial/geometry/suite.ts';
import { between, join, rng, starPolygon, tetra, unitCube } from './support.ts';

const code = (c: string) => (e: unknown) => e instanceof GeometryError && e.code === c;

test('every hand-derived case holds for the exact reference', () => {
  const rows = runCases(exactReference, CASES);
  assert.deepEqual(rows.filter((r) => r.status !== 'pass').map((r) => [r.id, r.expected, r.observed, r.reason]), []);
  assert.equal(rows.length, CASES.length);
});

test('every operation of the registry has normal, boundary, counterexample and unanswerable input', () => {
  const rows = Object.entries(coverage(exactReference, CASES, UNANSWERABLE));
  assert.equal(rows.length, 20);
  assert.deepEqual(rows.filter(([, r]) => Object.values(r).includes(0)), []);
  // An operation added without cases must show up, not disappear.
  const more = { ...exactReference, operations: { ...exactReference.operations, 'polygon.new': () => 0 } } as Candidate;
  assert.deepEqual((coverage(more, CASES, UNANSWERABLE) as Record<string, unknown>)['polygon.new'], { normal: 0, boundary: 0, counterexample: 0, unanswerable: 0 });
});

test('the exact reference refuses every input that has no answer', () => {
  assert.deepEqual(runUnanswerable(exactReference, UNANSWERABLE).filter((r) => r.status !== 'refused'), []);
});

test('two unit cubes 0.5 m apart: intersection exactly 1/2, union exactly 3/2', () => {
  const v = booleanVolumes(unitCube(), unitCube(0.5));
  assert.deepEqual([v.a, v.b, v.intersection, v.union, v.difference].map(String), ['1', '1', '1/2', '3/2', '1/2']);
});

test('rationals: decimals and doubles are kept apart, and round trips are exact', () => {
  assert.equal(String(Q.dec('0.1')), '1/10');
  assert.notEqual(String(Q.of(0.1)), '1/10');
  for (const x of [0, 1, -1, 0.1, 1e-300, -1e300, 5e-324, Number.MAX_VALUE, 1 / 3, 2 ** 53 + 2]) assert.equal(Q.of(x).toNumber(), x);
  assert.throws(() => Q.of(NaN), code('NON_FINITE'));
  assert.throws(() => Q.of(Infinity), code('NON_FINITE'));
  assert.throws(() => new Q(1n, 0n), code('DIVISION_BY_ZERO'));
});

// --- polygons ---

test('orientation survives where a float determinant does not', () => {
  // 0.1 · 3 and 0.3 differ by one rounding, so these three points are not collinear.
  const p: Polygon = [[0, 0], [0.1, 0.1], [0.3, 0.1 * 3]];
  assert.notEqual(signedArea(p).sign(), 0);
  assert.equal(signedArea([[0, 0], [0.1, 0.1], [0.3, 0.3]]).sign(), 0);
  assert.equal(signedArea([[0, 0], [1, 0], [0, 1]]).sign(), 1);
  assert.equal(signedArea([[0, 0], [0, 1], [1, 0]]).sign(), -1);
});

test('mirroring a polygon flips its orientation and nothing else', () => {
  const r = rng(1);
  for (let i = 0; i < 40; i++) {
    const p = starPolygon(r, 9, [3, -2], 2), m: Polygon = p.map(([x, y]) => [-x, y]);
    assert.ok(signedArea(m).eq(signedArea(p).neg()));
    const q = starPolygon(r, 7, [3.5, -2], 2), n: Polygon = q.map(([x, y]) => [-x, y]);
    assert.ok(intersectionAreaQ(m, n).eq(intersectionAreaQ(p, q)));
  }
});

test('intersection area: symmetric, bounded, additive, and complete on itself', () => {
  const r = rng(2);
  for (let i = 0; i < 40; i++) {
    const p = starPolygon(r, 8, [0, 0], 2), q = starPolygon(r, 8, [between(r, -2, 2), 0.3], 2);
    const area = intersectionAreaQ(p, q);
    assert.ok(area.eq(intersectionAreaQ(q, p)));
    assert.ok(area.sign() >= 0 && area.cmp(signedArea(p)) <= 0);
    assert.ok(intersectionAreaQ(p, p).eq(signedArea(p)));
    // Cutting the plane along x = 0.25 splits the area exactly.
    const left = intersectionAreaQ(p, [[-9, -9], [0.25, -9], [0.25, 9], [-9, 9]]), right = intersectionAreaQ(p, [[0.25, -9], [9, -9], [9, 9], [0.25, 9]]);
    assert.ok(left.add(right).eq(signedArea(p)));
  }
});

test('containment separates touching from overlapping', () => {
  const sq = (a: number, b: number): Polygon => [[a, a], [b, a], [b, b], [a, b]];
  assert.equal(containment(sq(1, 2), sq(0, 3)), 'inside');
  assert.equal(containment(sq(0, 2), sq(0, 3)), 'touching-inside');
  assert.equal(containment(sq(0, 3), sq(1, 2)), 'overlapping');
  assert.equal(containment(sq(3, 4), sq(0, 3)), 'touching-outside');
  assert.equal(containment(sq(5, 6), sq(0, 3)), 'disjoint');
  // All four corners of the bar are inside or on the U, yet it bridges the gap.
  const u: Polygon = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]], bar: Polygon = [[0.5, 1.5], [2.5, 1.5], [2.5, 2.5], [0.5, 2.5]];
  assert.ok(bar.every((p) => locate(p, u) !== 'outside'));
  assert.equal(containment(bar, u), 'overlapping');
});

test('invalid rings are refused by name', () => {
  assert.equal(polygonDefect([[0, 0], [1, 1]]), 'too-few-vertices');
  assert.equal(polygonDefect([[0, 0], [1, 1], [2, 2]]), 'spike');
  assert.equal(polygonDefect([[0, 0], [1, 1], [1, 0], [0, 1]]), 'self-intersection');
  assert.throws(() => intersectionAreaQ([[0, 0], [1, 1], [1, 0], [0, 1]], [[0, 0], [1, 0], [0, 1]]), code('MALFORMED_INPUT'));
});

test('offsets: Steiner area bounds a polygonal round join, and every vertex is at distance r', () => {
  const square: Polygon = [[0, 0], [2, 0], [2, 2], [0, 2]], r = 0.5, n = 16;
  // Hand-built round offset: each corner arc in n chords.
  const arc = (cx: number, cy: number, from: number): Polygon => Array.from({ length: n + 1 }, (_, i) => {
    const a = from + ((i / n) * Math.PI) / 2;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  });
  const grown = [...arc(2, 0, -Math.PI / 2), ...arc(2, 2, 0), ...arc(0, 2, Math.PI / 2), ...arc(0, 0, Math.PI)];
  assert.ok(offsetDeviation(square, r, grown)! < 1e-12);
  const exact = roundOffsetArea(square, r), got = signedArea(grown).toNumber();
  // Chords lose exactly r²·(π − (N/2)·sin(2π/N)) over the full circle, N = 4n.
  assert.ok(Math.abs(exact - got - r * r * (Math.PI - 2 * n * Math.sin(Math.PI / (2 * n)))) < 1e-12);
  // A mitred offset puts its corners at r·√2, which is not a round offset.
  assert.ok(offsetDeviation(square, r, [[-0.5, -0.5], [2.5, -0.5], [2.5, 2.5], [-0.5, 2.5]])! > 0.2);
  assert.equal(offsetDeviation(square, r, [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]]), null, 'an inset is not an outset');
  assert.throws(() => roundOffsetArea([[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]], 1), code('MALFORMED_INPUT'));
  assert.equal(rectangleInsetArea(Q.dec('4'), Q.dec('3'), Q.dec('0.5')).toNumber(), 6);
  assert.equal(rectangleInsetArea(Q.dec('4'), Q.dec('3'), Q.dec('1.5')).toNumber(), 0, 'collapses to a line');
});

// --- meshes ---

test('topology counts and adjacency of a box', () => {
  const t = topology(unitCube());
  assert.deepEqual([t.vertices, t.edges, t.faces, t.eulerCharacteristic, t.genus, t.components, t.watertight], [8, 18, 12, 2, 0, 1, true]);
  const adj = faceAdjacency(unitCube());
  assert.ok(adj.every((n) => n.length === 3));
  adj.forEach((n, f) => n.forEach((g) => assert.ok(adj[g]!.includes(f))));
  // They share corner 1 only. A repeated index is no edge, here as in the count of components.
  const joint: Mesh = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 1], [1, 1, 2]] };
  assert.deepEqual([faceAdjacency(joint), topology(joint).components], [[[], []], 2]);
});

test('volume is refused for anything that does not bound a solid', () => {
  const cube = unitCube(), drop = (m: Mesh, f: number): Mesh => ({ ...m, triangles: m.triangles.filter((_, i) => i !== f) });
  const cases: [string, Mesh][] = [
    ['empty', { vertices: [], triangles: [] }],
    ['open', drop(cube, 3)],
    ['duplicate-face', { ...cube, triangles: [...cube.triangles, cube.triangles[0]!] }],
    ['degenerate-face', { ...cube, triangles: [...cube.triangles, [0, 0, 1]] }],
    ['inconsistent-orientation', { ...cube, triangles: cube.triangles.map((t, i) => (i ? t : [t[0], t[2], t[1]] as const)) }],
    ['inward-orientation', reversed(cube)],
    ['self-intersection', join(cube, unitCube(0.5, 0.25, 0.125))],
  ];
  for (const [why, m] of cases) {
    assert.equal(solidDefect(m), why);
    assert.throws(() => volumeQ(m), code('MALFORMED_INPUT'), why);
  }
  // The formula still returns a number for the open mesh. That number is the trap.
  assert.notEqual(signedVolumeQ(drop(cube, 3)).toNumber(), 0);
});

test('two overlapping solids in one mesh would double count, so they are not a volume', () => {
  const m = join(unitCube(), unitCube(0.5));
  assert.equal(signedVolumeQ(m).toNumber(), 2);
  assert.ok(solidDefect(m) !== null);
  assert.equal(booleanVolumes(unitCube(), unitCube(0.5)).union.toNumber(), 1.5);
});

test('shells: each one has to face the right way for the place it is in, however the total comes out', () => {
  const box = (a: number, b: number) => boxMesh([a, a, a], [b, b, b]), all = (...m: Mesh[]) => m.reduce(join);
  const cases: [string | null, number, Mesh][] = [
    [null, 1000 - 512 + 64, all(box(0, 10), reversed(box(1, 9)), box(3, 7))], // solid, cavity, solid in the cavity
    [null, 1000 - 1 - 1, all(box(0, 10), reversed(box(1, 2)), reversed(box(4, 5)))],
    ['nested-shell', 28, all(box(0, 3), box(1, 2))],
    ['nested-shell', 28, all(box(1, 2), box(0, 3))],
    ['inward-orientation', 26, all(box(0, 3), reversed(box(5, 6)))],
    ['inward-orientation', 1000 - 512 - 64, all(box(0, 10), reversed(box(1, 9)), reversed(box(3, 7)))], // a cavity in a cavity
    ['nested-shell', 1000 - 512 + 0.125, all(box(0, 10), box(9.25, 9.75), reversed(box(1, 9)))], // in the wall
  ];
  for (const [why, sum, m] of cases) { assert.equal(solidDefect(m), why, `raw sum ${sum}`); assert.equal(signedVolumeQ(m).toNumber(), sum); }
});

test('surfaces that cross exactly along equal sides are no solid', () => {
  // Two cones over one triangle, tip to tip. How they lie to each other follows from the heights of the tips.
  const cones = (low: number, high: number): Mesh => ({ vertices: [[0, 0, 0], [3, 0, 0], [0, 3, 0], [1, 1, high], [1, 1, low]], triangles: [[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 4], [2, 1, 4], [0, 2, 4]] });
  const both = (a: Mesh, b: Mesh): Mesh => ({ vertices: [...a.vertices, ...b.vertices], triangles: [...a.triangles, ...b.triangles.map(([i, j, k]) => [i + 5, j + 5, k + 5] as const)] });
  const cases: [string | null, Mesh][] = [
    ['self-intersection', both(cones(-2, 1), cones(-1, 2))], ['self-intersection', both(cones(-1, 2), cones(-2, 1))], ['self-intersection', both(cones(-3, 1), cones(0.5, 2))],
    ['self-intersection', both(cones(-2, 1), reversed(cones(-1, 2)))], [null, both(cones(-2, -1), cones(1, 2))], [null, both(cones(-1, 1), cones(2, 3))],
    ['nested-shell', both(cones(-2, 2), cones(-1, 1))], [null, both(cones(-2, 2), reversed(cones(-1, 1)))],
  ];
  for (const [why, m] of cases) for (let turn = 0; turn < 12; turn++) {
    const t = [...m.triangles.slice(turn), ...m.triangles.slice(0, turn)];
    assert.equal(selfIntersection({ ...m, triangles: t }), null); assert.equal(solidDefect({ ...m, triangles: t }), why);
  }
});

test('a cavity is a second, inward shell; disjoint shells are fine', () => {
  const hollow = join(boxMesh([0, 0, 0], [3, 3, 3]), reversed(boxMesh([1, 1, 1], [2, 2, 2])));
  assert.equal(solidDefect(hollow), null);
  assert.equal(volumeQ(hollow).toNumber(), 26);
  assert.equal(locateInSolid([1.5, 1.5, 1.5], hollow), 'outside');
  assert.equal(locateInSolid([0.5, 0.5, 0.5], hollow), 'inside');
  assert.equal(locateInSolid([1, 1.5, 1.5], hollow), 'boundary');
  assert.equal(topology(hollow).components, 2);
  assert.equal(volumeQ(join(unitCube(), unitCube(5))).toNumber(), 2);
});

test('point location is exact on faces, edges, vertices and one step off them', () => {
  const plate = plateWithOpening(4, 3, 1, { x0: 1, y0: 1, x1: 2, y1: 2 }), up = 1 + 2 ** -52;
  assert.equal(locateInSolid([1.5, 1.5, 0.5], plate), 'outside', 'in the opening');
  assert.equal(locateInSolid([0.5, 0.5, 0.5], plate), 'inside');
  assert.equal(locateInSolid([0.5, 0.5, 1], plate), 'boundary');
  assert.equal(locateInSolid([0.5, 0.5, up], plate), 'outside');
  assert.equal(locateInSolid([0, 0, 0], plate), 'boundary');
});

test('Boolean volumes agree with inclusion–exclusion and a halving plane on random solids', () => {
  const r = rng(3), p = () => [between(r, -1, 1), between(r, -1, 1), between(r, -1, 1)] as const;
  for (let i = 0; i < 25; i++) {
    const make = () => { const m = tetra([p(), p(), p(), p()]); return signedVolumeQ(m).sign() > 0 ? m : reversed(m); };
    const a = make(), b = make(), v = booleanVolumes(a, b), w = booleanVolumes(b, a);
    assert.ok(v.intersection.eq(w.intersection));
    assert.ok(v.intersection.sign() >= 0 && v.intersection.cmp(v.a) <= 0 && v.intersection.cmp(v.b) <= 0);
    const lo = booleanVolumes(a, boxMesh([-2, -2, -2], [0.1, 2, 2])).intersection, hi = booleanVolumes(a, boxMesh([0.1, -2, -2], [2, 2, 2])).intersection;
    assert.ok(lo.add(hi).eq(v.a));
  }
});

test('Boolean of non-convex solids, coplanar faces included', () => {
  const plate = plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 });
  const plug = boxMesh([1, 0.5, 0], [2, 2.5, 0.25]);
  const v = booleanVolumes(plate, plug);
  assert.equal(v.intersection.toNumber(), 0, 'the plug touches all four sides of the opening');
  assert.equal(v.union.toNumber(), 3, 'and fills the wall: 4 · 3 · 0.25');
});

test('self-intersection finds piercing, coplanar overlap and folds, not shared edges', () => {
  assert.equal(selfIntersection(unitCube()), null);
  assert.equal(selfIntersection(plateWithOpening(4, 3, 1, { x0: 1, y0: 1, x1: 2, y1: 2 })), null);
  const pair = (b: Mesh['vertices']): Mesh => ({ vertices: [[0, 0, 0], [4, 0, 0], [0, 4, 0], ...b], triangles: [[0, 1, 2], [3, 4, 5]] });
  assert.deepEqual(selfIntersection(pair([[1, 1, -1], [1, 1, 1], [9, 9, 1]])), [0, 1], 'pierces');
  assert.deepEqual(selfIntersection(pair([[1, 1, 0], [2, 1, 0], [1, 2, 0]])), [0, 1], 'coplanar, contained');
  assert.equal(selfIntersection(pair([[1, 1, 1], [2, 1, 1], [1, 2, 1]])), null, 'parallel');
  assert.deepEqual(selfIntersection({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], triangles: [[0, 1, 2], [0, 1, 3]] }), [0, 1], 'folded over the shared edge');
});

test('malformed and out-of-range meshes are refused', () => {
  assert.throws(() => topology({ vertices: [[0, 0, 0]], triangles: [[0, 1, 2]] }), code('MALFORMED_INPUT'));
  assert.throws(() => topology({ vertices: [[0, 0, NaN]], triangles: [] }), code('NON_FINITE'));
  assert.throws(() => topology({ vertices: [[0, 0, 10_001]], triangles: [] }), code('OUT_OF_BOUNDS'));
});

// --- the runner cannot be talked into a pass ---

test('a reference cannot judge itself, and units, NaN and refusals never pass', () => {
  const base: Case = { id: 'x', quantity: 'volume', unit: 'm3', tolerance: { abs: 1e-9, rel: 0 }, inputScale: 1, expected: 1, reference: exactReference.source };
  const other = { implementation: 'other', version: '1', method: 'test' };
  assert.throws(() => judge(base, exactReference.source, { value: 1, unit: 'm3' }), code('SAME_IMPLEMENTATION'));
  assert.equal(judge(base, other, { value: 1, unit: 'm3' }).status, 'pass');
  assert.equal(judge(base, other, { value: 1, unit: 'mm3' }).status, 'fail');
  assert.equal(judge(base, other, { value: NaN, unit: 'm3' }).status, 'fail');
  assert.equal(judge(base, other, { value: 1 + 2e-9, unit: 'm3' }).status, 'fail');
  assert.equal(judge(base, other, { unsupported: 'no' }).status, 'unsupported');
  for (const t of [{ abs: NaN, rel: 0 }, { abs: -1, rel: 0 }, { abs: 0, rel: 1 }, { abs: Infinity, rel: 0 }])
    assert.throws(() => judge({ ...base, tolerance: t }, other, { value: 1, unit: 'm3' }), code('INVALID_TOLERANCE'));
});

test('plausible wrong implementations are caught by the case set', () => {
  const ops = exactReference.operations as Operations, box = (p: Polygon) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))] as const;
  const mutants: [string, Partial<Operations>, string][] = [
    ['boxes stand in for polygons', { 'polygon.intersects': (a, b) => { const p = box(a), q = box(b); return p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3]; } }, 'intersects/in-the-notch'],
    ['touching does not count', { 'polygon.intersects': (a, b) => intersectionAreaQ(a, b).sign() > 0 }, 'intersects/edge-contact'],
    ['radians', { 'rotation.apply': (d, v) => ops['rotation.apply'](d.map((x) => (x * 180) / Math.PI) as unknown as [number, number, number], v) }, 'rotation/degrees'],
    ['Z first', { 'rotation.apply': (d, v) => ops['rotation.apply']([d[0], 0, 0], ops['rotation.apply']([0, d[1], 0], ops['rotation.apply']([0, 0, d[2]], v))) }, 'rotation/order'],
    ['waypoints only', { 'path.clearance': (p, o) => Math.min(...p.map((q) => ops['path.clearance']([q, [q[0] + 1e-12, q[1]]], o))) }, 'clearance/between-waypoints'],
    ['signed area', { 'polygon.area': (p) => signedArea(p).toNumber() }, 'area/clockwise'],
    ['volumes simply added', { 'mesh.unionVolume': (a, b) => volumeQ(a).add(volumeQ(b)).toNumber() }, 'boolean/cubes-union'],
    ['AABB as solid overlap', { 'mesh.intersectionVolume': (a, b) => ops['aabb.overlapVolume'](ops['box.aabb']({ centre: [2, 1.5, 0.125], size: [4, 3, 0.25], rotation: [0, 0, 0] }), { min: b.vertices[0]!, max: b.vertices[7]! }) + 0 * a.vertices.length }, 'boolean/through-the-hole'],
    ['holes ignored in watertightness', { 'mesh.watertight': () => true }, 'mesh/missing-face'],
    ['area of the hull', { 'polygon.area': (p) => { const b = box(p); return p.length === 4 ? ops['polygon.area'](p) : (b[2] - b[0]) * (b[3] - b[1]); } }, 'area/dart'],
    ['unsigned triangle fan', { 'polygon.area': (p) => p.slice(2).reduce((n, _, i) => n + signedArea([p[0]!, p[i + 1]!, p[i + 2]!]).abs().toNumber(), 0) }, 'area/dart'],
    ['a ring that only needs three corners', { 'polygon.valid': (p) => p.length >= 3 }, 'valid/bow-tie'],
    ['bounding box contains', { 'polygon.contains': (q, p) => { const b = box(p); return q[0] >= b[0] && q[0] <= b[2] && q[1] >= b[1] && q[1] <= b[3]; } }, 'contains/notch'],
    ['shared bounding box as shared area', { 'polygon.intersectionArea': (a, b) => { const p = box(a), q = box(b); return Math.max(0, Math.min(p[2], q[2]) - Math.max(p[0], q[0])) * Math.max(0, Math.min(p[3], q[3]) - Math.max(p[1], q[1])); } }, 'intersection-area/two-pieces'],
    ['corner to corner', { 'polygon.distance': (a, b) => Math.min(...a.flatMap((p) => b.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))) }, 'distance/in-the-notch'],
    ['distance of the outlines', { 'polygon.distance': (a, b) => { const far = (p: Polygon, q: Polygon) => Math.min(...p.flatMap((v) => q.map((u, i) => pointSegmentDistance(v, u, q[(i + 1) % q.length]!)))); return Math.min(far(a, b), far(b, a)); } }, 'distance/nested'],
    ['on one line is overlap', { 'segment.relation': (a, b, c, d) => (a[1] === b[1] && c[1] === d[1] && a[1] === c[1] ? 'overlap' : ops['segment.relation'](a, b, c, d)) }, 'segment/collinear-apart'],
    ['turned in plan only', { 'box.aabb': (b) => ops['box.aabb']({ ...b, rotation: [0, b.rotation[1], 0] }) }, 'aabb/cube-on-its-corner'],
    ['extents multiplied unchecked', { 'aabb.overlapVolume': (a, b) => [0, 1, 2].reduce((n, k) => n * (Math.min(a.max[k]!, b.max[k]!) - Math.max(a.min[k]!, b.min[k]!)), 1) }, 'aabb-overlap/apart-on-two-axes'],
    ['a line, not a segment', { 'segment.boxEntry': (a, b, o) => { const far = [0, 1, 2].map((k) => a[k]! + 10 * (b[k]! - a[k]!)) as unknown as [number, number, number], t = ops['segment.boxEntry'](a, far, o); return t < 0 ? t : 10 * t; } }, 'ray/stops-short'],
    ['unsigned tetrahedra', { 'mesh.volume': (m) => m.triangles.reduce((n, t) => n + signedVolumeQ({ vertices: m.vertices, triangles: [t] }).abs().toNumber(), 0) }, 'mesh/cavity'],
    ['genus of one shell', { 'mesh.genus': (m) => (2 - topology(m).eulerCharacteristic) / 2 }, 'mesh/plate-and-cube-genus'],
    ['box around both', { 'mesh.unionVolume': (a, b) => { const v = [...a.vertices, ...b.vertices]; return [0, 1, 2].reduce((n, k) => n * (Math.max(...v.map((p) => p[k]!)) - Math.min(...v.map((p) => p[k]!))), 1); } }, 'boolean/far-apart'],
    ['a prism with 4,096 sides', { 'cylinder.volume': (r, h) => 2048 * Math.sin((2 * Math.PI) / 4096) * r * r * h }, 'cylinder/not-its-facets'],
    ['mitred corners', { 'polygon.offsetArea': (p, r) => ops['polygon.offsetArea'](p, r) + (4 - Math.PI) * r * r }, 'offset/square'],
    ['signed offset', { 'polygon.offsetArea': (p, r) => ops['polygon.offsetArea'](p, r) + signedArea(p).toNumber() - signedArea(p).abs().toNumber() }, 'offset/clockwise-triangle'],
    ['axes renamed without a sign', { 'frame.sceneToZUpMillimetres': (p) => [p[0] * 1000, p[2] * 1000, p[1] * 1000] }, 'frame/y'],
  ];
  for (const [name, operations, caught] of mutants) {
    const candidate: Candidate = { source: { implementation: `mutant:${name}`, version: '1', method: 'test' }, operations };
    const failed = runCases(candidate, CASES).filter((r) => r.status === 'fail').map((r) => r.id);
    assert.ok(failed.includes(caught), `${name}: ${failed.join(', ')}`);
  }
  assert.deepEqual(Object.keys(ops).filter((o) => !mutants.some(([, m]) => o in m)), [], 'every operation has a wrong implementation that is caught');
  assert.equal(summarize(runCases({ source: { implementation: 'none', version: '1', method: 'x' }, operations: {} }, CASES)).pass, 0);
});
