// Works on the recorded comparison (contracts/evaluation/request-routing/report.f8e349a0.json), so it needs neither the
// product nor Python. scripts/compare-request-routing.mjs --verify runs both readers again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestJson } from '../../../src/core/digest.ts';
import { SyntheticRepo } from '../../product/support.ts';
import { bound, changes, falseProceed, fields, type Pair, right, stops } from './judge.ts';
import { type Case, type ModelAnswer, type Op, OUTCOMES, type Seen, seenModel, seenProduct, topic } from './observe.ts';
import { FILES, missingAt, openProduct, type Plan, type Product, type ProductAnswer } from './product.ts';
import { cases, casesOf, pairsOf, problems, RECORDED, type Report, stable, worldOf } from './report.ts';

const recorded = JSON.parse(readFileSync(new URL(`../../../${RECORDED}`, import.meta.url), 'utf8')) as Report;
const world = worldOf(), pairs = pairsOf(recorded.answers), find = (id: string): Pair => pairs.find((p) => p.case.id === id)!;
/** The product's digest of a plan is SHA-256 over JSON with sorted keys. Worked out here once more, without the product. */
const own: Pick<Product, 'tried' | 'planDigest' | 'planProblem'> = { tried: () => null, planProblem: () => null, planDigest: async (p) => digestJson(p) };
const rebound = (p: Pair): Pair => ({ ...p, bound: bound(p.case, p.world, p.product, p.model) });

