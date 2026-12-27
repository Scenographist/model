// The native box index (#223) against the exact TypeScript reference, through the real program.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Answer, callNative, type Section } from '../../src/native/program.ts';
import { aabbOverlap, sweptAabb, type Aabb } from '../../src/spatial/geometry/bounds.ts';
import { meshDigest, verifyAccelerator } from '../../src/spatial/geometry/acceleration.ts';
import { boxColumns, readFound, type BoxFound, type BoxQuestion } from '../../src/spatial/geometry/native-boxes.ts';
import { plateWithOpening } from '../../src/spatial/geometry/mesh.ts';
import type { P3 } from '../../src/spatial/geometry/exact.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const send = async (sections: readonly Section[]): Promise<Answer> => (await callNative(program!, [{ op: 'boxes.ask', sections }]))[0]!;
const ask = async (boxes: readonly Aabb[], questions: readonly BoxQuestion[], layers?: number[]): Promise<BoxFound[][]> => { const a = await send(boxColumns(boxes, questions, layers)); assert.equal(a.what, 0, a.sections.get(2)?.bytes.toString()); return readFound(a.sections); };

let seed = 223;
const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
const number = (i: number) => (i % 3 === 0 ? Math.floor(random() * 13) - 6 : i % 3 === 1 ? Math.floor(random() * 120) / 10 - 6 : random() * 12 - 6);
const box = (i: number): Aabb => { const a = [0, 1, 2].map(() => number(i)), s = [0, 1, 2].map(() => (random() < 0.2 ? 0 : Math.abs(number(i)) / 2)); return { min: a as unknown as P3, max: a.map((x, k) => x + s[k]!) as unknown as P3 }; };

test('moving boxes meet what the exact reference says, in its order', { skip }, async () => {
  seed = 223;
  let met = 0, grazed = 0;
  for (let i = 0; i < 45; i++) {
    const boxes = Array.from({ length: 40 }, () => box(i)), moving = Array.from({ length: 8 }, () => ({ box: box(i), motion: [0, 1, 2].map(() => (random() < 0.3 ? 0 : 2 * number(i))) as unknown as P3 }));
    const all = await ask(boxes, moving.map((m) => ({ ask: 'first', ...m, k: 100 })));
    moving.forEach((m, j) => {
      const want = boxes.map((b) => sweptAabb(m.box, m.motion, b));
      assert.deepEqual(all[j]!.map((f) => f.item).sort((a, b) => a - b), want.flatMap((w, n) => (w ? [n] : [])));
      for (const f of all[j]!) { const w = want[f.item]!, t = w.t.toNumber(); assert.ok(Math.abs(f.value - t) <= 3 * Number.EPSILON * t, `${f.value} ${t}`); assert.equal(f.touching, w.grazing); met++; grazed += Number(w.grazing); }
      all[j]!.forEach((f, n) => n && assert.ok(f.value > all[j]![n - 1]!.value || (f.value === all[j]![n - 1]!.value && f.item > all[j]![n - 1]!.item), JSON.stringify(all[j]!.slice(n - 1, n + 1))));
    });
  }
  assert.ok(met > 300 && grazed > 20, `${met} met, ${grazed} grazed`);
});

test('overlaps and layers are those of a loop with the reference', { skip }, async () => {
  seed = 223;
  const boxes = Array.from({ length: 300 }, (_, i) => box(i)), layers = boxes.map((_, i) => 1 << (i % 3)), asked = Array.from({ length: 100 }, (_, i) => box(i));
  const all = await ask(boxes, asked.map((b, i) => ({ ask: 'overlap', box: b, layers: 1 + (i % 7), except: i })), layers);
  asked.forEach((b, i) => assert.deepEqual(all[i]!.map((f) => [f.item, f.touching]), boxes.flatMap((x, n) => { const r = aabbOverlap(x, b).relation; return r === 'disjoint' || n === i || !(layers[n]! & (1 + (i % 7))) ? [] : [[n, r === 'touch']]; })));
});

test('it passes the check that this repository has for every accelerator', { skip }, async () => {
  seed = 223;
  const m = plateWithOpening(3, 2, 0.5, { x0: 1, y0: 0.5, x1: 2, y1: 1.5 }), of = (t: readonly number[]): Aabb => { const p = t.map((i) => m.vertices[i]!); return { min: [0, 1, 2].map((k) => Math.min(...p.map((x) => x[k as 0]))) as unknown as P3, max: [0, 1, 2].map((k) => Math.max(...p.map((x) => x[k as 0]))) as unknown as P3 }; };
  const faces = m.triangles.map(of), near = (x: P3): P3 => [x[0] / 4 + 1.5, x[1] / 4 + 1, x[2] / 4], queries = Array.from({ length: 90 }, (_, i) => { const b = box(i); return { min: near(b.min), max: near(b.max) }; });
  const found = await ask(faces, queries.map((b) => ({ ask: 'overlap', box: b })));
  const report = verifyAccelerator({ name: 'sceno-spatial', builtFrom: meshDigest(m), candidates: (b) => found[queries.indexOf(b)]!.map((f) => f.item) }, m, queries);
  assert.ok(report.status === 'pass' && report.brute > 40 && report.extras === 0, JSON.stringify(report));
});

test('a number that a column cannot hold is refused before it is sent', () => {
  const b: Aabb = { min: [0, 0, 0], max: [1, 1, 1] }, refused = (q: object, layers?: number[]) => assert.throws(() => boxColumns([b], [{ box: b, far: 1, k: 1, ...q } as BoxQuestion], layers), { code: 'native-question' }, JSON.stringify(q));
  for (const x of [2 ** 32, NaN, 0.5, -1, Infinity]) { for (const ask of ['nearest', 'first'] as const) refused({ ask, motion: [1, 0, 0], k: x }); refused({ ask: 'overlap', layers: x }); refused({ ask: 'overlap', except: x }); refused({ ask: 'overlap' }, [x]); }
  refused({ ask: 'overlap', except: 2 ** 32 - 1 }); // stands for "nothing"
});

test('damaged and impossible requests are refused', { skip }, async () => {
  const b: Aabb = { min: [0, 0, 0], max: [1, 1, 1] }, code = async (s: readonly Section[]) => (await send(s)).sections.get(1)!.bytes.toString();
  assert.equal(await code(boxColumns([{ min: [1, 0, 0], max: [0, 1, 1] }], [])), 'MALFORMED_INPUT');
  assert.equal(await code(boxColumns([b], [{ ask: 'first', box: b, motion: [NaN, 0, 0], k: 1 }])), 'NON_FINITE');
  assert.equal(await code(boxColumns([b], [{ ask: 'first', box: b, motion: [1e6, 0, 0], k: 1 }])), 'OUT_OF_BOUNDS');
  assert.equal(await code(boxColumns([b], [{ ask: 'nearest', box: b, k: 2 ** 31, far: 1 }])), 'LIMIT_EXCEEDED');
  assert.equal(await code(boxColumns([b], [{ ask: 'nearest', box: b, k: 1, far: -1 }])), 'MALFORMED_INPUT');
  assert.equal(await code(boxColumns([b], [], [1, 2])), 'MALFORMED_INPUT');
  for (const tag of [1, 2, 3, 4]) assert.equal(await code(boxColumns([b], [{ ask: 'overlap', box: b }]).map((s) => (s.tag === tag ? { ...s, data: s.kind === 'f64' ? Float64Array.of(1) : Uint32Array.of(1, 1, 1) } : s))), 'MALFORMED_INPUT');
});
