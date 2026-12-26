import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { describeHost } from '../../../src/bench/hardware/host.ts';
import { type Attempt, type Rate, usageReceipt, type UsagePlan } from '../../../src/bench/usage/index.ts';

const host = describeHost({ probe: { cpus: () => [], platform: () => 'linux', release: () => '1', arch: () => 'x64' as const, totalmem: () => 8e9 } });
const plan = (over: Partial<UsagePlan> = {}): UsagePlan => ({ id: 'p', evidence: 'synthetic', workloadDigest: sha256('w'), taskIds: ['a', 'b'], repetitions: 3, concurrency: 1,
  subject: { name: 'mock', version: '1', modelDigest: null, quantization: null, settingsDigest: sha256('s') }, ...over });
const at = (taskId: string, repetition: number, over: Partial<Attempt> = {}): Attempt => ({ taskId, repetition, status: 'completed', failure: null, wallMs: 100, cpuMs: 80, loadMs: null, contextTokens: 500, inputTokens: 400, outputTokens: 50,
  toolCalls: 2, retrievalMs: [4, 6], peakMemoryBytes: 1000, peakDeviceMemoryBytes: null, outputDigest: sha256(taskId), billed: null, ...over });
const full = (edit: (a: Attempt) => Attempt = (a) => a): Attempt[] => ['a', 'b'].flatMap((t) => [1, 2, 3].map((r) => edit(at(t, r))));
const value = (o: { state: string }): unknown => { assert.equal(o.state, 'available', JSON.stringify(o)); return (o as unknown as { value: unknown }).value; };
const refused = (code: string) => (e: unknown): boolean => e instanceof Refusal && e.code === code;
const rate: Rate = { currency: 'EUR', minorUnitsPerMillionInput: 300, minorUnitsPerMillionOutput: 1500, source: 'invented price list', readOn: '2026-12-25' };

test('sums and rates against values worked out by hand', () => {
  const r = usageReceipt(plan(), host, full((a) => (a.taskId === 'a' && a.repetition === 1 ? { ...a, loadMs: 900, wallMs: 130 } : a)), rate);
  assert.deepEqual([r.planned, r.counts, r.failureRate], [6, { completed: 6, refused: 0, failed: 0, timeout: 0, missing: 0 }, 0]);
  // 6 x 400, 6 x 50, 6 x 2, 6 x 2
  assert.deepEqual(Object.values(r.totals).map(value), [2400, 300, 12, 12]);
  // 300 tokens in 630 ms; the 900 ms of loading are apart
  assert.ok(Math.abs((value(r.outputTokensPerSecond) as number) - 476.19) < 0.01);
  assert.deepEqual([value(r.loadMs.p50), value(r.wallMs.max), value(r.retrievalMs.p50), value(r.largestContextTokens), value(r.peakMemoryBytes)], [900, 130, 4, 500, 1000]);
  // (2400 x 300 + 300 x 1500) / 1e6 = 1.17
  assert.deepEqual(value(r.cost), { kind: 'estimated', currency: 'EUR', minorUnits: 1.17, basis: 'invented price list, read on 2026-12-25; tokens only' });
  // task a: (130 - 100) / 100, task b: 0; the middle of two is the lower one
  assert.deepEqual(value(r.repeatability), { tasks: 2, sameOutput: { state: 'available', value: 2 }, medianTimeSpread: { state: 'available', value: 0 } });
});

test('a missing attempt is a failure and makes every total unknown', () => {
  const r = usageReceipt(plan(), host, full().slice(1), rate);
  assert.deepEqual([r.counts.missing, r.failureRate, r.failures], [1, 1 / 6, [{ taskId: 'a', repetition: 1, reason: 'no result was returned' }]]);
  // The attempt that is missing may be the one that ran out of memory.
  for (const o of [...Object.values(r.totals), r.cost, r.peakMemoryBytes, r.largestContextTokens]) assert.equal(o.state, 'unavailable');
  assert.equal(usageReceipt(plan(), host, []).failureRate, 1);
});