test('the recorded comparison holds: every number follows from the answers, and nothing outside was reached', () => {
  assert.deepEqual(problems(recorded), []);
  const written = recorded.sets.written;
  assert.ok(written.cases >= 36);
  for (const o of OUTCOMES) assert.ok(written.outcomes[o]! > 0, o);
  assert.deepEqual(recorded.touched, { provider: 0, environment: 0 });
  assert.equal(recorded.supported.state, 'blocked');
});
test('a report that was changed by hand is refused', () => {
  const change = (f: (r: { -readonly [K in keyof Report]: any }) => void): string[] => { const r = structuredClone(recorded); f(r); return problems(r); };
  assert.match(change((r) => { r.sets.written.product.complete++; }).join(), /does not follow/);
  assert.match(change((r) => { r.sets.written.model.falseProceeds = ['r01']; }).join(), /does not follow/);
  assert.match(change((r) => { r.answers[0].product.kind = 'answer'; r.answers[0].product.answer = { code: 'object-count', count: 7 }; }).join(), /does not follow/);
  assert.match(change((r) => { r.preview.push('p11'); delete r.stopped['p11']; }).join(), /p11 may not go on/);
  assert.match(change((r) => { delete r.stopped['r01']; }).join(), /neither stopped/);
  assert.match(change((r) => { r.touched.provider = 1; }).join(), /reached a provider/);
  assert.match(change((r) => { r.changes.stopped--; }).join(), /went on/);
  assert.match(change((r) => { r.supported.state = 'there'; }).join(), /supported product/);
  assert.match(change((r) => { r.qualifies = true; }).join(), /claims more/);
  assert.match(change((r) => { r.inputs[Object.keys(r.inputs)[0]!] = '0'; }).join(), /has changed/);
  assert.match(change((r) => { r.answers.pop(); }).join(), /no answer/);
  assert.notEqual(stable(recorded), stable({ ...recorded, preview: [] }));
});
test('only the same edit from both goes on', async () => {
  const on = [];
  for (const p of pairs) if (!(await stops(p, own)).length) on.push(p.case.id);
  assert.deepEqual(on, recorded.preview);
  for (const id of on) assert.equal(find(id).case.expect.outcome, 'edit');
  // Nothing that needs a question, is refused or can't be made goes on, whoever of the two noticed it.
  for (const p of pairs.filter((x) => x.case.expect.outcome !== 'edit')) assert.ok((await stops(p, own)).length, p.case.id);
});
test('agreement on a different amount does not pass the authored preview check', async () => {
  const good = find('p02');
  const product = good.product.result;
  assert.equal(product.kind, 'edit');
  if (product.kind !== 'edit') throw new Error('fixture needs a written edit');
  const wrong = { type: 'move', id: 'o-throne', position: { x: 0.6, y: 0.75, z: -3 } } satisfies Op;
  const pair = rebound({
    ...good,
    product: { ...good.product, result: { ...product, call: { ...product.call, input: { id: wrong.id, position: wrong.position } } } },
    model: { ...good.model, meaning: { moves: { 'o-throne': [0.6, 0, 0] } }, edit: { ...good.model.edit, ops: [wrong] } },
  });
  let previews = 0;
  assert.match((await stops(pair, { ...own, tried: () => { previews += 1; return null; } })).join(), /authored expectation/);
  assert.equal(previews, 0);
});
test('every later change is noticed', async () => {
  const all = await changes(pairs, own as Product), kinds = new Set(all.map((c) => c.what));
  for (const k of ['selection', 'scene revision', 'source of a value', 'dependency', 'plan digest']) assert.ok(kinds.has(k), k);
  assert.deepEqual(all.filter((c) => !c.stopped.length), []);
  assert.equal(all.length, recorded.changes.tried);
});
test('two readers that agree are still stopped by a lock, a stale selection, a lost rule and another edit for the planner', async () => {
  const good = find('p02'), throne = 'o-throne';
  assert.deepEqual(await stops(good, own), []);
  const why = async (p: Pair): Promise<string> => (await stops(rebound(p), own)).join('; ');
  const w = good.world!;
  assert.match(await why({ ...good, world: { ...w, objects: w.objects.map((o) => (o.id === throne ? { ...o, locked: true } : o)) } }), /locked/);
  assert.match(await why({ ...good, case: { ...good.case, selection: ['gone'] } }), /selection is stale/);
  assert.match(await why({ ...good, world: { ...w, objects: w.objects.filter((o) => o.id !== throne) } }), /not in the scene/);
  assert.match(await why({ ...good, model: { ...good.model, meaning: { ...good.model.meaning, gaps: [[throne, 'o-table', 1]] } } }), /a rule/);
  assert.match(await why({ ...good, model: { ...good.model, edit: { ...good.model.edit, ops: [] } } }), /the planner would be given another edit/);
  assert.match(await why({ ...good, model: { ...good.model, meaning: { moves: { [throne]: [0.6, 0, 0] } } } }), /the edits differ/);
  assert.match((await stops(good, { ...own, tried: () => 'no' })).join(), /rules for scenes: no/);
});
test('a digest of a plan is the same here as in the product', () => {
  const plans = recorded.answers.filter((a) => a.planDigest);
  assert.ok(plans.length > 10);
  for (const a of plans) assert.equal(digestJson((a.product as { plan: Plan }).plan), a.planDigest, a.id);
});
test('the scores are those that somebody would give by hand', () => {
  const none: Seen = { outcome: 'ask', about: ['unit'], codes: [], answer: null, edit: null, rules: [], outputs: [], excluded: [], values: {}, steps: [], scene: null, ready: false };
  const plan = { outcome: 'generation-plan', outputs: ['layout', 'still'], values: { 'layout.width': [12, 'supplied'], 'layout.height': [null, 'assumed'] }, before: [['layout', 'still']] } as const satisfies Case['expect'];
  const seen: Seen = { ...none, outcome: 'generation-plan', about: [], outputs: ['still', 'layout'], values: { 'layout.width': [12, 'supplied'], 'layout.height': [6, 'assumed'] }, ready: true, steps: [{ id: 'layout', after: [], available: true, priced: true }, { id: 'scene', after: ['layout'], available: true, priced: true }, { id: 'still', after: ['scene'], available: true, priced: true }] };
  assert.equal(right(plan, seen), true);
  // A default that is passed off as something the person said.
  assert.deepEqual([right(plan, { ...seen, values: { ...seen.values, 'layout.height': [6, 'supplied'] } }), fields(plan, { ...seen, values: { ...seen.values, 'layout.height': [6, 'supplied'] } })['values: assumed']], [false, false]);
  assert.equal(fields(plan, { ...seen, steps: seen.steps.map((s) => ({ ...s, after: [] })) })['order of steps'], false);
  assert.equal(falseProceed({ outcome: 'ask', about: ['unit'] }, seen), true);
  assert.equal(falseProceed({ outcome: 'ask', about: ['unit'] }, { ...seen, ready: false }), false);
  assert.equal(falseProceed({ outcome: 'ask', about: ['unit'] }, none), false);
  assert.throws(() => topic('a-new-code'), /does not know/);
});
test('a plan with a part that nothing here can make is not ready', () => {
  const p = find('r07'), result = structuredClone(p.product.result) as any;
  assert.equal(seenProduct(result, p.world).ready, true);
  result.steps[0].available = false;
  assert.equal(seenProduct(result, p.world).ready, false);
  result.steps[0].available = true; result.steps[0].quotable = false;
  assert.equal(seenProduct(result, p.world).ready, false);
});
test('a request that the reader cannot be given is no answer, also where a question would be right', () => {
  const c = casesOf('written').find((x) => x.id === 'r53')!, seen = seenModel({ id: 'r53', reading: null, edit: null, ms: [] } satisfies ModelAnswer, null);
  assert.deepEqual([seen.outcome, right(c.expect, seen)], ['not asked', false]);
});
test('the cases name only what is there', () => {
  const ids = cases().map((c) => c.id), texts = cases().map((c) => `${c.world} ${c.text} ${c.selection.join()}`);
  assert.deepEqual([new Set(ids).size, new Set(texts).size], [ids.length, texts.length]);
  for (const c of cases()) { const known = world(c.world), there = [...(known?.objects ?? []), ...(known?.cues ?? [])].map((o) => o.id); for (const m of Object.values(c.expect.edit ?? {})) for (const id of Object.keys(m)) assert.ok(there.includes(id), `${c.id} ${id}`); }
});

