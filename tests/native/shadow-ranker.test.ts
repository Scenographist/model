// The learned ranker beside the present scorer over the real channel (#339). Nothing here was trained.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../src/core/digest.ts';
import { type PlanAsk, plannerDigest, plannerRank, plannerSpec } from '../../src/native-operations/planner.ts';
import { checkReceipt, type ShadowReceipt, shadowRank, shadowSpec } from '../../src/native-operations/shadow-ranker.ts';
import { type Entry, NativeRoute, type Operation } from '../../src/native/route.ts';
import type { WorkerSpec } from '../../src/native/worker.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find(existsSync), skip = python ? false : 'no python3 on this machine';
const samples = (JSON.parse(readFileSync(`${root}contracts/ml/scene-cue/fixture.v2.json`, 'utf8')) as { rows: { sample: PlanAsk['sample'] }[] }).rows.map((r) => r.sample);
const scope = { accountId: 'a', projectId: 'project-1' }, nowhere = { modelId: 'compact-set/1:000000000000', checkpoint: '/nowhere', grant: '/nowhere' };
const open: NativeRoute[] = [];
after(() => Promise.all(open.map((r) => r.close())));

async function ask(op: Operation<PlanAsk, ReturnType<typeof plannerRank.present>>, spec: WorkerSpec, caller = scope): Promise<{ log: Entry[]; read: string[] }> {
  const digest = plannerDigest(python!, root), log: Entry[] = [], read: string[] = [];
  const watched = { ...op, read: (...of: Parameters<typeof op.read>) => { const a = op.read(...of); read.push(JSON.stringify(a)); return a; } };
  const r = new NativeRoute({ settings: [{ capability: op.capability.name, version: 1, stage: 'shadow', approval: null, blockedBy: null }], spec, programSha256: digest, digestOf: () => digest, log: (e) => log.push(e) });
  open.push(r);
  for (const sample of samples) { assert.equal((await r.ask(watched, { sample }, caller)).decision, 'as given', 'neither order reaches anybody'); await r.idle(); }
  return { log, read };
}

test('without a permission the first run is blocked, and the answers are those of the present worker', { skip }, async () => {
  const kept: ShadowReceipt[] = [], op = shadowRank((r) => kept.push(r));
  const [plain, named, none] = await Promise.all([ask(plannerRank, plannerSpec(python!, root)), ask(op, shadowSpec(python!, root, scope, nowhere)), ask(shadowRank(() => undefined), shadowSpec(python!, root, scope))]);
  assert.deepEqual(named.read, plain.read);
  assert.deepEqual(none.read, plain.read);
  assert.ok(named.log.every((e) => e.outcome === 'same') && kept.length === samples.length);
  const asked = kept.filter((r) => r.learned.status !== 'not-asked');
  assert.ok(asked.length && asked.every((r) => r.learned.status === 'refused' && r.learned.code === 'SERVING_NOT_AUTHORIZED' && r.learned.order === null && r.servedBy === 'wishes/2'));
});

test('a formula in place of a ranker goes through the same process, and this side refuses it', { skip }, async () => {
  const kept: ShadowReceipt[] = [], spec: WorkerSpec = { ...shadowSpec(python!, root, scope), args: ['-s', '-B', `${root}ml/tests/ranker/arithmetic_worker.py`] };
  const refused = await ask(shadowRank((r) => kept.push(r)), spec);
  assert.deepEqual([kept.length, refused.read.length], [0, 0]);
  assert.ok(refused.log.every((e) => e.answeredBy === 'present' && e.outcome !== 'same'));
  // Even a route that was told to take its evidence gets no further than the reader.
  const told = await ask(shadowRank((r) => kept.push(r)), { ...spec, evidence: ['computed', 'fixture'] });
  assert.ok(kept.length === 0 && told.log.every((e) => e.outcome !== 'same'));
});

test('a receipt that is changed, foreign or half is no receipt', () => {
  const ids = ['x', 'y'], q = { sample: { candidates: [...ids, 'z'].map((id) => ({ id })), sceneRevision: { sceneId: 's', revision: 3, sha256: 'a'.repeat(64) } } }, h = 'b'.repeat(64);
  const answer = { decision: 'rank', reason: null, order: ids, refused: ['z'], unanswered: [], contextDigest: null } as const;
  const identity = { modelId: 'm', trainingGrant: 'g', grantEpoch: 1, manifestSha256: h, weightsSha256: h, scalerSha256: h, featuresSha256: h, recipeSha256: h, dataManifestSha256: h, trainingCodeSha256: h, runtimeBuildSha256: h, grantSha256: h };
  const learned = { status: 'scored', code: null, evidence: 'model', identity, order: ['y', 'x'], margin: 1, wallMs: 1 };
  const body = { schema: 'scenographist-model.shadow-score/v1', servedBy: 'wishes/2', releases: false, scene: { id: 's', baseRevision: 3, sha256: 'a'.repeat(64) }, candidatesSha256: digestJson(q.sample.candidates.slice(0, 2)), candidates: 2,
    present: { scorer: 'wishes/2', order: ids, margin: 1, wallMs: 1 }, learned, sameFirst: false };
  const seal = (b: Record<string, unknown>): unknown => ({ ...b, sha256: digestJson(b) }), check = (v: unknown): ShadowReceipt => checkReceipt(v, q, answer, 'wishes/2');
  assert.equal(check(seal(body)).learned.identity?.modelId, 'm');
  const silent = { ...learned, status: 'refused', code: 'GRANT_REVOKED', evidence: null, identity: null, order: null, margin: null };
  assert.equal(check(seal({ ...body, learned: silent, sameFirst: null })).learned.code, 'GRANT_REVOKED');
  const wrong: Record<string, unknown> = {
    'a changed byte': { ...(seal(body) as object), candidates: 3 }, 'released': seal({ ...body, releases: true }), 'served by the ranker': seal({ ...body, servedBy: 'm' }), 'another revision': seal({ ...body, scene: { ...body.scene, baseRevision: 4 } }),
    'other edits': seal({ ...body, candidatesSha256: h }), 'an old name of the scorer': seal({ ...body, present: { ...body.present, scorer: 'wishes/1' } }), 'a stand-in': seal({ ...body, learned: { ...learned, evidence: 'arithmetic-fixture' } }),
    'no scale': seal({ ...body, learned: { ...learned, identity: { ...identity, scalerSha256: '' } } }), 'no name': seal({ ...body, learned: { ...learned, identity: null } }), 'a refused edit': seal({ ...body, learned: { ...learned, order: ['z', 'x'] } }),
    'an order without a score': seal({ ...body, learned: { ...silent, order: ids }, sameFirst: null }), 'a refusal without a reason': seal({ ...body, learned: { ...silent, code: null }, sameFirst: null }), 'a wrong first place': seal({ ...body, sameFirst: true }),
  };
  for (const [name, value] of Object.entries(wrong)) assert.throws(() => check(value), Error, name);
});
