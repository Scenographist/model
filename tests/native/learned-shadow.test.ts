// Learned weights next to the planner. The production process has no authority
// and refuses. A made-up one with weights written by hand shows the whole path
// over the real channel, and what it says is marked as a fixture.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../src/core/digest.ts';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { type Agreement, learnedShadow, learnedShadowSpec, type ShadowAsk } from '../../src/native-operations/learned-shadow.ts';
import { type PlanAsk, plannerDigest, plannerRank, plannerSpec } from '../../src/native-operations/planner.ts';
import type { RankReceipt } from '../../src/native-operations/rank-receipt.ts';
import { type Entry, NativeRoute, type Setting } from '../../src/native/route.ts';
import type { NativeWorker, Reply, WorkerSpec } from '../../src/native/worker.ts';
import { promote } from '../../src/testing/stage-decisions.ts';

installNetworkGuard('local-only', { relax: true });
const root = fileURLToPath(new URL('../../', import.meta.url)), python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find(existsSync), noPython = python ? false : 'no python3 on this machine';
const torch = process.env['SCENO_ML_PYTHON'], noTorch = torch ? false : 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock';
const rows = (JSON.parse(readFileSync(`${root}contracts/ml/scene-cue/fixture.v2.json`, 'utf8')) as { rows: { sample: PlanAsk['sample']; labels: { expected: string } }[] }).rows;
const sample = rows.find((r) => r.labels.expected === 'rank' && r.sample.candidates.length > 3)!.sample, ask: ShadowAsk = { sample, current: sample.sceneRevision };
const caller = { accountId: 'a', projectId: 'project-1' }, nothing = (): void => undefined, open: NativeRoute[] = [];
after(() => Promise.all(open.map((r) => r.close())));
const setting = (stage: Setting['stage'], capability = 'planner.learned-shadow'): Setting => ({ capability, version: 1, stage, approval: null, blockedBy: null });
// The first question also waits for PyTorch and the weights.
const budget = { maxWallMs: 60_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 24 };
function route(spec: WorkerSpec, stage: Setting = setting('shadow')): { r: NativeRoute; log: Entry[]; asked: (q?: ShadowAsk) => Promise<string>; receipts: [RankReceipt, Agreement][] } {
  const log: Entry[] = [], receipts: [RankReceipt, Agreement][] = [], r = new NativeRoute({ settings: [stage], spec, programSha256: 'a'.repeat(64), digestOf: () => 'a'.repeat(64), log: (e) => log.push(e), budget });
  open.push(r);
  return { r, log, receipts, asked: async (q = ask) => {
    const answer = await r.ask(learnedShadow((receipt, agreement) => receipts.push([receipt, agreement])), q, caller);
    assert.equal(answer.decision, 'as given', 'nothing learned reaches the caller');
    await r.idle();
    const e = log.at(-1)!;
    return `${e.stage} ${e.outcome} ${e.code}`;
  } };
}

test('without a reviewed authority the real process refuses, and three refusals switch it off', { skip: noPython }, async () => {
  const { r, asked, receipts } = route(learnedShadowSpec(python!, root, { checkpoint: '/nowhere', grant: '/nowhere' }));
  for (let i = 0; i < 3; i++) assert.equal(await asked(), 'shadow failed SHADOW_NOT_AUTHORIZED');
  assert.match(r.tripped('planner.learned-shadow')!, /3 failures/);
  assert.deepEqual(receipts, []);
});

