// Frames, units, mirrored placements, bounding volumes, swept collision and acceleration structures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meshDigest, verifyAccelerator, type Accelerator } from '../../../src/spatial/geometry/acceleration.ts';
import { aabbOf, aabbOverlap, obbCorners, obbSeparation, sweptAabb, type Aabb, type Obb } from '../../../src/spatial/geometry/bounds.ts';
import { GeometryError } from '../../../src/spatial/geometry/contract.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import {
  LEFT_HANDED_Y_UP, METRES, SCENE, Z_UP_M, Z_UP_MM, convertMesh, convertOrientation, convertPoint, determinant, frameChange, mirrors, place, placeMesh, placeThrough,
  placement, rotationXYZ, transform, type Frame,
} from '../../../src/spatial/geometry/frames.ts';
import { boxMesh, plateWithOpening, signedVolumeQ, solidDefect, volumeQ, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import { between, rng, unitCube } from './support.ts';

const code = (c: string) => (e: unknown) => e instanceof GeometryError && e.code === c;
const near = (a: readonly number[], b: readonly number[], tol: number) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]!) <= tol, `${a} is not ${b}`));

test('frame changes invert exactly and scale volumes by the cube of the unit', () => {
  const frames = [SCENE, Z_UP_M, Z_UP_MM, LEFT_HANDED_Y_UP], plate = plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 });
  for (const from of frames) for (const to of frames) {
    const there = frameChange(from, to), back = frameChange(to, from);
    assert.deepEqual(convertPoint(convertPoint([1.25, -2, 3.5], there), back), [1.25, -2, 3.5]);
    assert.equal(there.handedness, back.handedness);
  }
  const mm = convertMesh(plate, frameChange(SCENE, Z_UP_MM));
  assert.equal(volumeQ(mm).toNumber(), 2.5e9);
  assert.equal(METRES.in.toNumber(), 0.0254);
  assert.throws(() => frameChange(SCENE, { ...SCENE, unit: 'furlong' as never }), code('UNIT_MISMATCH'));
  assert.throws(() => frameChange(SCENE, { ...SCENE, axes: [[1, 0, 0], [1, 0, 0], [0, 0, 1]] } as Frame), code('MALFORMED_INPUT'));
});

test('a mirroring frame change keeps the solid only if winding is reversed', () => {
  const plate = plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 }), c = frameChange(SCENE, LEFT_HANDED_Y_UP);
  assert.equal(c.handedness, -1);
  assert.equal(solidDefect(convertMesh(plate, c)), null);
  assert.equal(volumeQ(convertMesh(plate, c)).toNumber(), 2.5);
  const naive: Mesh = { vertices: plate.vertices.map((v) => convertPoint(v, c)), triangles: plate.triangles };
  assert.equal(solidDefect(naive), 'inward-orientation');
  assert.equal(signedVolumeQ(naive).toNumber(), -2.5);
});

test('orientations are conjugated, not renamed', () => {
  const c = frameChange(SCENE, Z_UP_M), turnZ = rotationXYZ([0, 0, 90]);
  // A turn about scene Z becomes a turn about −Y in Z-up.
  assert.deepEqual(convertOrientation(turnZ, c).map((r) => r.map((x) => x + 0)), rotationXYZ([0, -90, 0]).map((r) => r.map((x) => x + 0)));
  const r = rng(4);
  for (let i = 0; i < 50; i++) {
    const R = rotationXYZ([between(r, -180, 180), between(r, -180, 180), between(r, -180, 180)]), p: P3 = [between(r, -5, 5), between(r, -5, 5), between(r, -5, 5)];
    near(transform(convertOrientation(R, c), convertPoint(p, c)), convertPoint(transform(R, p), c), 1e-12);
    assert.ok(Math.abs(determinant(R) - 1) < 1e-12);
  }
});

test('parent chains compose innermost first, and a dropped parent is far away', () => {
  const bar = placement([0, 5, 0], [0, 90, 0]), rig = placement([10, 0, 0], [0, 0, 0]), local: P3 = [2, 0, 0];
  // Yaw 90° takes +X to −Z.
  assert.deepEqual(placeThrough(local, [bar, rig]), [10, 5, -2]);
  assert.notDeepEqual(placeThrough(local, [rig, bar]), [10, 5, -2]);
  assert.deepEqual(place(local, rig), [12, 0, 0], 'without the bar');
});

