// The questions of layout-corpus.v1.json, answered on paper, for the TypeScript reference and for every build of sceno-native that is there (#24, #230).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames, text } from '../../scripts/native-client.ts';
import { findAlternatives, type Limit, type Problem } from '../../src/spatial/alternatives/index.ts';
import type { NativeResult } from '../../src/spatial/alternatives/native.ts';
import type { P2 } from '../../src/spatial/geometry/exact.ts';
import { assess, score, type Answer, type Judged, type Solid } from '../../src/spatial/routes/index.ts';
import { body, door, pair, rect, solid } from '../spatial/routes/support.ts';

type Want = 'yes' | 'no' | readonly ['unknown', string, string];
interface Case { readonly id: string; readonly problem: Problem }
interface Claims extends Case { readonly expect: { readonly refused?: true; readonly status?: string } & Readonly<Record<string, Want>> }
interface Layouts extends Case { readonly expect: { readonly status: string; readonly feasible: number; readonly best?: number; readonly moves?: readonly (readonly [string, number, number])[][]; readonly conflicts?: readonly [string, readonly string[]][] } }
const corpus = JSON.parse(readFileSync(new URL('../../contracts/native-compute/fixtures/layout-corpus.v1.json', import.meta.url), 'utf8')) as { claims: readonly Claims[]; layouts: readonly Layouts[] };
type Found = Extract<NativeResult, { unchanged: unknown }>;
const programs = ['debug', 'release'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).filter(existsSync);
const skip = programs.length ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const solve = (program: string, ps: readonly Problem[]): (Found | string)[] => {
  const r = spawnSync(program, [], { input: Buffer.concat(ps.map((p, id) => frame({ what: 7, id, sections: [text(1, JSON.stringify(p))] }))), maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr.toString());
  return readFrames(r.stdout).map((a) => { const s = a.sections.get(1)!.bytes.toString(); return a.what ? s : JSON.parse(s) as Found; });
};
const CLAIM = { passage: 'clearance', route: 'clearance', visible: 'visibility' } as const;
const plain = (w: Want): Answer => (typeof w === 'string' ? w : 'unknown');
/** Errors of each kind for each claim. Nothing may be wrong or missed. */
const judge = (rows: readonly Judged[]) => assert.deepEqual(score(rows), {
  clearance: { falsePositive: 0, falseNegative: 0, truePositive: 10, trueNegative: 14, otherWrong: 0, missed: 0, rightlyUnknown: 8 },
  visibility: { falsePositive: 0, falseNegative: 0, truePositive: 8, trueNegative: 3, otherWrong: 0, missed: 0, rightlyUnknown: 5 },
});

test('the reference gives each claim the answer and the reason that paper gives', () => {
  const rows: Judged[] = [];
  for (const { id, problem: p, expect } of corpus.claims) {
    const ask = (l: Limit) => assess(p.scene, { revision: p.revision, ...(l.kind === 'passage' ? { travel: { from: l.from, to: l.to, footprint: l.footprint } } : l.kind === 'route' ? { travel: { routeId: l.routeId, footprint: l.footprint } } : l.kind === 'visible' ? { sight: { eye: l.eye, target: l.target } } : {}) }).claims.at(-1)!;
    if (expect.refused) { assert.throws(() => findAlternatives(p), /MALFORMED|NON_FINITE/, id); continue; }
    if (expect.status) { assert.equal(findAlternatives(p).status, expect.status, id); for (const l of p.limits) assert.equal(ask(l).answer, 'unknown', id); continue; }
    for (const l of p.limits) {
      const want = expect[l.id]!, got = ask(l);
      assert.equal(got.answer, plain(want), `${id} ${l.id}: ${JSON.stringify(got)}`);
      if (typeof want !== 'string') assert.ok(got.unknowns.some((u) => u.code === want[1] && u.subject === want[2]), `${id} ${l.id}: ${JSON.stringify(got.unknowns)}`);
      rows.push({ claim: got.claim, expected: plain(want), answered: got.answer });
    }
  }
  judge(rows);
});

test('the native programs give the same answers', { skip }, () => {
  for (const program of programs) {
    const rows: Judged[] = [];
    solve(program, corpus.claims.map((c) => c.problem)).forEach((got, i) => {
      const { id, problem: p, expect } = corpus.claims[i]!;
      if (expect.refused) { assert.equal(got, 'MALFORMED_INPUT', id); return; }
      assert.ok(typeof got !== 'string', `${id}: ${String(got)}`);
      if (expect.status) { assert.equal(got.status, expect.status, id); return; }
      for (const l of p.limits) rows.push({ claim: CLAIM[l.kind as keyof typeof CLAIM], expected: plain(expect[l.id]!), answered: got.unchanged.failures.find((f) => f.limit === l.id)?.answer ?? 'yes' });
    });
    judge(rows);
  }
});

test('the reference permits the same layouts, whatever the order of the question', () => {
  const back = <T>(xs: readonly T[]) => [...xs].reverse();
  let compared = 0;
  // The reference tries at most 2,000 layouts.
  for (const { id, problem: p, expect } of corpus.layouts.filter((c) => c.problem.budget <= 2000)) {
    const turned: Problem = { ...p, scene: { ...p.scene, solids: back(p.scene.solids) }, limits: back(p.limits).map((l) => (l.kind === 'separation' ? { ...l, objects: [l.objects[1], l.objects[0]] } : l)), goals: back(p.goals), freedoms: back(p.freedoms) };
    const [a, b] = [findAlternatives(p), findAlternatives(turned)];
    for (const r of [a, b]) {
      assert.equal(r.status, expect.status, id);
      if (r.effort) assert.equal(r.effort.baseline.feasible, expect.feasible, id);
      if (expect.best !== undefined) assert.equal(r.effort!.baseline.bestLoss, expect.best, id);
      const flat = (xs: readonly (readonly (readonly unknown[])[])[]) => xs.map((x) => JSON.stringify([...x].sort())).sort();
      if (expect.moves) assert.deepEqual(flat(r.alternatives.map((x) => x.moves.map((m) => [m.object, ...m.by]))), flat(expect.moves), id);
      else assert.deepEqual(r.conflicts.map((c) => [c.limit, c.ids]), expect.conflicts, id);
    }
    assert.deepEqual(a.alternatives.map((x) => x.id), b.alternatives.map((x) => x.id), id);
    compared++;
  }
  assert.equal(compared, 8);
});

test('a no beside a door that nobody measured is a no of the exact reference too', { skip }, () => {
  let seed = 24;
  const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; }, at = (lo: number, hi: number) => Math.round((lo + random() * (hi - lo)) * 10) / 10;
  const ps = Array.from({ length: 150 }, (_, i): Problem => {
    // Something long in one of the rooms, often from wall to wall, and walls beside the door.
    const x = at(4.2, 6), top = random() < 0.5 ? 0 : at(0, 0.9), end = random() < 0.5 ? 4 : at(3.1, 4), role = () => (random() < 0.3 ? 'wall' as const : 'object' as const);
    const solids: Solid[] = [solid('long', rect(x, top, x + 0.2, end), { role: role() }), solid('w', rect(3.9, 0, 4.1, at(0.5, 1.9)), { role: 'wall' }), solid('any', rect(at(0.2, 3), at(0.2, 3), 3.4, 3.4), { role: role(), base: random() < 0.2 ? null : 0 })];
    const from: P2 = [0.6, at(0.6, 3.4)], to: P2 = [7.4, at(0.6, 3.4)];
    const scene = pair({ solids, portals: [door(at(0.4, 2), { provenance: 'unknown' })], routes: [{ id: 'r', name: 'r', points: [from, to] }] });
    return { scene, revision: 3, freedoms: [], outputs: {}, seed: i, budget: 1, goals: [{ id: 'keep', kind: 'movement', weight: 1, scale: 1 }], limits: [{ id: 'way', kind: 'passage', from, to, footprint: body({ diameterM: 0.6 }) }, { id: 'route', kind: 'route', routeId: 'r', footprint: body({ diameterM: 0.6 }) }] };
  });
  const count: Record<string, number> = {}, got = solve(programs.at(-1)!, ps);
  ps.forEach((p, i) => {
    const want = findAlternatives(p).unchanged!.failures, g = got[i]!;
    assert.ok(typeof g !== 'string');
    for (const { id } of p.limits) {
      const [n, r] = [g.unchanged.failures, want].map((fs) => fs.find((f) => f.limit === id)?.answer ?? 'yes'), k = `${id} ${n}/${r}`;
      count[k] = (count[k] ?? 0) + 1;
      assert.ok(n === r || (n === 'unknown' && r === 'no'), `question ${i}, ${id}: native ${n}, reference ${r}`);
    }
  });
  const n = (k: string) => count[k] ?? 0;
  assert.ok(n('way no/no') > 60 && n('way unknown/unknown') > 20 && n('way unknown/no') < n('way no/no') / 2 && n('route no/no') > 20, JSON.stringify(count));
});