test('no approval makes it more than shadow, and nothing in the repository starts it', async () => {
  const program = { sha256: 'a'.repeat(64) }, approval = { by: 'a person in a test', at: '2026-12-28', programSha256: program.sha256, receiptSha256: 'c'.repeat(64), percent: 100 };
  const spec = learnedShadowSpec('/usr/bin/python3', root), made = promote({ settings: [{ ...setting('active'), approval }], spec, programSha256: program.sha256 }), log: Entry[] = [];
  const start = (): Promise<NativeWorker> => Promise.resolve({ problem: null, ask: () => Promise.resolve({ response: { status: 'completed', error: null } }), close: () => Promise.resolve() } as unknown as NativeWorker);
  const r = new NativeRoute({ settings: made.settings, eligibility: made.eligibility, trips: made.trips, spec, programSha256: program.sha256, digestOf: () => program.sha256, log: (e) => log.push(e), start });
  const op = { ...learnedShadow(nothing), read: () => ({ decision: 'rank' as const, reason: null, order: sample.candidates.map((c) => c.id).reverse(), refused: [], unanswered: [], contextDigest: null }) };
  assert.equal(r.standing(op.capability).stage, 'active', 'everything that an approval needs is there');
  assert.equal((await r.ask(op, ask, caller)).decision, 'as given');
  await r.idle();
  assert.deepEqual(log.map((e) => [e.stage, e.answeredBy, e.outcome]), [['shadow', 'present', 'same']]);
  const { shadowOnly: _, ...without } = op;
  assert.equal((await r.ask(without, ask, caller)).decision, 'rank', 'only that one word holds it back');
  await r.close();
  assert.ok(!readFileSync(`${root}contracts/native-compute/stages.v1.json`, 'utf8').includes('learned-shadow'), 'a capability that is not listed is off');
});

/** What the planner said once, and one change of it. */
async function planner(): Promise<Reply> {
  let kept: Reply | null = null;
  const r = new NativeRoute({ settings: [setting('shadow', 'planner.rank')], spec: plannerSpec(python!, root), programSha256: 'a'.repeat(64), digestOf: () => 'a'.repeat(64), log: nothing });
  await r.ask({ ...plannerRank, read: (reply, q) => { kept = reply; return plannerRank.read(reply, q); } }, { sample }, caller);
  await r.idle();
  await r.close();
  return kept!;
}
test('an answer whose label is not the scorer that ran is refused', { skip: noPython }, async () => {
  const reply = await planner(), told = JSON.parse(reply.response.output!.text) as { response: Record<string, unknown> & { scorer: { id: string } }; receipt: Record<string, unknown> };
  assert.equal(plannerRank.read(reply, { sample }).decision, 'rank');
  const say = (edit: (t: typeof told) => void): Reply => { const t = structuredClone(told); edit(t); return { ...reply, response: { ...reply.response, output: { ...reply.response.output!, text: JSON.stringify(t) } } }; };
  const both = (id: string, learned = false) => (t: typeof told): void => { t.response.scorer = { id, learned } as never; t.receipt['scorer'] = { id, learned }; t.receipt['responseSha256'] = digestJson(t.response); };
  assert.equal(plannerRank.read(say(both('wishes/2')), { sample }).decision, 'rank');
  for (const [name, edit, message] of [
    ['the old label', both('wishes/1'), /scorer/], ['learned', both('wishes/2', true), /learned/], ['only the answer', (t) => { t.response.scorer.id = 'wishes/1'; }, /another answer/],
    ['no receipt', (t) => { delete (t as { receipt?: unknown }).receipt; }, /what ran/], ['other source', (t) => { t.receipt['source'] = { sha256: '0'.repeat(64), revision: null }; }, /another process/],
    ['other edits', (t) => { t.receipt['candidates'] = { count: sample.candidates.length, sha256: '0'.repeat(64) }; }, /other edits/], ['weights', (t) => { t.receipt['model'] = {}; }, /model/], ['more', (t) => { t.receipt['note'] = 1; }, /what ran/],
  ] as [string, (t: typeof told) => void, RegExp][]) assert.throws(() => plannerRank.read(say(edit), { sample }), message, name);
});

