import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestJson } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { arrivals, type CapacityPlan, fairness, modelBytes, runCapacity, simulate, spread } from '../../../src/runtime/capacity/load.ts';

const read = (name: string): CapacityPlan => JSON.parse(readFileSync(new URL(`../../../benchmarks/capacity/${name}.v1.json`, import.meta.url), 'utf8')) as CapacityPlan;
const PLAN = read('small-model'), SHORT: CapacityPlan = { ...PLAN, minutes: 10, contexts: [4096], concurrency: [2], load: [1, 8] };

test('the same plan gives the same receipt, and it says that it is simulated', () => {
  const a = runCapacity(SHORT), { digest, ...body } = a;
  assert.deepEqual([digest, digestJson(body), a.evidence, a.costPerValidatedOutput.state, a.hardware.state], [runCapacity(SHORT).digest, digest, 'simulated', 'unavailable', 'unavailable']);
  assert.notEqual(runCapacity({ ...SHORT, seed: 1 }).digest, digest);
});

test('every arrival ends once, memory stays within what is usable, and nothing is held afterwards', () => {
  for (const name of ['small-model', 'large-model']) for (const load of [1, 4]) for (const deviceBytes of [0, 51539607552]) {
    const plan = read(name), c = simulate({ ...plan, minutes: 20, machine: { ...plan.machine, deviceBytes } }, 4096, 2, load), refused = Object.values(c.refused).reduce((x, y) => x + y, 0);
    assert.deepEqual([c.state, c.doubleStarts, c.heldAfterwards, c.completed + c.cancelled + refused], ['simulated', 0, 0, c.offered], `${name} ${load} ${deviceBytes}`);
    for (const [store, peak] of Object.entries(c.peakBytes)) assert.ok(peak > 0 && peak <= c.usableBytes[store]!);
  }
});

test('more work means longer waits and more refusals, never a silent loss', () => {
  const [calm, busy] = runCapacity(SHORT).cells as [ReturnType<typeof simulate>, ReturnType<typeof simulate>];
  assert.ok(busy.refusedShare > calm.refusedShare && busy.offered > calm.offered);
});

test('a size that does not fit is refused as a whole and never counted as a result', () => {
  const plan = read('large-model'), c = simulate(plan, 32768, 8, 1);
  assert.deepEqual([c.state, c.withinLimits, c.completed, c.firstTextMs.p50.state], ['refused', null, 0, 'unavailable']);
  assert.equal(modelBytes(plan, 32768, 8), 17179869184 + 131072 * 32768 * 8 + 1073741824);
});

test('a percentile needs enough samples, and a share that nobody got is unknown', () => {
  const p = (n: number): string[] => { const s = spread(Array.from({ length: n }, (_, i) => i + 1)); return [s.p50, s.p95, s.p99].map((o) => (o.state === 'available' ? String(o.value) : '-')); };
  assert.deepEqual([p(0), p(19), p(20), p(99), p(100)], [['-', '-', '-'], ['10', '-', '-'], ['10', '19', '-'], ['50', '95', '-'], ['50', '95', '99']]);
  assert.deepEqual([fairness([1, 1, 1]), fairness([1, 0, 0, 0]), fairness([0, 0]).state], [{ state: 'available', value: 1 }, { state: 'available', value: 0.25 }, 'unavailable']);
});

test('prompts and answers fit the context, and an unknown or claimed field is refused', () => {
  for (const { prompt, output } of arrivals(PLAN, 4096, 4)) assert.ok(prompt + output <= 4096);
  for (const plan of [{ ...PLAN, evidence: 'measured' }, { ...PLAN, extra: 1 }, { ...PLAN, projects: 0 }, null]) assert.throws(() => runCapacity(plan), (e) => e instanceof Refusal && e.code === 'PLAN_INVALID');
});
