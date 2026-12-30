// The three routed questions that are no mesh: layouts and boxes in Rust, and the order of edits in Python.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { boxesMeet, type BoxAsk } from '../../src/native-operations/boxes.ts';
import { layoutConfirm, type LayoutCheck } from '../../src/native-operations/layout.ts';
import { type PlanAsk, plannerDigest, plannerRank, plannerSpec } from '../../src/native-operations/planner.ts';
import { nativeSpec } from '../../src/native/program.ts';
import { type Entry, NativeRoute, type Operation, type Setting } from '../../src/native/route.ts';
import { idOf } from '../../src/spatial/alternatives/check.ts';
import type { Move, Problem } from '../../src/spatial/alternatives/contract.ts';
import type { P2, P3 } from '../../src/spatial/geometry/exact.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const program = ['release', 'debug'].map((p) => `${root}native/target/${p}/sceno-native`).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find(existsSync), noPython = python ? false : 'no python3 on this machine';
const open: NativeRoute[] = [], caller = { accountId: 'a', projectId: 'project-1' };
after(() => Promise.all(open.map((r) => r.close())));
const shadow = (o: { capability: { name: string } }): Setting => ({ capability: o.capability.name, version: 1, stage: 'shadow', approval: null, blockedBy: null });

const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const solid = (id: string, outline: P2[], locked = false) => ({ id, role: 'object' as const, outline, base: 0, top: 1, opaque: true, locked });
const problem = { scene: { schema: 'sceno.model.route-scene/v1', id: 'gallery', revision: 7, units: 'm', scaleSource: 'authored', rooms: [{ id: 'room', outline: rect(0, 0, 10, 8) }], portals: [], routes: [], solids: [solid('column', rect(4, 3, 5, 4), true), solid('plinth', rect(1, 1, 2, 2))] },
  revision: 7, freedoms: [{ object: 'plinth', zone: rect(0, 0, 10, 8), maxMoveM: 6 }], limits: [{ id: 'gap', kind: 'separation', objects: ['column', 'plinth'], minM: 1 }], goals: [{ id: 'still', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: 10 } as unknown as Problem;
const chosen = (...by: P2[]) => by.map((b) => { const moves: Move[] = [{ object: 'plinth', by: b }]; return { id: idOf(moves), moves }; });

async function both<I, O>(op: Operation<I, O>, spec: ReturnType<typeof nativeSpec>, digest: string, inputs: readonly I[], digestOf?: () => string): Promise<{ answers: O[]; log: Entry[]; r: NativeRoute }> {
  const log: Entry[] = [], r = new NativeRoute({ settings: [shadow(op)], spec, programSha256: digest, log: (e) => log.push(e), ...(digestOf ? { digestOf } : {}) }), answers: O[] = [];
  open.push(r);
  for (const i of inputs) { answers.push(await r.ask(op, i, caller)); await r.idle(); }
  return { answers, log, r };
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

test('Rust and TypeScript say the same about chosen layouts, and a changed move has no answer', { skip }, async () => {
  // By hand: the plinth is 1 m wide at x 1 to 2, the column stands at x 4 to 5, and both cover z 3 to 4 after the move.
  const of = (...by: P2[]): LayoutCheck => ({ problem, chosen: chosen(...by) }), ghost = [{ object: 'ghost', by: [1, 0] as P2 }];
  const cases = [of([0.5, 2]), of([0.5, 2], [1, 2]), of([1.5, 2]), of([0.5, 2], [2.5, 2]), of([6, 5]), { problem, chosen: [{ id: idOf(ghost), moves: ghost }] }];
  const { answers, log } = await both(layoutConfirm, nativeSpec(program!, root, ['layout.confirm']), sha(program!), cases);
  assert.deepEqual(answers.map((a) => a.kept), [true, true, false, false, false, false]);
  assert.deepEqual(log.map((e) => [e.outcome, e.code]), cases.map(() => ['same', null]));
  const [good] = chosen([0.5, 2]);
  assert.throws(() => layoutConfirm.check({ problem, chosen: [{ ...good!, moves: [{ object: 'plinth', by: [2.5, 2] }] }] }), { code: 'NOT_FOUND' });
  assert.throws(() => layoutConfirm.check({ problem: { ...problem, revision: 6 }, chosen: [good!] }), { code: 'STALE' });
  assert.throws(() => layoutConfirm.check({ problem: { ...problem, scene: { ...problem.scene, units: null } } as Problem, chosen: [good!] }), { code: 'CANNOT_MEASURE' });
});

test('Rust and TypeScript find the same boxes', { skip }, async () => {
  let seed = 7;
  const n = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % 12; };
  const box = () => { const min = [n(), n(), n()]; return { min: min as unknown as P3, max: min.map((x) => x + 1 + (n() % 3)) as unknown as P3 }; };
  const asked: BoxAsk = { boxes: Array.from({ length: 200 }, box), asked: Array.from({ length: 60 }, box) };
  const small: BoxAsk = { boxes: [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [1, 0, 0], max: [2, 1, 1] }, { min: [5, 5, 5], max: [6, 6, 6] }], asked: [{ min: [0.5, 0.5, 0.5], max: [1, 1, 1] }] };
  const { answers, log } = await both(boxesMeet, nativeSpec(program!, root, ['boxes.ask']), sha(program!), [small, asked]);
  assert.deepEqual(answers[0], [[{ item: 0, touching: false }, { item: 1, touching: true }]]);
  assert.ok(answers[1]!.flat().filter((h) => h.touching).length > 20 && answers[1]!.flat().filter((h) => !h.touching).length > 20);
  assert.deepEqual(log.map((e) => e.outcome), ['same', 'same']);
  assert.throws(() => boxesMeet.check({ boxes: [{ min: [1, 0, 0], max: [0, 1, 1] }], asked: [] }), { code: 'MALFORMED_INPUT' });
});

const rows = (JSON.parse(readFileSync(`${root}contracts/ml/scene-cue/fixture.v2.json`, 'utf8')) as { rows: { sample: PlanAsk['sample']; labels: { candidates: Record<string, { feasible: boolean }> } }[] }).rows;
const bundle = JSON.parse(readFileSync(`${root}contracts/scene/context-case.v1.json`, 'utf8')) as NonNullable<PlanAsk['context']>['bundle'];

test('the Python planner orders only edits that the labels call valid, and loses none', { skip: noPython }, async () => {
  const digest = plannerDigest(python!, root), asks: PlanAsk[] = rows.map(({ sample }, i) => (i ? { sample } : { sample, context: { bundle, epoch: 4, nowMs: 2000 } }));
  const seen: ReturnType<typeof plannerRank.read>[] = [], watched: typeof plannerRank = { ...plannerRank, read: (reply, q) => { const a = plannerRank.read(reply, q); seen.push(a); return a; } };
  const { answers, log } = await both(watched, plannerSpec(python!, root), digest, asks, () => plannerDigest(python!, root));
  assert.deepEqual(log.map((e) => [e.outcome, e.code]), rows.map(() => ['same', null]));
  assert.ok(answers.every((a) => a.decision === 'as given'), 'the order of the planner reaches nobody');
  assert.equal(seen[0]!.contextDigest, bundle.digest);
  rows.forEach(({ labels }, i) => { assert.deepEqual([...seen[i]!.order].sort(), seen[i]!.decision === 'rank' ? Object.keys(labels.candidates).filter((c) => labels.candidates[c]!.feasible).sort() : [], `row ${i}`); });
  assert.ok(seen.some((a) => a.order.length > 1) && seen.some((a) => a.decision === 'abstain'));
});

test('a context that is old, foreign or changed stops the planner', { skip: noPython }, async () => {
  const { sample } = rows[0]!, context = { bundle, epoch: 4, nowMs: 2000 }, digest = plannerDigest(python!, root);
  const code = async (c: NonNullable<PlanAsk['context']>, who = caller): Promise<string | null> => {
    const log: Entry[] = [], r = new NativeRoute({ settings: [shadow(plannerRank)], spec: plannerSpec(python!, root), programSha256: digest, digestOf: () => digest, log: (e) => log.push(e) });
    open.push(r);
    await r.ask(plannerRank, { sample, context: c }, who); await r.idle();
    return log[0]!.code;
  };
  assert.deepEqual(await Promise.all([code({ ...context, epoch: 5 }), code({ ...context, nowMs: 60_000 }), code({ ...context, bundle: { ...bundle, scene: { ...bundle.scene, revision: 4 } } }), code(context, { accountId: 'a', projectId: 'another' })]),
    ['CONTEXT_SCOPE', 'CONTEXT_EXPIRED', 'CONTEXT_DIGEST', 'CONTEXT_SCOPE']);
});

test('one changed source file of the planner is another program', { skip: noPython }, () => {
  const copy = mkdtempSync(join(tmpdir(), 'sceno-planner-'));
  try {
    cpSync(`${root}ml/src/scenographist_ml`, join(copy, 'ml/src/scenographist_ml'), { recursive: true, filter: (p) => !p.endsWith('__pycache__') });
    assert.equal(plannerDigest(python!, copy), plannerDigest(python!, root));
    writeFileSync(join(copy, 'ml/src/scenographist_ml/planner/baseline.py'), '\n', { flag: 'a' });
    assert.notEqual(plannerDigest(python!, copy), plannerDigest(python!, root));
  } finally { rmSync(copy, { recursive: true }); }
});
