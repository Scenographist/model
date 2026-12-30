import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ManualClock } from '../../../src/core/clock.ts';
import { CapacityGate } from '../../../src/runtime/capacity/gate.ts';
import { MemoryLedger } from '../../../src/runtime/capacity/ledger.ts';
import { type Grid, runContention } from '../../../src/runtime/capacity/contention.ts';
import { type CapacityPlan, type Item, runCapacity, simulate, type Trial } from '../../../src/runtime/capacity/load.ts';

const read = (file: string) => JSON.parse(readFileSync(new URL(`../../../benchmarks/capacity/${file}`, import.meta.url), 'utf8'));
const plan = read('small-model.v1.json') as CapacityPlan;
const grid = read('contention/grid.v1.json') as Grid;

test('the incumbent small and large controls remain byte-for-byte reproducible', () => {
  for (const name of ['small-model', 'large-model']) {
    assert.deepEqual(runCapacity(read(`${name}.v1.json`)), read(`${name}.receipt.v1.json`));
  }
});

test('each policy receives the same seeded arrivals and stays within the virtual ledger', () => {
  const shape = { ...plan, contexts: [4096], concurrency: [1, 2] }, settings = { ...grid, minutes: 3, load: [0.25, 4] };
  const report = runContention(shape, shape, settings);
  assert.equal(runContention(shape, shape, settings).digest, report.digest);
  assert.deepEqual([report.hardware, report.costPerValidatedOutput], [null, null]);
  for (const profile of report.profiles) {
    assert.equal(profile.comparisons.length, 12);
    for (const comparison of profile.comparisons) {
      const incumbent = profile.comparisons.find((c) => c.policy === 'incumbent' && c.load === comparison.load && c.concurrency === comparison.concurrency)!;
      assert.deepEqual(comparison.seeds.map((s) => s.traceDigest), incumbent.seeds.map((s) => s.traceDigest));
      for (const { cell, tenants } of comparison.seeds) {
        assert.deepEqual([cell.doubleStarts, cell.heldAfterwards], [0, 0]);
        assert.equal(cell.offered, tenants.reduce((n, r) => n + r.offered, 0));
        assert.equal(cell.completed, tenants.reduce((n, r) => n + r.completed, 0));
        assert.ok(tenants.every((r) => r.unobserved === 0));
        for (const [store, peak] of Object.entries(cell.peakBytes)) assert.ok(peak <= cell.usableBytes[store]!);
      }
    }
  }
  assert.ok(report.profiles.flatMap((p) => p.comparisons).some((c) => c.completionShare95.some((r) => r.interval !== null)));
});

test('revocation while loading, queued and running settles without completing', () => {
  const job = { perMinute: 0, ms: 1, cores: 1, bytes: 1, level: 'interactive' as const, deadlineMs: 120_000 };
  const item = (id: string, project: string, at: number): Item => ({ at, id, project, kind: 'interactive', prompt: 1000, output: 100, job, cancelAfter: null });
  const trials: Trial[] = [];
  const c = simulate({ ...plan, minutes: 1, policy: { ...plan.policy, running: 1 } }, 4096, 1, 1, {
    items: [item('loading', 'a', 1), item('queued', 'b', 2), item('running', 'c', 10_000)],
    rateAt: () => 1, repeatedPrefix: new Set(), observe: (event) => trials.push(event),
    revocations: [{ tenant: 'a', at: 100 }, { tenant: 'b', at: 200 }, { tenant: 'c', at: 15_200 }],
  });
  assert.equal(c.completed, 0);
  assert.deepEqual(c.refused, { ADMISSION_REVOKED: 3 });
  assert.equal(c.heldAfterwards, 0);
  assert.deepEqual(trials.map(({ id, loadMs, outcome }) => [id, loadMs, outcome]), [
    ['queued', null, 'refused'], ['loading', plan.model.loadMs, 'refused'], ['running', plan.model.loadMs, 'refused'],
  ]);
  assert.ok(trials.find((t) => t.id === 'running')?.executionMs);
});

test('memory of an unconfirmed worker stays held and prevents a later start', () => {
  const clock = new ManualClock(), ledger = new MemoryLedger({ stores: { host: 10 }, storeOf: { cpu: 'host' } });
  const gate = new CapacityGate({ clock, ledger, policy: { units: { cores: 2 }, all: { running: 2, waiting: 2 }, project: { running: 2, waiting: 2, share: 1 }, agingMs: 1 } });
  const scope = { tenant: 'one', project: 'same-name' }, demand = { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: 10 }], model: null };
  let ran = 0, refused = '';
  gate.enter({ id: 'first', level: 'interactive', scope, demand, deadline: clock.now() + 10, expectedMs: null }, {
    start: (hold) => { ran++; hold.release('lost'); }, refuse: ({ code }) => { refused = code; },
  });
  gate.enter({ id: 'second', level: 'interactive', scope: { ...scope, tenant: 'two' }, demand, deadline: clock.now() + 10, expectedMs: null }, {
    start: (hold) => { ran++; hold.release(); }, refuse: ({ code }) => { refused = code; },
  });
  clock.advance(10);
  assert.deepEqual([ran, refused, ledger.used('host')], [1, 'DEADLINE_PASSED', 10]);
  gate.close();
});