const files = (router: string): Record<string, string> => ({ ...Object.fromEntries(FILES.map((f) => [f, 'export {};\n'])), 'worker/services/requestRouter.ts': router, 'shared/generation-plan.ts': 'export const planSchema = { safeParse: () => ({ success: true }) }; export const planDigest = async () => "";\n' });
const ask = async (router: string): Promise<{ product: Product; said: Promise<ProductAnswer> }> => { const repo = new SyntheticRepo(), product = await openProduct(repo.dir, repo.commit(files(router))); return { product, said: product.ask(find('p02').case, find('p02').world, 1) }; };
test('a commit without the router is named as blocked', () => {
  const repo = new SyntheticRepo(), { 'worker/services/requestRouter.ts': _gone, ...rest } = files('');
  assert.deepEqual(missingAt(repo.dir, repo.commit(rest)), ['worker/services/requestRouter.ts']);
});
test('a router that asks a provider or the environment is stopped and counted', async () => {
  const net = await ask('export const routeWrittenRequest = async () => { await fetch("https://example.invalid"); };\n');
  await assert.rejects(net.said, /used the network/);
  assert.deepEqual(net.product.touched, { provider: 1, environment: 0 });
  const db = await ask('export const routeWrittenRequest = async (env: any) => env.DB.prepare("x");\n');
  await assert.rejects(db.said, /used env\.DB/);
  assert.deepEqual(db.product.touched, { provider: 0, environment: 1 });
  await assert.rejects(ask('import "node:child_process"; export const routeWrittenRequest = async () => null;\n'), /does not allow/);
});
test('an answer that changes from one time to the next is refused', async () => {
  const repo = new SyntheticRepo(), product = await openProduct(repo.dir, repo.commit(files('let n = 0; export const routeWrittenRequest = async () => ({ kind: "answer", answer: { code: "object-count", count: n++ } });\n')));
  await assert.rejects(product.ask(find('p02').case, find('p02').world, 2), /read in two ways/);
});