test('mirrored placements reverse winding; the volume keeps its sign and size', () => {
  const m = boxMesh([0, 0, 0], [1, 2, 4]);
  for (const [scale, mirrored] of [[[-1, 1, 1], true], [[-1, -1, 1], false], [[-1, -1, -1], true], [[2, 2, 2], false], [[2, -2, 2], true]] as [P3, boolean][]) {
    const t = placement([3, 0, 0], [0, 90, 0], scale);
    assert.equal(mirrors(t), mirrored);
    const out = placeMesh(m, t);
    assert.equal(solidDefect(out), null);
    assert.equal(volumeQ(out).toNumber(), 8 * Math.abs(scale[0] * scale[1] * scale[2]));
  }
  assert.throws(() => placeMesh(m, placement([0, 0, 0], [0, 0, 0], [1, 0, 1])), code('MALFORMED_INPUT'));
});

test('angles beyond a turn, and non-finite angles', () => {
  assert.deepEqual(rotationXYZ([0, 450, 0]), rotationXYZ([0, 90, 0]));
  assert.deepEqual(rotationXYZ([0, -270, 0]), rotationXYZ([0, 90, 0]));
  assert.throws(() => rotationXYZ([0, NaN, 0]), code('NON_FINITE'));
});

test('box overlap: a shared face, edge or corner is contact, not volume', () => {
  const b = (x: number, y = 0, z = 0): Aabb => ({ min: [x, y, z], max: [x + 1, y + 1, z + 1] });
  assert.equal(aabbOverlap(b(0), b(0.5)).volume.toNumber(), 0.5);
  for (const o of [b(1), b(1, 1), b(1, 1, 1)]) assert.deepEqual([aabbOverlap(b(0), o).relation, aabbOverlap(b(0), o).volume.toNumber()], ['touch', 0]);
  assert.equal(aabbOverlap(b(0), b(1 + 2 ** -52)).relation, 'disjoint');
  assert.throws(() => aabbOverlap({ min: [1, 0, 0], max: [0, 1, 1] }, b(0)), code('MALFORMED_INPUT'));
  assert.deepEqual(aabbOf([[1, 5, -2], [-1, 2, 7]]), { min: [-1, 2, -2], max: [1, 5, 7] });
});

test('oriented boxes: separated although their bounding boxes overlap, and contact is inconclusive', () => {
  const a: Obb = { centre: [0, 0, 0], half: [2, 0.1, 0.1], rotation: rotationXYZ([0, 0, 45]) };
  const b: Obb = { ...a, centre: [1, -1, 0] };
  assert.equal(aabbOverlap(aabbOf(obbCorners(a)), aabbOf(obbCorners(b))).relation, 'overlap');
  const s = obbSeparation(a, b);
  assert.equal(s.relation, 'disjoint');
  assert.ok(Math.abs(s.gap - (Math.SQRT2 - 0.2)) < 1e-12);
  const unit = (x: number): Obb => ({ centre: [x, 0, 0], half: [0.5, 0.5, 0.5], rotation: rotationXYZ([0, 0, 0]) });
  assert.equal(obbSeparation(unit(0), unit(1)).relation, 'inconclusive');
  assert.equal(obbSeparation(unit(0), unit(0.999)).relation, 'overlap');
  // Edge against edge: only a cross-product axis separates these.
  const p: Obb = { centre: [0, 0, 0], half: [3, 0.5, 0.5], rotation: rotationXYZ([45, 0, 0]) }, q: Obb = { centre: [0, 0, 1.45], half: [0.5, 3, 0.5], rotation: rotationXYZ([0, 45, 0]) };
  const e = obbSeparation(p, q);
  assert.equal(e.relation, 'disjoint');
  assert.ok(Math.abs(e.gap - (1.45 - Math.SQRT2)) < 1e-12);
});

test('oriented separation is invariant under a rigid motion', () => {
  const r = rng(5);
  for (let i = 0; i < 60; i++) {
    const box = (): Obb => ({ centre: [between(r, -2, 2), between(r, -2, 2), between(r, -2, 2)], half: [between(r, 0.2, 1), between(r, 0.2, 1), between(r, 0.2, 1)], rotation: rotationXYZ([between(r, 0, 360), between(r, 0, 360), between(r, 0, 360)]) });
    const a = box(), b = box(), M = rotationXYZ([between(r, 0, 360), 20, 70]);
    const moved = (o: Obb): Obb => ({ half: o.half, centre: transform(M, o.centre).map((x) => x + 7) as unknown as P3, rotation: [0, 1, 2].map((i) => [0, 1, 2].map((j) => [0, 1, 2].reduce((n, k) => n + M[i as 0][k as 0] * o.rotation[k as 0][j as 0], 0))) as never });
    assert.ok(Math.abs(obbSeparation(a, b).gap - obbSeparation(moved(a), moved(b)).gap) < 1e-10);
  }
});

