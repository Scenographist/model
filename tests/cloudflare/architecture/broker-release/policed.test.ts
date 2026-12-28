// A deployment behind the real profile (#75), policy engine (#83) and ledger (#84), on the simulator (#74).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { type Approval, approvedInput, ledgerAudit, policed, type Policed } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { AuditedPolicy, Ledger, MemoryJournal, ProviderRefused } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { LeaseFor } from '../../../../src/cloudflare/identity/policy/index.ts';
import { SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { SecretValue, type Slot, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { seededIds } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import { accountOf, assertEffects, assertNoViolations, type Fault, leaks, zoneOf } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { scope as scopeOf } from '../transport/support.ts';
import { catalog, configuration, deploy, newSim, release } from './support.ts';

const SIM_SLOT: Readonly<Record<Slot, string>> = { read: 'read', 'sensitive-read': 'read', development: 'develop', production: 'write', destructive: 'destroy' };
const GROUPS = ['Workers Scripts Read', 'Workers Scripts Write', 'DNS Read', 'D1 Read', 'Account Analytics Read'];

async function world({ after = () => {}, mint = null as ((secret: string) => string) | null } = {}) {
  const sim = newSim({ extraDnsRecords: 150 }), { clock } = sim, accountId = accountOf('aurora', 'production'), zoneId = zoneOf('aurora', 'production');
  const slotOf = (ref: string): string => `aurora-production-${SIM_SLOT[ref.replace(/^cred-ref:.*-production-/, '') as Slot]}`;
  const slots: Slot[] = ['read', 'production'], later = new Date(clock.now() + 3_600_000).toISOString();
  /** What the upload changes: how many versions there are. Read with the credential of the engine only. */
  const versions = async (lease: LeaseFor): Promise<number> => (await lease('Workers Scripts Read', account())).use(async (secret) => {
    const a = await sim.transport.send({ operationId: 'worker.names/default', method: 'GET', path: `/accounts/${accountId}/workers/scripts/stage-app/versions` }, { credential: { ref: 'x', secret }, requestId: 'observe', timeoutMs: 1000 });
    return JSON.parse(a.body).result.items.length;
  });
  let ledger!: Ledger, account!: () => string;
  const p = new SyntheticPolicy('alpha', {
    environment: 'production', clock, catalog, slots,
    profile: { project: 'aurora', accountAliases: [{ alias: 'main', ref: 'acct-ref:main' }], zoneAllowlist: [{ alias: 'site', ref: 'zone-ref:site', accountAlias: 'main' }], bindingEdges: [], resources: [] },
    grants: slots.flatMap((slot) => ['main', 'site'].flatMap((scopeAlias) => GROUPS.map((permissionGroup) => ({ slot, permissionGroup, scopeAlias, status: 'verified' as const, evidenceRef: 'evidence:synthetic', expiresAt: later })))),
    authority: {
      support: GROUPS.map((permissionGroup) => ({ permissionGroup, slots })),
      credentials: { status: (ref: string) => ({ generation: 1, state: sim.credentials.resolve(slotOf(ref)) ? 'active' : 'revoked', expiresAt: null }), open: async (ref: string) => new SecretValue(sim.credentials.resolve(slotOf(ref))!.secret) },
    },
    policy: { reservations: { consume: (r: any) => ledger.consume(r) }, observe: async (_s: unknown, _t: unknown, lease: LeaseFor) => digestJson(await versions(lease)) },
  } as any);
  const { directory, authority } = p.t;
  directory.set('acct-ref:main', { id: accountId, accountId, zoneId: null, observedAt: clock.now() });
  directory.set('zone-ref:site', { id: zoneId, accountId, zoneId, observedAt: clock.now() });
  await p.t.healthy();
  const store = new MemoryJournal();
  ledger = await Ledger.open({ store, project: 'aurora', environment: 'production', clock, elapsed: () => clock.now(), ids: seededIds('policed') });
  const audited = new AuditedPolicy({ engine: p.engine, ledger, authority, clock, plan: (_s, ref) => p.plans.get(ref) ?? null });
  const identity = p.session(), target = authority.resolve(identity, { kind: 'project', alias: 'aurora' }).ref, plans = new Map<string, Approval>();
  account = () => authority.resolve(identity, { kind: 'account', alias: 'main' }).ref;
  let door!: Policed, live: TrustedSession | null = identity;
  const late = { authorize: (...a: any) => door.ports.authorize(...(a as [any, any, any])), credentials: { lease: (...a: any) => door.ports.credentials.lease(...(a as [any, any])) }, writes: { claim: (...a: any) => door.ports.writes!.claim(...(a as [any, any, any, any])) }, audit: { begin: (i: any) => door.ports.audit.begin(i), end: (a: any, x: any) => door.ports.audit.end(a, x) } };
  const wire = { send: async (r: any, c: any) => { const a = await sim.transport.send(r, c); after(); return a; } };
  const d = deploy(sim, 'aurora', { ports: { ...late, source: { kind: 'simulated', wire }, ...(mint ? { refs: { mint: () => mint(sim.credentials.resolve('aurora-production-write')!.secret) } } : {}) } });
  const mine = d.deployment.sessions.issue({ subject: identity.subject, project: 'aurora', environment: 'production', policyRevision: identity.policyRevision, credentialGeneration: 1, expiresAt: clock.now() + 86_400_000 });
  door = policed<TrustedSession>({
    clock, catalog, installation: d.installation, audited, identityOf: (s) => (s === mine ? live : null), approvalOf: (_s, c) => plans.has('broken') ? (() => { throw new Error('the store is down'); })() : plans.get(c.input.requestId as string) ?? null,
    scopeOf: (who, spec) => ({ ...scopeOf('aurora', 'production', spec.effect === 'read' ? 'read' : 'write'), subject: who.subject, policyRevision: who.policyRevision }),
    ownerOf: (who, spec) => authority.resolve(who, spec.scope.boundary === 'zone' ? { kind: 'zone', alias: 'site' } : { kind: 'account', alias: 'main' }).ref,
    refused: (id) => new ProviderRefused(id), audit: ledgerAudit(ledger, catalog),
  });
  const over = door.over(d.deployment), input = (n: number) => d.input(n, { target });
  const zone = authority.resolve(identity, { kind: 'zone', alias: 'site' }).ref;
  const call = (tool: string, n: number, who = mine, page: object | null = null) => sim.settle(over.call({ tool, input: d.input(n, tool === 'dns.records' ? { target: zone, ...(page ? { page } : {}) } : { target }) as any }, who, new AbortController().signal));
  /** One approved upload for the request `n`. */
  const approve = async (n: number) => {
    const count = await sim.settle(p.engine.dispatch(identity, { operation: 'worker.names/default', target }, (c) => versions(c.lease)));
    const { operation: _o, target: _t, ...action } = plan(count);
    const requestId = input(n).requestId;
    p.approve(identity, { operation: 'worker.upload/default', target, requestId, ...action });
    plans.set(requestId, { ...action, inputDigest: approvedInput(input(n) as any) });
  };
  const plan = (count: number) => {
    const ref = `ref_${digestJson([count, plans.size]).slice(0, 32)}`;
    p.plans.set(ref, { ref, action: 'deploy', scopeRef: target, beforeDigest: digestJson(count), afterDigest: digestJson(count + 1), artifactDigest: '7'.repeat(64), preconditions: ['state-unchanged'], risk: 'D', estimatedCost: { currency: 'USD', amount: '0' }, expiry: new Date(clock.now() + 1_800_000).toISOString(), rollbackRef: 'ref_synthetic-rollback00', policyRevision: identity.policyRevision });
    return { operation: '', target: '', planRef: ref, recoveryEvidenceRef: 'ref_synthetic-recovery00' };
  };
  const posts = () => sim.attempts.filter((a) => a.method === 'POST').length;
  return { over, input, plans, sim, p, d, ledger, store, call, approve, posts, mine, target, settle: (id: string) => sim.settle(door.settle(mine, id)), end: () => { live = null; } };
}

test('a read behind the real policy and ledger is one action and one record', async () => {
  const w = await world(), r = await w.call('worker.names', 1);
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.deepEqual([w.ledger.entry(r.auditId)!.status, w.ledger.records.filter((x) => x.auditId === r.auditId).length > 0], ['succeeded', true]);
  const sent = w.sim.attempts.length;
  // Around the door nothing is allowed, and the refusal is in the same ledger.
  const round = await w.d.call('worker.names', w.d.input(2, { target: w.target }), w.mine);
  assert.equal(round.status, 'denied');
  w.end();
  assert.equal((await w.call('worker.names', 3)).status, 'denied');
  assert.equal(w.sim.attempts.length, sent);
  assert.deepEqual(leaks(w.sim, [r, round, w.store.lines]), []);
});

test('a write needs an approval, runs once, and its repeat sends nothing', async () => {
  const w = await world(), no = await w.call('worker.upload', 1);
  assert.deepEqual([no.status, w.posts()], ['denied', 0]);
  await w.approve(2);
  const first = await w.call('worker.upload', 2);
  assert.equal(first.status, 'ok', JSON.stringify(first));
  assert.equal(w.ledger.entry(first.auditId)!.status, 'succeeded');
  const again = await w.call('worker.upload', 2);
  assert.deepEqual([again.status, again.evidenceRefs, again.warnings, w.posts()], ['unknown', [first.auditId], ['applied', 'duplicate'], 1]);
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
  assert.deepEqual(leaks(w.sim, [no, first, again, w.store.lines]), []);
});

test('a lost answer is settled by reading, and holds the package until then', async () => {
  for (const [fault, status, warning, effects] of [[{ kind: 'timeout-after-effect' }, 'unknown', 'applied', 1], [{ kind: 'timeout-before-effect' }, 'unknown', null, 0], [{ kind: 'status', status: 403 }, 'denied', null, 0]] as [Fault, string, string | null, number][]) {
    const w = await world();
    await w.approve(1);
    w.sim.fault({ match: { method: 'POST' }, fault });
    const r = await w.call('worker.upload', 1), upgrade = () => w.d.installation.upgrade(release({ version: '1.0.1' }), configuration('aurora', { revision: 2 }), w.d.installation.running!);
    assert.deepEqual([r.status, r.warnings.includes('applied')], [status, warning === 'applied'], JSON.stringify([fault, r]));
    if (status === 'unknown' && warning === null) {
      assert.equal(w.d.installation.unresolved.length, 1);
      assert.throws(upgrade, /OPEN_WRITES/);
      assert.equal(await w.settle(r.auditId), null, 'it may still arrive');
      assert.throws(upgrade, /OPEN_WRITES/);
      w.sim.clock.advance(60_000);
      assert.equal(await w.settle(r.auditId), 'not-applied');
    }
    if (status === 'denied') assert.equal(w.ledger.entry(r.auditId)!.status, 'failed');
    assert.doesNotThrow(upgrade);
    assert.equal(w.posts(), 1);
    assertEffects(w.sim, effects);
  }
});

test('a stop, drift or a broken journal sends nothing', async () => {
  for (const [what, change] of [['stop', (w) => { w.p.stop = true; }], ['drift', async (w) => { await w.approve(9); await w.call('worker.upload', 9); }], ['journal', (w) => { w.store.before = () => { throw new Error('disk'); }; }]] as [string, (w: Awaited<ReturnType<typeof world>>) => unknown][]) {
    const w = await world();
    await w.approve(1);
    await change(w);
    const posts = w.posts(), r = await w.call('worker.upload', 1);
    // Only a target that moved on is worth another look by the caller.
    assert.deepEqual([r.status, r.error!.code, w.posts()], [...({ stop: ['denied', 'DENIED'], drift: ['denied', 'STALE'], journal: ['unavailable', 'UNAVAILABLE'] })[what]!, posts], what);
  }
});

test('a stop between two requests ends the read, and an answer with the secret in it reaches nobody', async () => {
  let stops = false;
  const w = await world({ after: () => { w.p.stop = stops; } }), sent = () => w.sim.attempts.length;
  const first = await w.call('dns.records', 1), second = await w.call('dns.records', 2, w.mine, { cursor: first.next });
  assert.deepEqual([first.status, second.status, second.next, sent()], ['ok', 'ok', undefined, 2], 'a list goes on in the next action');
  const busy = () => w.sim.fault({ match: { times: 1 }, fault: { kind: 'status', status: 503 } });
  busy();
  assert.deepEqual([(await w.call('dns.records', 3)).status, sent()], ['ok', 4], 'a read is tried again');
  busy();
  stops = true;
  const r = await w.call('dns.records', 4);
  assert.deepEqual([r.status === 'ok', sent()], [false, 5], 'and not after a stop');
  const e = await world({ mint: (secret) => `ref_${secret}`.slice(0, 68) });
  await e.approve(1);
  const x = await e.call('worker.upload', 1);
  assert.deepEqual([x.status, x.warnings, x.data, e.posts()], ['unknown', ['applied'], undefined, 1], 'it ran, and only its answer is withheld');
  assert.deepEqual(leaks(e.sim, [x, e.store.lines]), []);
});

test('an approval is for one input, and a lookup that fails is a refusal', async () => {
  const w = await world(), { requestId } = w.input(1), sent = () => w.posts();
  assert.equal(approvedInput(w.input(1) as any), approvedInput({ ...w.input(2), deadlineMs: 5000 } as any));
  assert.notEqual(approvedInput(w.input(1) as any), approvedInput({ ...w.input(1), content: 'other' } as any));
  await w.approve(1);
  const good = w.plans.get(requestId)!;
  w.plans.set(requestId, { ...good, inputDigest: approvedInput({ ...w.input(1), content: 'other' } as any) });
  const other = await w.call('worker.upload', 1);
  assert.deepEqual([other.status, sent(), w.ledger.entry(other.auditId)!.status], ['denied', 0, 'decided']);
  w.plans.set(requestId, good).set('broken', good);
  const broken = await w.call('worker.upload', 1);
  assert.deepEqual([broken.status, sent(), w.ledger.entry(broken.auditId)!.status], ['denied', 0, 'decided']);
  w.plans.delete('broken');
  // The approval was not used up, and a change after the call was made comes too late.
  const mine: any = { tool: 'worker.upload', input: { ...w.input(1) } }, running = w.over.call(mine, w.mine, new AbortController().signal);
  mine.tool = 'worker.names';
  mine.input.target = 'ref_somebody-elses-0';
  const r = await w.sim.settle(running);
  assert.deepEqual([r.status, sent()], ['ok', 1], JSON.stringify(r));
});

test('an answer whose end could not be recorded is not given as an answer', async () => {
  for (const [tool, want] of [['worker.names', ['unavailable', 'UNAVAILABLE']], ['worker.upload', ['unknown', 'UNKNOWN']]] as const) {
    const w = await world();
    if (tool === 'worker.upload') await w.approve(1);
    const operation = `${tool}/default`, sent = () => w.sim.attempts.filter((a) => a.operationId === operation).length, before = sent();
    // The disk fails once the provider has answered the call itself.
    w.store.before = () => { if (tool === 'worker.upload' ? w.posts() > 0 : sent() > before) throw new Error('disk'); };
    const r = await w.call(tool, 1);
    assert.deepEqual([r.status, r.error?.code, r.data, r.warnings.includes('audit-unavailable')], [...want, undefined, true], tool);
    assert.equal(w.posts(), tool === 'worker.upload' ? 1 : 0);
  }
});
