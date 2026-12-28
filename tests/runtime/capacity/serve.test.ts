import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ManualClock } from '../../../src/core/clock.ts';
import { digestJson } from '../../../src/core/digest.ts';
import { BackendError } from '../../../src/runtime/backend.ts';
import type { CapacityGate, Policy } from '../../../src/runtime/capacity/gate.ts';
import { MemoryLedger } from '../../../src/runtime/capacity/ledger.ts';
import { type CapacityPlan, type CapacityReceipt, runCapacity } from '../../../src/runtime/capacity/load.ts';
import { gateFor, serveWithin } from '../../../src/runtime/capacity/serve.ts';
import { type Served, WarmPool } from '../../../src/runtime/scheduler/pool.ts';
import { SCOPE } from '../../../src/testing/synthetic-authority.ts';
import { LIMIT, loads, make, type Made, served, settle, text } from '../scheduler/helpers.ts';

const POLICY: Policy = { units: { cores: 4, accelerator: 2 }, all: { running: 8, waiting: 8 }, project: { running: 8, waiting: 8, share: 1 }, agingMs: 60_000 };
function machine(bytes: number) {
  const clock = new ManualClock(), ledger = new MemoryLedger({ stores: { shared: bytes }, storeOf: { cpu: 'shared' } }), pool = new WarmPool({ clock, ledger, budgetBytes: () => bytes, maxWaiting: 0, idleMs: 1e9 });
  const gate: CapacityGate = gateFor(pool, { clock, ledger, policy: POLICY });
  let n = 0;
  const ask = (m: Made, { project = SCOPE.project, prompt = 'x', signal, memory = 0 }: { project?: string; prompt?: string; signal?: AbortSignal; memory?: number } = {}): Promise<Served> =>
    serveWithin(gate, pool, served([m.option], clock, { ...SCOPE, project }), { prompt, output: text, ...(signal ? { signal } : {}) }, { id: `r${n++}`, level: 'interactive', deadline: clock.now() + 1e6, units: { cores: 1, accelerator: 1 }, memory: [{ device: 'cpu', bytes: memory }] });
  const other = (id: string, bytesNeeded: number, body: () => Promise<void> = async () => undefined): Promise<void> => gate.run({ id, scope: { tenant: SCOPE.tenant, project: 'geometry' }, level: 'batch', demand: { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: bytesNeeded }], model: null }, deadline: clock.now() + 1e6, expectedMs: null }, body);
  return { clock, ledger, pool, gate, ask, other };
}

test('two projects get a model each, and never the one of the other', async () => {
  const m = machine(2 * LIMIT), a = make(m.clock, 'a'), b = make(m.clock, 'b', { project: 'other' });
  const [x, y, z] = await Promise.all([m.ask(a), m.ask(b, { project: 'other' }), m.ask(a)]);
  assert.deepEqual([x.result?.ok, y.result?.ok, z.result?.ok, loads(a), loads(b)], [true, true, true, 1, 1]);
  assert.deepEqual([m.ledger.heldBy('shared', JSON.stringify([SCOPE.tenant, SCOPE.project])), m.ledger.heldBy('shared', JSON.stringify([SCOPE.tenant, 'other']))], [LIMIT, LIMIT]);
  assert.equal((await m.ask(a, { project: 'other' })).result, null, 'a grant for one project is no use to another');
  await m.pool.close();
  assert.deepEqual([m.ledger.used('shared'), m.gate.status().running], [0, 0]);
});

test('a render gets the memory of an unused model, and a model in use is not stopped for it', async () => {
  const m = machine(LIMIT + 100), a = make(m.clock, 'a', { respond: () => [{ text: 'ok' }] });
  await m.ask(a);
  let end = (): void => undefined; const begun: string[] = [];
  const render = m.other('render', 200, () => new Promise((r) => { begun.push('render'); end = r; })); await settle();
  assert.deepEqual([begun, m.pool.status(), m.ledger.used('shared')], [['render'], [], 200]);
  const again = m.ask(a); await settle();
  assert.equal(loads(a), 1, 'the model waits until the render has ended');
  end(); await render;
  assert.equal((await again).result?.ok, true);
  assert.equal(loads(a), 2);
  const lease = await m.pool.lease(a.option), late = m.other('late', 200); await settle();
  assert.deepEqual([m.pool.status()[0]!.busy, m.gate.status().waiting], [1, 1]);
  await lease.release();
  // The pool was used past the gate here, so nobody told the gate. The next thing that ends does.
  await m.other('tick', 0); await late;
  assert.equal(m.ledger.used('shared'), 0);
});