test('swept collision sees a thin wall that both end positions miss', () => {
  const mover: Aabb = { min: [0, 0, 0], max: [1, 1, 1] }, wall: Aabb = { min: [5, -1, -1], max: [5.001, 2, 2] };
  assert.equal(aabbOverlap(mover, wall).relation, 'disjoint');
  assert.equal(aabbOverlap({ min: [10, 0, 0], max: [11, 1, 1] }, wall).relation, 'disjoint');
  // The leading face starts at x = 1 and meets the wall after 4 m of 10.
  const hit = sweptAabb(mover, [10, 0, 0], wall)!;
  assert.deepEqual([hit.t.toString(), hit.grazing], ['2/5', false]);
  assert.equal(sweptAabb(mover, [3.999, 0, 0], wall), null, 'stops 1 mm short');
  assert.equal(sweptAabb(mover, [4, 0, 0], wall)!.grazing, true, 'stops in contact');
  assert.equal(sweptAabb(mover, [-10, 0, 0], wall), null, 'moves away');
});

test('swept collision: sliding along a face is grazing, starting inside is immediate', () => {
  const mover: Aabb = { min: [0, 0, 0], max: [1, 1, 1] }, block: Aabb = { min: [5, 1, 0], max: [6, 2, 1] };
  assert.deepEqual([sweptAabb(mover, [10, 0, 0], block)!.grazing, sweptAabb(mover, [10, 0.001, 0], block)!.grazing], [true, false]);
  assert.equal(sweptAabb(mover, [10, 10, 10], { min: [0.5, 0.5, 0.5], max: [2, 2, 2] })!.t.toNumber(), 0);
  // A diagonal pass that clears the corner, though the swept bounding box covers it.
  assert.equal(sweptAabb(mover, [10, 10, 0], { min: [8, 0, 0], max: [9, 1, 1] }), null);
});

// --- acceleration structures ---

/** A sweep list on x: small, correct, and enough to exercise the checks. */
function sweepList(m: Mesh): Accelerator {
  const rows = m.triangles.map((t, f) => ({ f, b: aabbOf(t.map((i) => m.vertices[i]!)) })).sort((a, b) => a.b.min[0] - b.b.min[0]);
  return { name: 'sweep list', builtFrom: meshDigest(m), candidates: (q) => rows.filter((r) => r.b.min[0] <= q.max[0] && r.b.max[0] >= q.min[0]).map((r) => r.f) };
}
test('a correct accelerator passes; pruning may add faces but never lose one', () => {
  const m = plateWithOpening(4, 3, 0.25, { x0: 1, y0: 0.5, x1: 2, y1: 2.5 }), r = rng(6), queries: Aabb[] = Array.from({ length: 200 }, () => {
    const p: P3 = [between(r, -1, 4), between(r, -1, 3), between(r, -0.5, 0.3)];
    return { min: p, max: [p[0] + r(), p[1] + r(), p[2] + r()] };
  });
  const report = verifyAccelerator(sweepList(m), m, queries);
  assert.equal(report.status, 'pass');
  assert.ok(report.status === 'pass' && report.brute > 0 && report.extras > 0);
  const lossy: Accelerator = { ...sweepList(m), candidates: (q) => sweepList(m).candidates(q).filter((f) => f !== 5) };
  assert.equal((verifyAccelerator(lossy, m, queries) as { reason: string }).reason, 'MISSED_FACE');
  assert.equal((verifyAccelerator({ ...sweepList(m), candidates: () => [999] }, m, queries) as { reason: string }).reason, 'UNKNOWN_FACE');
});

test('a stale accelerator is refused even when its answers happen to match', () => {
  const before = unitCube(), list = sweepList(before);
  const moved: Mesh = { ...before, vertices: before.vertices.map((v) => [v[0], v[1], v[2] + 1e-9]) };
  const q: Aabb[] = [{ min: [-9, -9, -9], max: [9, 9, 9] }];
  assert.equal(verifyAccelerator(list, before, q).status, 'pass');
  assert.equal((verifyAccelerator(list, moved, q) as { reason: string }).reason, 'STALE');
  assert.equal((verifyAccelerator({ ...list, builtFrom: null }, before, q) as { reason: string }).reason, 'NO_DIGEST');
  // Same positions, one face flipped: also a different mesh.
  assert.equal((verifyAccelerator(list, { ...before, triangles: before.triangles.map((t, i) => (i ? t : [t[0], t[2], t[1]] as const)) }, q) as { reason: string }).reason, 'STALE');
});
