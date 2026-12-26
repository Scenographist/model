// What must stay the same, or grow by a known factor, when the input is moved,
// turned, scaled, mirrored or listed in another order. No expected value is needed,
// so these checks also reach inputs that nobody worked out by hand.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { LENGTH } from '../../../src/spatial/geometry/cases.ts';
import type { P2, P3 } from '../../../src/spatial/geometry/exact.ts';
import { boxMesh, plateWithOpening, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import type { Polygon } from '../../../src/spatial/geometry/polygon.ts';
import { productCandidate } from '../../../src/spatial/geometry/product.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { exactReference } from '../../../src/spatial/geometry/reference.ts';
import type { Operations, PlacedBox } from '../../../src/spatial/geometry/suite.ts';
import { between, rng, starPolygon } from './support.ts';

const SCALE = 4, ROUNDS = 40;
const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= LENGTH.abs + LENGTH.rel * Math.abs(b), `${what}: ${a} against ${b}`);
/** On a grid of 1/1024 every move below is exact, so a difference is never the test's own rounding. */
const grid = (x: number) => Math.round(x * 1024) / 1024;
const grid2 = (p: Polygon): Polygon => p.map(([x, y]) => [grid(x), grid(y)]);

type Move2 = readonly [name: string, move: (p: P2) => P2, scale: number];
const plan: readonly Move2[] = [
  ['moved', ([x, y]) => [x + 37, y - 12.5], 1],
  ['turned a quarter', ([x, y]) => [-y, x], 1],
  ['mirrored', ([x, y]) => [-x, y], 1],
  ['scaled', ([x, y]) => [x * SCALE, y * SCALE], SCALE],
];
type Move3 = readonly [name: string, move: (p: P3) => P3, scale: number];
const space: readonly Move3[] = [
  ['moved', ([x, y, z]) => [x + 37, y - 12.5, z + 3], 1],
  ['turned a quarter about y', ([x, y, z]) => [z, y, -x], 1],
  ['scaled', ([x, y, z]) => [x * SCALE, y * SCALE, z * SCALE], SCALE],
];
const moved = (m: Mesh, f: (p: P3) => P3): Mesh => ({ ...m, vertices: m.vertices.map(f) });
/** Vertices renumbered backwards and faces begun at another corner. The winding stays. */
const relisted = (m: Mesh): Mesh => { const last = m.vertices.length - 1; return { vertices: [...m.vertices].reverse(), triangles: m.triangles.map(([a, b, c]) => [last - b, last - c, last - a] as const) }; };