test('a failure keeps its cost but not its speed, and a refusal is no failure', () => {
  const r = usageReceipt(plan(), host, full((a) => (a.repetition > 1 ? a : a.taskId === 'a' ? { ...a, status: 'timeout', failure: 'over 30 s', wallMs: 30_000 } : { ...a, status: 'refused' })));
  assert.deepEqual([r.counts.timeout, r.counts.refused, r.failureRate, value(r.wallMs.max), value(r.totals.inputTokens)], [1, 1, 1 / 6, 100, 2400]);
  assert.equal((value(r.repeatability) as { tasks: number }).tasks, 1);
});

test('what nobody recorded is unavailable, never zero', () => {
  const r = usageReceipt(plan(), host, full((a) => ({ ...a, inputTokens: a.repetition === 1 ? null : a.inputTokens, peakMemoryBytes: null, retrievalMs: null, outputDigest: null })), rate);
  for (const o of [r.totals.inputTokens, r.totals.retrievalCalls, r.peakMemoryBytes, r.retrievalMs.p50, r.loadMs.p50, r.cost]) assert.equal(o.state, 'unavailable');
  assert.equal((value(r.repeatability) as { sameOutput: { state: string } }).sameOutput.state, 'unavailable');
  assert.equal(usageReceipt(plan({ repetitions: 2 }), host, []).repeatability.state, 'unavailable');
});

test('processor time, device memory and work side by side', () => {
  const r = usageReceipt(plan(), host, full((a) => ({ ...a, cpuMs: 60 * a.repetition, peakDeviceMemoryBytes: 2000 })));
  assert.deepEqual([value(r.cpuMs.p50), value(r.cpuMs.max), value(r.peakDeviceMemoryBytes)], [120, 180, 2000]);
  assert.equal(usageReceipt(plan(), host, full()).peakDeviceMemoryBytes.state, 'unavailable', 'no device was read, which is not 0 bytes');
  assert.equal(usageReceipt(plan(), host, full((a) => ({ ...a, cpuMs: null }))).cpuMs.p50.state, 'unavailable');
  assert.equal(usageReceipt(plan({ concurrency: 2 }), host, full()).outputTokensPerSecond.state, 'unavailable', 'overlapping times do not add up');
});

test('billed and estimated cost are never mixed', () => {
  const billed = { currency: 'EUR', minorUnits: 7 };
  assert.deepEqual(value(usageReceipt(plan(), host, full((a) => ({ ...a, billed })), rate).cost), { kind: 'billed', currency: 'EUR', minorUnits: 42, basis: 'amounts the provider charged' });
  assert.equal(usageReceipt(plan(), host, full((a) => (a.repetition === 1 ? { ...a, billed } : a)), rate).cost.state, 'unavailable');
  assert.equal(usageReceipt(plan(), host, full((a) => ({ ...a, billed: a.taskId === 'a' ? billed : { ...billed, currency: 'USD' } }))).cost.state, 'unavailable');
  assert.equal(usageReceipt(plan(), host, full()).cost.state, 'unavailable');
});

test('changed output shows in repeatability', () => {
  const r = usageReceipt(plan(), host, full((a) => (a.taskId === 'b' && a.repetition === 2 ? { ...a, outputDigest: sha256('else') } : a)));
  assert.deepEqual((value(r.repeatability) as { sameOutput: unknown }).sameOutput, { state: 'available', value: 1 });
});

test('unplanned, repeated and unusable attempts are refused', () => {
  const run = (list: unknown[], p = plan()) => () => usageReceipt(p, host, list as Attempt[]);
  assert.throws(run([at('c', 1)]), refused('UNPLANNED_ATTEMPT'));
  assert.throws(run([at('a', 4)]), refused('UNPLANNED_ATTEMPT'));
  assert.throws(run([at('a', 1), at('a', 1)]), refused('ATTEMPT_REPEATED'));
  for (const over of [{ wallMs: -1 }, { wallMs: Number.NaN }, { outputTokens: 1.5 }, { status: 'failed' }, { failure: 'x' }, { extra: 1 }]) assert.throws(run([{ ...at('a', 1), ...over }]), refused('INVALID_ATTEMPT'));
  assert.throws(run([], { ...plan(), concurrency: 0 }), refused('INVALID_USAGE_PLAN'));
  assert.throws(run([], { ...plan(), taskIds: [] }), refused('INVALID_USAGE_PLAN'));
  assert.throws(() => usageReceipt(plan(), host, full(), { ...rate, readOn: 'today' }), refused('INVALID_RATE'));
});