test('weights written by hand answer over the real channel, and a revoked grant ends them while they are warm', { skip: noPython || noTorch }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'sceno-shadow-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const real = learnedShadowSpec(torch!, `${root}ml`), fixture: WorkerSpec = { ...real, args: ['-s', '-B', '-m', 'tests.ranker.shadow_fixture', folder], env: { PYTHONPATH: `${root}ml/src`, SCENO_TEST_NODE: process.execPath }, evidence: ['fixture'],
    // It loads PyTorch: 4 s alone, and more while every other test runs. This test is not about how fast it starts.
    startMs: 30_000 };
  const { asked, receipts, r } = route(fixture);
  assert.equal(await asked(), 'shadow same null');
  assert.equal(await asked(), 'shadow same null');
  const [[one, agreement], [two]] = receipts as [[RankReceipt, Agreement], [RankReceipt, Agreement]];
  assert.deepEqual([one.evidence, one.mode, one.scorer.learned, one.candidates.sha256], ['fixture', 'shadow', true, digestJson(sample.candidates)]);
  assert.deepEqual(two, one, 'a warm answer is the same answer');
  assert.equal(typeof agreement.sameFirst, 'boolean');
  // The same words from a channel that calls itself something else, and an answer that wants to be shown.
  let reply: Reply | null = null;
  const op = learnedShadow(nothing);
  await r.ask({ ...op, read: (x, q) => { reply = x; return op.read(x, q); } }, ask, caller); await r.idle();
  const kept = reply as unknown as Reply, { output, evidence } = kept.response, say = (o: Partial<Reply['response']>): Reply => ({ ...kept, response: { ...kept.response, ...o } }), told = JSON.parse(output!.text) as Record<string, unknown>;
  assert.equal(op.read(kept, ask).decision, 'rank');
  assert.throws(() => op.read(say({ evidence: { ...evidence, kind: 'model' } }), ask), /another process/, 'a fixture is no evidence about a model');
  assert.throws(() => op.read(say({ output: { ...output!, text: JSON.stringify({ ...told, servesCaller: true }) } }), ask), /wants to be shown/);
  const receipt = told['receipt'] as RankReceipt;
  const learned = told['learned'] as { ranked: { score: number }[] };
  const changed = { ...learned, ranked: [{ ...learned.ranked[0], score: learned.ranked[0]!.score + 1 }, ...learned.ranked.slice(1)] };
  const wrong = { ...receipt, scorer: { ...receipt.scorer, id: 'foreign-ranker' }, model: { ...receipt.model!, id: 'foreign-ranker' } };
  let recorded = false;
  const checkReceipt = learnedShadow(() => { recorded = true; });
  assert.throws(() => checkReceipt.read(
    say({ output: { ...output!, text: JSON.stringify({ ...told, learned: changed }) } }), ask), /another answer/);
  assert.throws(() => checkReceipt.read(
    say({ output: { ...output!, text: JSON.stringify({ ...told, agreement: { ...agreement, sameFirst: !agreement.sameFirst } }) } }), ask), /shadow comparison/);
  assert.throws(() => checkReceipt.read(
    say({ output: { ...output!, text: JSON.stringify({ ...told, receipt: wrong }) } }), ask), /checkpoint scorer/);
  assert.equal(recorded, false);
  // Whoever owns the scene says that it moved on.
  assert.equal(await asked({ sample, current: { ...sample.sceneRevision, revision: sample.sceneRevision.revision + 1 } }), 'shadow failed STALE_REVISION');
  assert.equal(await asked(), 'shadow same null');
  writeFileSync(join(folder, 'revoked'), '');
  assert.equal(await asked(), 'shadow failed SHADOW_NOT_AUTHORIZED');
  assert.equal(receipts.length, 3, 'no receipt for what has no answer');
  await r.close();
  // The production side takes no fixture, even from a program that serves the same name.
  const strict = route({ ...fixture, evidence: ['model'] });
  rmSync(join(folder, 'revoked'));
  assert.match(await strict.asked(), /^shadow failed (?!null)/);
  assert.deepEqual(strict.receipts, []);
});

test('the planner answers the same with the comparison on, refused and switched off', { skip: noPython }, async () => {
  const before = await planner(), digest = plannerDigest(python!, root);
  const { r, asked } = route(learnedShadowSpec(python!, root));
  assert.equal(await asked(), 'shadow failed SHADOW_NOT_AUTHORIZED');
  const during = await planner();
  await r.switchOff('planner.learned-shadow', 'by hand');
  assert.equal((await r.ask(learnedShadow(nothing), ask, caller)).decision, 'as given');
  const later = await planner();
  for (const x of [during, later]) assert.equal(x.response.output!.text, before.response.output!.text);
  assert.equal(plannerDigest(python!, root), digest);
});