const relations: { [K in keyof Operations]: (ops: Operations, r: () => number) => void } = {
  'polygon.area': ({ 'polygon.area': f }, r) => {
    const p = grid2(starPolygon(r, 7, [0, 0], 3)), was = f(p);
    for (const [name, m, k] of plan) close(f(p.map(m)), was * k * k, name);
    close(f([...p].reverse()), was, 'other winding'); close(f([...p.slice(3), ...p.slice(0, 3)]), was, 'other first corner');
  },
  'polygon.valid': ({ 'polygon.valid': f }, r) => {
    const p = grid2(starPolygon(r, 7, [0, 0], 3)), crossed = [p[1]!, p[0]!, ...p.slice(2)];
    for (const q of [p, crossed]) for (const [name, m] of plan) assert.equal(f(q.map(m)), f(q), name);
  },
  'polygon.contains': ({ 'polygon.contains': f }, r) => {
    const p = grid2(starPolygon(r, 7, [0, 0], 3)), q: P2 = [grid(between(r, -3, 3)), grid(between(r, -3, 3))];
    for (const [name, m] of plan) { assert.equal(f(m(q), p.map(m)), f(q, p), name); assert.equal(f(m(p[2]!), p.map(m)), true, `${name}, a corner`); }
  },
  'polygon.intersects': ({ 'polygon.intersects': f }, r) => {
    const [a, b] = pair(r), was = f(a, b);
    for (const [name, m] of plan) assert.equal(f(a.map(m), b.map(m)), was, name);
    assert.equal(f(b, a), was, 'swapped');
  },
  'polygon.intersectionArea': ({ 'polygon.intersectionArea': f }, r) => {
    const [a, b] = pair(r), was = f(a, b);
    for (const [name, m, k] of plan) close(f(a.map(m), b.map(m)), was * k * k, name);
    close(f(b, a), was, 'swapped'); close(f(a, [...b].reverse()), was, 'other winding');
  },
  'polygon.distance': ({ 'polygon.distance': f }, r) => {
    const [a, b] = pair(r), was = f(a, b);
    for (const [name, m, k] of plan) close(f(a.map(m), b.map(m)), was * k, name);
    close(f(b, a), was, 'swapped');
  },
  'segment.relation': ({ 'segment.relation': f }, r) => {
    const at = (): P2 => [Math.floor(5 * r()), Math.floor(5 * r())], [a, b, c, d] = [at(), at(), at(), at()], was = f(a, b, c, d);
    for (const [name, m] of plan) assert.equal(f(m(a), m(b), m(c), m(d)), was, name);
    assert.equal(f(c, d, a, b), was, 'swapped'); assert.equal(f(b, a, c, d), was, 'reversed');
  },
  'path.clearance': ({ 'path.clearance': f }, r) => {
    const path = Array.from({ length: 3 }, (): P2 => [grid(between(r, -6, 6)), grid(between(r, -6, 6))]), things = pair(r), was = f(path, things);
    for (const [name, m, k] of plan) close(f(path.map(m), things.map((p) => p.map(m))), was * k, name);
    close(f([...path].reverse(), things), was, 'walked back'); assert.ok(f(path, [things[0]]) >= was, 'an obstacle more never adds room');
  },
  'rotation.apply': ({ 'rotation.apply': f }, r) => {
    const deg = angles(r), v = point(r), w = f(deg, v), length = Math.hypot(...v);
    close(Math.hypot(...w), length, 'length kept');
    f(deg, v.map((x) => x * SCALE) as unknown as P3).forEach((x, i) => close(x, w[i as 0]! * SCALE, 'scaled'));
    // One turn after another, X first, is the same turn.
    f([0, 0, deg[2]], f([0, deg[1], 0], f([deg[0], 0, 0], v))).forEach((x, i) => close(x, w[i as 0]!, 'in steps'));
    const u = point(r), t = f(deg, u); close(t.reduce((n, x, i) => n + x * w[i as 0]!, 0), u.reduce((n, x, i) => n + x * v[i as 0]!, 0), 'angles kept');
  },
  'box.aabb': ({ 'box.aabb': f }, r) => {
    const b = turned(r), was = f(b), by: P3 = [37, -12.5, 3], there = f({ ...b, centre: b.centre.map((x, i) => x + by[i as 0]!) as unknown as P3 });
    was.max.forEach((x, i) => close(there.max[i as 0]!, x + by[i as 0]!, 'moved'));
    const big = f({ ...b, centre: b.centre.map((x) => x * SCALE) as unknown as P3, size: b.size.map((x) => x * SCALE) as unknown as P3 });
    was.min.forEach((x, i) => close(big.min[i as 0]!, x * SCALE, 'scaled'));
    const half = f({ ...b, rotation: [b.rotation[0], b.rotation[1], b.rotation[2] + 360] }); was.max.forEach((x, i) => close(half.max[i as 0]!, x, 'one turn more'));
  },
  'aabb.overlapVolume': ({ 'aabb.overlapVolume': f }, r) => {
    const make = () => { const c = point(r); return { min: c, max: c.map((x) => x + 1 + Math.floor(3 * r())) as unknown as P3 }; }, a = make(), b = make(), was = f(a, b);
    const each = (b: { min: P3; max: P3 }, m: (p: P3) => P3) => { const p = m(b.min), q = m(b.max); return { min: p.map((x, i) => Math.min(x, q[i as 0]!)) as unknown as P3, max: p.map((x, i) => Math.max(x, q[i as 0]!)) as unknown as P3 }; };
    for (const [name, m, k] of space) close(f(each(a, m), each(b, m)), was * k ** 3, name);
    close(f(b, a), was, 'swapped');
  },
  'segment.boxEntry': ({ 'segment.boxEntry': f }, r) => {
    // The turn about Y comes after X and before Z, so the quarter turn is only a change of angle when Z is 0.
    const b0 = turned(r), b: PlacedBox = { ...b0, rotation: [b0.rotation[0], b0.rotation[1], 0] }, p = point(r), q = point(r), was = f(p, q, b);
    for (const [name, m, k] of space) {
      const there: PlacedBox = { centre: m(b.centre), size: b.size.map((x) => x * k) as unknown as P3, rotation: name.startsWith('turned') ? [b.rotation[0], b.rotation[1] + 90, 0] : b.rotation };
      close(f(m(p), m(q), there), was, name);
    }
    if (was > 0) close(f(p, [0, 1, 2].map((i) => p[i as 0]! + (q[i as 0]! - p[i as 0]!) / 2) as unknown as P3, b), was <= 0.5 ? was * 2 : -1, 'half as long');
  },
  'mesh.volume': ({ 'mesh.volume': f }, r) => {
    const m = solid(r), was = f(m);
    for (const [name, t, k] of space) close(f(moved(m, t)), was * k ** 3, name);
    close(f(relisted(m)), was, 'relisted');
    assert.throws(() => f(moved(m, ([x, y, z]) => [-x, y, z])), /inward/, 'a mirror turns the faces inwards');
  },
  'mesh.watertight': ({ 'mesh.watertight': f }, r) => {
    const whole = solid(r), open = { ...whole, triangles: whole.triangles.slice(1) };
    for (const [m, was] of [[whole, true], [open, false]] as const) { for (const [name, t] of space) assert.equal(f(moved(m, t)), was, name); assert.equal(f(relisted(m)), was, 'relisted'); }
  },
  'mesh.genus': ({ 'mesh.genus': f }, r) => {
    const m = solid(r), was = f(m);
    for (const [name, t] of space) assert.equal(f(moved(m, t)), was, name);
    assert.equal(f(relisted(m)), was, 'relisted'); assert.equal(f(moved(m, ([x, y, z]) => [-x, y, z])), was, 'mirrored');
  },
  'mesh.unionVolume': (ops, r) => {
    const a = solid(r), b = moved(solid(r), ([x, y, z]) => [x + 0.5, y + 0.25, z]), f = ops['mesh.unionVolume'], was = f(a, b);
    for (const [name, t, k] of space) close(f(moved(a, t), moved(b, t)), was * k ** 3, name);
    close(f(b, a), was, 'swapped'); close(was + ops['mesh.intersectionVolume'](a, b), ops['mesh.volume'](a) + ops['mesh.volume'](b), 'both parts');
  },
  'mesh.intersectionVolume': ({ 'mesh.intersectionVolume': f, 'mesh.volume': volume }, r) => {
    const a = solid(r), b = moved(solid(r), ([x, y, z]) => [x + 0.5, y + 0.25, z]), was = f(a, b);
    for (const [name, t, k] of space) close(f(moved(a, t), moved(b, t)), was * k ** 3, name);
    close(f(b, a), was, 'swapped'); close(f(a, a), volume(a), 'with itself');
  },
  'cylinder.volume': ({ 'cylinder.volume': f }, r) => {
    const radius = between(r, 0.1, 5), height = between(r, 0.1, 5), was = f(radius, height);
    close(f(radius, height * 2), was * 2, 'twice as tall'); close(f(radius * 2, height), was * 4, 'twice as wide'); close(f(radius * SCALE, height * SCALE), was * SCALE ** 3, 'scaled');
  },
  'polygon.offsetArea': ({ 'polygon.offsetArea': f }, r) => {
    const a = between(r, 1, 4), b = between(r, 1, 4), p: Polygon = grid2([[0, 0], [a, 0], [a, b], [0, b]]), by = grid(between(r, 0, 2)), was = f(p, by);
    for (const [name, m, k] of plan) close(f(p.map(m), by * k), was * k * k, name);
    close(f([...p].reverse(), by), was, 'other winding');
  },
  'frame.sceneToZUpMillimetres': ({ 'frame.sceneToZUpMillimetres': f }, r) => {
    const [a, b, c] = [point(r), point(r), point(r)], less = (p: P3, q: P3): P3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    close(Math.hypot(...less(f(a), f(b))), 1000 * Math.hypot(...less(a, b)), 'distances in millimetres');
    const box = (p: P3, q: P3, s: P3) => p[0] * (q[1] * s[2] - q[2] * s[1]) - p[1] * (q[0] * s[2] - q[2] * s[0]) + p[2] * (q[0] * s[1] - q[1] * s[0]);
    close(box(f(a), f(b), f(c)) / 1e9, box(a, b, c), 'not mirrored');
  },
};
const point = (r: () => number): P3 => [grid(between(r, -4, 4)), grid(between(r, -4, 4)), grid(between(r, -4, 4))];
const angles = (r: () => number): P3 => [between(r, -360, 360), between(r, -360, 360), between(r, -360, 360)];
const turned = (r: () => number): PlacedBox => ({ centre: point(r), size: [grid(between(r, 0.5, 4)), grid(between(r, 0.5, 4)), grid(between(r, 0.5, 4))], rotation: angles(r) });
const pair = (r: () => number): [Polygon, Polygon] => [grid2(starPolygon(r, 6, [0, 0], 3)), grid2(starPolygon(r, 5, [grid(between(r, -5, 5)), grid(between(r, -5, 5))], 2))];
/** A box or a plate with an opening. */
const solid = (r: () => number): Mesh => {
  const w = 3 + Math.floor(4 * r()) / 4, h = 3 + Math.floor(4 * r()) / 4;
  return r() < 0.5 ? boxMesh([0, 0, 0], [w, h, 1]) : plateWithOpening(w, h, 0.5, { x0: 1, y0: 1, x1: 2, y1: 1.5 });
};

const checkout = productFromEnvironment();
for (const [name, skip, load] of [
  ['the exact reference', false, () => exactReference],
  ['the pinned product', 'unavailable' in checkout ? `candidate not run: ${checkout.unavailable}` : false, () => productCandidate(checkout as ProductSource)],
] as const)
  describe(`${name} keeps its answers when the input is moved, turned, scaled or relisted`, { skip }, () => {
    for (const [seed, operation] of (Object.keys(relations) as (keyof Operations)[]).entries())
      test(operation, async (t) => {
        const ops = (await load()).operations as Operations;
        if (!ops[operation]) return t.skip('the product has no such operation');
        const r = rng(2300 + seed), slow = operation === 'mesh.unionVolume' || operation === 'mesh.intersectionVolume';
        for (let i = 0; i < (slow ? 4 : ROUNDS); i++) relations[operation](ops, r);
      });
  });
