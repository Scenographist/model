// Policy and ledger in front of the #74 simulator, judged by the provider's own journal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { AuditedPolicy, Ledger, MemoryJournal, type RunResult } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { Reservation } from '../../../../src/cloudflare/identity/policy/index.ts';
import { seededIds } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import { assertClean, assertEffects, assertNoViolations, type Fault } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { type DnsRecord, Wired } from '../policy/wired.ts';

async function open(): Promise<{ w: Wired; store: MemoryJournal; ledger: Ledger; audited: AuditedPolicy; run: () => Promise<RunResult<DnsRecord>>; ready: Awaited<ReturnType<Wired['ready']>> }> {
  const store = new MemoryJournal();
  let ledger!: Ledger;
  const w = new Wired({ reservations: { consume: (r: Reservation) => ledger.consume(r) } });
  const { clock, authority, profile } = w.p.t;
  ledger = await Ledger.open({ store, project: profile.project, environment: profile.environment, clock, elapsed: () => clock.now(), ids: seededIds('sim') });
  const audited = new AuditedPolicy({ engine: w.p.engine, ledger, authority, clock, plan: (_s, ref) => w.p.plans.get(ref) ?? null });
  const ready = await w.ready();
  // The plan foresees exactly what the change does, as #89 will.
  const plan = w.p.plans.get(ready.action.planRef!)!;
  const after = digestJson({ ...(await w.p.engine.dispatch(ready.s, { operation: 'test.read/record', target: ready.action.target }, (c) => w.read(ready.s, c.target.ref, c.lease))), ttl: 300 });
  w.p.plans.set(plan.ref, { ...plan, afterDigest: after });
  w.p.approve(ready.s, ready.action);
  return { w, store, ledger, audited, ready, run: () => audited.run(ready.s, ready.action, async (c) => ({ value: await w.change(c, ready.s) })) };
}
const clean = (w: Wired, ...values: unknown[]): void => { for (const v of values) assertClean(w.sim, v, { scope: { tenant: 'aurora', environment: 'production' }, injection: true }); };

test('fifty copies of one approved change have one effect at the provider', async () => {
  const { w, store, run } = await open();
  const results = await Promise.all(Array.from({ length: 50 }, run));
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
  assert.equal(results.filter((r) => r.duplicateOf === null).length, 1);
  clean(w, store.lines, results.map((r) => r.auditId));
});

test('whatever happens to the answer, the write is sent once and its record tells the truth', async () => {
  const cases: [Fault, number, string][] = [
    [{ kind: 'timeout-after-effect' }, 1, 'ok'], [{ kind: 'timeout-before-effect' }, 0, 'unknown'], [{ kind: 'connection-reset' }, 0, 'unknown'], [{ kind: 'malformed', as: 'truncated' }, 1, 'ok'], [{ kind: 'malformed', as: 'html' }, 1, 'ok'],
    [{ kind: 'status', status: 503 }, 0, 'unknown'], [{ kind: 'delayed-consistency', ms: 5_000 }, 1, 'ok'],
  ];
  for (const [fault, effects, status] of cases) {
    const { w, store, ledger, run, ready, audited } = await open();
    const name = `${fault.kind}`;
    w.sim.fault({ match: { method: 'PATCH' }, fault });
    const r = await run();
    assert.equal(r.status, status, name);
    for (let i = 0; i < 3; i++) assert.equal((await run()).duplicateOf, r.auditId, name);
    assertEffects(w.sim, effects);
    assert.equal(w.sim.attempts.filter((x) => x.method === 'PATCH').length, 1, name);
    if (status === 'unknown') {
      assert.equal(ledger.unresolved().length, 1);
      w.p.t.clock.advance(60_000);
      assert.equal(await audited.reconcile(ready.s, r.auditId!), 'not-applied', name);
    }
    assertNoViolations(w.sim);
    clean(w, store.lines, r);
  }
});

test('a write whose effect shows up late is not declared undone', async () => {
  const { w, run, ready, audited } = await open();
  w.sim.fault({ match: { method: 'PATCH' }, fault: { kind: 'delayed-consistency', ms: 30_000 } });
  w.sim.fault({ match: { method: 'PATCH' }, fault: { kind: 'timeout-after-effect' } });
  const r = await run();
  // The readback still sees the old record.
  assert.equal(r.status, 'unknown');
  assert.equal(await audited.reconcile(ready.s, r.auditId!), null);
  w.sim.clock.advance(30_000);
  assert.equal(await audited.reconcile(ready.s, r.auditId!), 'applied');
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
});

test('a journal that cannot be written stops every provider call', async () => {
  const { w, store, audited, ready } = await open();
  const before = w.sim.attempts.length;
  store.before = () => { throw new Error('disk'); };
  const r = await audited.run(ready.s, ready.action, async (c) => ({ value: await w.change(c, ready.s) }));
  assert.deepEqual([r.status, r.auditId], ['unavailable', null]);
  assert.equal(w.sim.attempts.length, before);
});
