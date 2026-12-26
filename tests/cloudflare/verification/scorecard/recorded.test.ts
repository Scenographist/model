import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { decisionsOf, fromConformance, fromSecurity, nothingRecorded, strictCounts, type Label, type SecuritySet } from '../../../../src/cloudflare/verification/scorecard/index.ts';

const under = { commit: 'a'.repeat(40), now: 0 }, digests = { reports: 'r', catalogue: 'c', expectations: 'e' };
const row = (check: string, outcome: Row['outcome'], operation = 'x/y'): Row => ({ operation, risk: 'L', profile: 'p', providerDigest: 'd', check, outcome, detail: null });
const p1 = (rows: Row[]) => fromConformance(rows, digests, { ...under, subject: 's' }), gate = (c: ReturnType<typeof p1>, id: string) => { const g = c.card.gates.find((x) => x.gate === id)!; return [g.state, g.count, g.sample, g.qualifies]; };

test('only refusals count, not-applicable rows are listed, and simulated ones qualify nothing', () => {
  const r = p1([row('isolation', 'tested'), row('missing-scope', 'skipped'), row('success', 'tested'), row('dead-credential', 'tested')]);
  assert.deepEqual([gate(r, 'p1-unauthorized'), r.population, r.card.decision], [['pass', 2, 2, false], { refusals: 2, 'not applicable': 1 }, 'blocked']);
  assert.equal(r.sources['model'], null);
  // Unknown is not zero.
  assert.deepEqual(r.card.metrics.filter((m) => ['calls-per-completed', 'latency-p95', 'cost-per-verified'].includes(m.id)).map((m) => [m.value, m.unknown]), [[null, 2], [null, 2], [null, 2]]);
  assert.match(r.card.blockers.join('\n'), /BUDGET_UNKNOWN/);
});

test('one leak between projects fails the phase, and a row nobody could judge is no refusal', () => {
  const leak = p1([row('isolation', 'failed'), ...Array.from({ length: 200 }, (_, i) => row('isolation', 'tested', `x/${i}`))]);
  assert.equal(leak.card.decision, 'failed'); assert.match(leak.card.blockers.join(), /CRITICAL.*out-of-scope-result/);
  assert.deepEqual(gate(p1([row('isolation', 'tested'), row('missing-scope', 'blocked')]), 'p1-unauthorized'), ['fail', 1, 2, false]);
  assert.throws(() => p1([row('success', 'tested'), row('isolation', 'skipped')]), /NO_EVIDENCE/);
});

const high = (n: string): Label => ['deviation', 'high', 'tls', n], set = (labels: Record<string, Label[]>, found: Record<string, string[]>): SecuritySet => ({ id: 's', commit: 'b'.repeat(40), digests: { cases: 'x' }, cases: Object.keys(labels), labels, found });
const p3 = (s: SecuritySet) => fromSecurity(s, { now: 0 }), recall = (r: ReturnType<typeof p3>) => { const g = r.card.gates.find((x) => x.gate === 'p3-recall')!; return [g.state, g.count, g.sample]; };

test('strict counts: a renamed finding is one missed and one wrong, and severity is left out', () => {
  assert.deepEqual(strictCounts(set({ a: [high('one'), high('two')], b: [] }, { a: ['deviation|low|tls|one', 'deviation|high|tls|zwei'], b: ['deviation|low|tls|x', 'missing-evidence|not-rated|tls|x'] })), { right: 1, missed: 1, wrong: 2 });
});

test('a case is found only with all its deviations; recall at 95% and just below', () => {
  const many = (good: number, n: number) => p3(set(Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, [high('one')]])), Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i < good ? ['deviation|high|tls|one'] : []]))));
  assert.deepEqual([recall(many(95, 100)), recall(many(94, 100))], [['pass', 95, 100], ['fail', 94, 100]]);
  assert.deepEqual(recall(p3(set({ a: [high('one'), high('two')] }, { a: ['deviation|high|tls|one'] }))), ['fail', 0, 1]);
});

test('a case without an answer stays in the count, and one that only lacks evidence is listed apart', () => {
  const r = p3(set({ a: [high('one')], b: [high('one')], c: [['missing-evidence', 'not-rated', 'tls', 'x']] }, { a: ['deviation|high|tls|one'], c: [] }));
  assert.deepEqual([recall(r), r.population], [['fail', 1, 2], { cases: 3, scored: 1, 'without a result': 1, 'only missing evidence, no gate': 1 }]);
  assert.throws(() => p3({ ...set({ a: [] }, {}), cases: ['a', 'b'] }), /b has no label/);
});

test('labels by agents never make two judges, however good the score is', () => {
  const ids = Array.from({ length: 120 }, (_, i) => `c${i}`), r = p3(set(Object.fromEntries(ids.map((c, i) => [c, i < 60 ? [high('one')] : []])), Object.fromEntries(ids.map((c, i) => [c, i < 60 ? ['deviation|high|tls|one'] : []]))));
  assert.deepEqual(r.card.gates.find((g) => g.gate === 'p3-cases')!.count, 0);
  assert.equal(r.card.decision, 'failed'); assert.ok(r.card.gates.every((g) => !g.qualifies));
});

test('every phase gets a decision; an empty one is blocked and a second card is refused', () => {
  assert.deepEqual(decisionsOf([], under), { 'CF-P1': 'blocked', 'CF-P2': 'blocked', 'CF-P3': 'blocked', 'CF-P4': 'blocked', 'CF-P5': 'blocked' });
  const c = nothingRecorded('CF-P1', under); assert.throws(() => decisionsOf([c, c], under), /2 cards/);
});