test('a model that fails to load, or whose permission goes while waiting, costs nothing', async () => {
  const m = machine(LIMIT), bad = make(m.clock, 'bad', { load: async () => { throw new BackendError('OUT_OF_MEMORY'); } }), a = make(m.clock, 'a');
  assert.equal((await m.ask(bad)).refusal, 'OUT_OF_MEMORY');
  assert.deepEqual([m.ledger.used('shared'), m.gate.status().running], [0, 0]);
  let end = (): void => undefined; const busy = m.other('busy', LIMIT, () => new Promise((r) => { end = r; })), waits = m.ask(a); await settle();
  assert.equal(m.gate.status().waiting, 1);
  a.authority.revoke(); end(); await busy;
  const { result, refusal } = await waits;
  assert.deepEqual([result, refusal !== null, loads(a), m.ledger.used('shared')], [null, true, 0, 0]);
});

test('one long answer does not keep the next model from loading', async () => {
  const m = machine(2 * LIMIT); let end = (): void => undefined;
  const a = make(m.clock, 'a', { count: () => new Promise((r) => { end = r; }) }), b = make(m.clock, 'b', { project: 'other' }), long = m.ask(a);
  await settle();
  assert.deepEqual([m.pool.status()[0]!.busy, (await m.ask(b, { project: 'other' })).result?.ok], [1, true]);
  end(); await long;
});

test('no model is unloaded for work whose permission is gone', async () => {
  const m = machine(LIMIT), a = make(m.clock, 'a'), b = make(m.clock, 'b', { project: 'other' });
  await m.ask(b, { project: 'other' });
  const lease = await m.pool.lease(b.option), waits = m.ask(a); await settle();
  a.authority.revoke(); await lease.release(); await m.other('tick', 0);
  assert.equal((await waits).result, null);
  assert.deepEqual(m.pool.status().map((s) => s.option), ['b']);
});

test('memory of a model that did not let go is never given to anybody else', async () => {
  const m = machine(LIMIT + 10), a = make(m.clock, 'a', { unload: async () => ({ released: false }) });
  await m.ask(a);
  const render = m.other('render', 100).catch((e: { code: string }) => e.code); await settle();
  assert.deepEqual([m.pool.status()[0]!.state, m.ledger.used('shared'), m.gate.status().waiting], ['lost', LIMIT, 1]);
  m.clock.advance(1e6);
  assert.equal(await render, 'DEADLINE_PASSED');
});

test('a caller who leaves while waiting or while it answers gives everything back', async () => {
  const m = machine(2 * LIMIT), stop = new AbortController(), a = make(m.clock, 'a', { respond: () => [{ work: 5 }, { text: 'late' }] });
  await Promise.all([m.ask(a, { signal: stop.signal, memory: 10 }), m.ask(a, { signal: stop.signal, memory: 10 }), settle().then(() => { stop.abort(); })]);
  await settle();
  assert.deepEqual([m.gate.status().running, m.gate.status().waiting], [0, 0]);
  await m.pool.close();
  assert.equal(m.ledger.used('shared'), 0);
});

test('the receipts in the repository are what the code makes of their plans', () => {
  const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../benchmarks/capacity/${name}.v1.json`, import.meta.url), 'utf8')) as T;
  // One size of each, because all of them take ten seconds. The digests cover the rest.
  for (const name of ['small-model', 'large-model']) {
    const plan = read<CapacityPlan>(name), { digest, ...body } = read<CapacityReceipt>(`${name}.receipt`), contextTokens = plan.contexts[0]!;
    assert.deepEqual([digestJson(body), body.planSha256], [digest, digestJson(plan)]);
    assert.deepEqual(runCapacity({ ...plan, contexts: [contextTokens] }).cells, body.cells.filter((c) => c.contextTokens === contextTokens));
  }
});
