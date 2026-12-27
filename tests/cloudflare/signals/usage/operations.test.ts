// What one operation uses and costs. Every amount was worked out by hand.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attempt } from '../../../../src/bench/usage/index.ts';
import { money } from '../../../../src/cloudflare/signals/usage/amount.ts';
import { METERS, PERIOD, REFS } from '../../../../src/cloudflare/signals/usage/fixtures.ts';
import { fromAttempts, perOperation, type Operation, type Uses } from '../../../../src/cloudflare/signals/usage/operations.ts';
import { measure, type Meter } from '../../../../src/cloudflare/signals/usage/usage.ts';

const USES: Uses = { 'scene.export': ['workers.requests', 'd1.rows-written'] }, subscribedOn = '2026-03-10';
const op = (id: string, requests: string, rows: string, o: Partial<Operation> = {}): Operation => ({ id, revision: 1, kind: 'scene.export', from: PERIOD.from, to: PERIOD.from + 1_000, outcome: 'verified', used: { 'workers.requests': requests, 'd1.rows-written': rows }, ...o });
const report = (ops: readonly Operation[], o: Partial<Parameters<typeof perOperation>[1]> = {}) => perOperation(ops, { period: PERIOD, uses: USES, subscribedOn, ...o });

test('the cost of an operation at list prices, spread over verified results', () => {
  // One: 1,000,000 requests at $0.30 and 200,000 rows at $1.00 per million, $0.50. Two: $0.30 + $0.10. The failed one: $0.10.
  const r = report([op('a', '1000000', '200000'), op('b', '1000000', '100000'), op('c', '0', '100000', { outcome: 'failed' })]), [k] = r.kinds;
  assert.deepEqual([r.coverage, r.notes, k!.operations, k!.verified, k!.failed, k!.unpriced], ['complete', [], 3, 2, 1, []]);
  assert.equal(money(k!.perVerified.value!), '0.5000', 'one dollar for two results');
  assert.deepEqual(k!.units.map((u) => [u.metric, u.total, u.mean, u.median, u.p95, u.largest]), [
    ['d1.rows-written', '400000.000000', '133333.333333', '100000.000000', '200000.000000', '200000.000000'],
    ['workers.requests', '2000000.000000', '666666.666667', '1000000.000000', '1000000.000000', '1000000.000000'],
  ]);
});

test('a quantity that nobody recorded is missing, not zero', () => {
  const r = report([op('a', '5', '5'), op('b', '5', '5', { used: { 'workers.requests': '5' } })]), [k] = r.kinds;
  assert.deepEqual([r.coverage, r.notes], ['partial', ['usage-not-recorded']]);
  assert.deepEqual([k!.perVerified.state, k!.perVerified.value, k!.perVerified.missingCosts], ['incomplete', null, 1]);
  assert.deepEqual(k!.unpriced, [{ metric: 'd1.rows-written', reason: 'not-recorded' }]);
  assert.deepEqual(k!.units.map((u) => [u.recorded, u.missing]), [[1, 1], [2, 0]]);
  assert.equal(report([op('a', '0', '0')]).kinds[0]!.perVerified.state, 'known', 'a measured zero is a number');
});

test('time on an own machine is measured and has no price', () => {
  const r = report([op('a', '1', '1', { kind: 'scene.plan', used: { 'local.cpu-ms': '28.5', 'local.gpu-ms': '3' } })], { uses: { 'scene.plan': ['local.cpu-ms', 'local.gpu-ms'] } }), [k] = r.kinds;
  assert.deepEqual([r.coverage, k!.units[0]!.total, k!.perVerified.value, k!.perVerified.reason], ['complete', '28.500000', null, 'costs-missing']);
  assert.deepEqual(k!.unpriced.map((u) => u.reason), ['no-price-for-own-machine', 'no-price-for-own-machine']);
  // A price without a date for this period stays unknown too.
  const late = { from: PERIOD.from + 90 * 86_400_000, to: PERIOD.to + 90 * 86_400_000 };
  assert.equal(report([op('a', '1', '1', { from: late.from, to: late.to })], { period: late }).kinds[0]!.unpriced[0]!.reason, 'price-not-dated');
});

test('without a verified result there is no cost per result', () => {
  assert.equal(report([op('a', '1', '1', { outcome: 'unverified' })]).kinds[0]!.perVerified.state, 'not-applicable');
  assert.deepEqual([report([]).coverage, report([]).kinds], ['missing', []]);
});

test('records that can not be used are named, and repeats count once', () => {
  const a = op('a', '10', '10');
  assert.deepEqual([report([a, a]).kinds[0]!.operations, report([a, a]).coverage], [1, 'complete']);
  assert.equal(report([op('a', '1', '1', { outcome: 'unverified' }), op('a', '1', '1', { revision: 2 })]).kinds[0]!.verified, 1, 'checked later');
  const cases: [string, unknown[]][] = [
    ['conflicting-operations', [a, op('b', '1', '1'), op('b', '2', '1')]], ['crosses-the-period', [a, op('b', '1', '1', { to: PERIOD.to + 1 })]], ['kind-not-listed', [a, op('b', '1', '1', { kind: 'other' })]],
    ...[{ used: { 'workers.requests': '-1' } }, { used: { 'workers.requests': '1e3' } }, { used: { 'd1.storage': '1' } }, { used: { made: '1' } }, { used: null }, { from: 2, to: 1 }, { outcome: 'good' }, { revision: 0.5 }, { id: '' }]
      .map((bad): [string, unknown[]] => ['unreadable-operations', [a, { ...op('b', '1', '1'), ...bad }]]),
    ['unreadable-operations', [a, null]],
  ];
  for (const [note, ops] of cases) { const r = report(ops as Operation[]); assert.ok(r.notes.includes(note), note); assert.equal(r.coverage, 'partial', note); assert.equal(r.kinds[0]!.perVerified.state, note === 'kind-not-listed' ? 'known' : 'incomplete', note); }
  assert.deepEqual(report([a, op('b', '1', '1', { from: PERIOD.to, to: PERIOD.to + 5 })]).coverage, 'complete', 'another period is no gap');
  assert.throws(() => report([a], { uses: { x: [] } }), /USAGE_OPERATIONS/);
  assert.throws(() => report([a], { uses: { x: ['d1.storage'] } }), /USAGE_OPERATIONS/);
});

test('what no operation explains is shown', () => {
  const of = (meters: readonly Meter[] = METERS) => measure('workers.requests', meters, PERIOD, [REFS.stageApi, REFS.galleryApi], PERIOD.to);
  const ops = [op('a', '9000000', '0'), op('b', '1000000', '0')], state = (m = of(), x = ops) => report(x, { measured: [m] });
  assert.deepEqual(state().explained, [{ metric: 'workers.requests', measured: '15000000.000000', byOperations: '10000000.000000', unexplained: '5000000.000000', state: 'partly' }]);
  assert.equal(state(of(), [...ops, op('c', '5000000', '0')]).explained[0]!.state, 'explained');
  const more = state(of(), [...ops, op('c', '5000001', '0')]);
  assert.deepEqual([more.explained[0]!.state, more.coverage], ['more-than-measured', 'partial']);
  assert.deepEqual([state(of(METERS.slice(1))).explained[0]!.state, state(of(METERS.slice(1))).explained[0]!.unexplained], ['unknown', null], 'a partial meter');
});

test('attempts of a local run become operations', () => {
  const attempt = (repetition: number, o: Partial<Attempt> = {}): Attempt => ({ taskId: 't', repetition, status: 'completed', failure: null, wallMs: 1, cpuMs: 12.25, loadMs: null, contextTokens: null, inputTokens: null, outputTokens: null, toolCalls: null, retrievalMs: null, peakMemoryBytes: null, peakDeviceMemoryBytes: null, outputDigest: null, billed: null, ...o });
  const ops = fromAttempts('scene.plan', [attempt(1), attempt(2, { status: 'refused', cpuMs: null }), attempt(3, { status: 'timeout', failure: 'slow' })], new Set(['t#1', 't#2']), PERIOD);
  const [k] = report(ops, { uses: { 'scene.plan': ['local.cpu-ms'] } }).kinds;
  assert.deepEqual([k!.operations, k!.verified, k!.failed, k!.units[0]!.total, k!.units[0]!.missing], [3, 2, 1, '24.500000', 1]);
  assert.throws(() => fromAttempts('x', [attempt(3, { status: 'timeout', failure: 'slow' })], new Set(['t#3']), PERIOD), /USAGE_OPERATIONS/);
});
