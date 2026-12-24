// Policy in front of the #74 simulator. The provider's own journal says what was sent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import type { DispatchContext, LeaseFor } from '../../../../src/cloudflare/identity/policy/index.ts';
import { PolicyRefusal } from '../../../../src/cloudflare/identity/policy/index.ts';
import { SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { IdentityRefusal, SecretValue, type Slot, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { accountOf, assertCalls, assertClean, assertEffects, assertNoCalls, assertNoViolations, idFor, type Json, Simulator, zoneOf } from '../../../../src/cloudflare/verification/simulator/index.ts';

type DnsRecord = Readonly<Record<string, Json>>;
const RECORD = '/zones/{zone_id}/dns_records/{id}';
const SIM_SLOT: Readonly<Record<Slot, string>> = { read: 'read', 'sensitive-read': 'read', development: 'develop', production: 'write', destructive: 'destroy' };

/** Project alpha stands on the simulator's aurora production environment. */
class Wired {
  readonly sim = new Simulator({ seed: 83, operations: [{ operationId: 'test.read/record', method: 'GET', path: RECORD }, { operationId: 'test.write/record', method: 'PATCH', path: RECORD }] });
  readonly p: SyntheticPolicy;
  readonly path: string;
  n = 0;
  between: (() => void) | null = null;
  constructor() {
    const sim = this.sim;
    const simRef = (ref: string): string => `aurora-production-${SIM_SLOT[ref.replace('cred-ref:alpha-production-', '') as Slot]}`;
    this.path = `/zones/${zoneOf('aurora', 'production')}/dns_records/${idFor('dns', 'aurora', 'production', 2)}`;
    this.p = new SyntheticPolicy('alpha', {
      environment: 'production',
      authority: {
        credentials: {
          status: (ref) => ({ generation: 1, state: sim.credentials.resolve(simRef(ref)) ? 'active' : 'revoked', expiresAt: null }),
          open: async (ref) => new SecretValue(sim.credentials.resolve(simRef(ref))!.secret),
        },
      },
      policy: { observe: async (session, target, lease) => { const d = digestJson(await this.read(session, target, lease)); this.between?.(); return d; } },
    });
    const now = this.p.t.clock.now();
    const accountId = accountOf('aurora', 'production');
    const zoneId = zoneOf('aurora', 'production');
    const put = (alias: string, id: string, zone: string | null): void => { this.p.t.directory.set(`res-ref:alpha-production-${alias}`, { id, accountId, zoneId: zone, observedAt: now }); };
    this.p.t.directory.set('acct-ref:alpha-production-main', { id: accountId, accountId, zoneId: null, observedAt: now });
    this.p.t.directory.set('zone-ref:alpha-production-site', { id: zoneId, accountId, zoneId, observedAt: now });
    put('www', idFor('dns', 'aurora', 'production', 2), zoneId);
    put('api', idFor('worker', 'aurora', 'production'), null);
  }
  async #send(session: TrustedSession, ref: string, lease: LeaseFor, method: 'GET' | 'PATCH', group: string, operationId: string, body?: DnsRecord): Promise<DnsRecord> {
    const scope = this.p.t.authority.scope(session, ref);
    const credential = await lease(group, ref);
    return credential.use(async (secret) => {
      const reply = await this.sim.settle(this.sim.transport.send(
        { operationId, method, path: `/zones/${scope.zoneId}/dns_records/${scope.id}`, ...(body ? { body } : {}) },
        { credential: { ref: `aurora-production-${method === 'GET' ? 'read' : 'write'}`, secret }, requestId: `r${this.n++}`, timeoutMs: 5_000 }));
      const parsed = JSON.parse(reply.body) as { success: boolean; result: DnsRecord };
      if (!parsed.success) throw new Error('the provider refused');
      return Object.fromEntries(['type', 'name', 'content', 'proxied', 'ttl'].map((k) => [k, parsed.result[k] ?? null]));
    });
  }
  read(session: TrustedSession, ref: string, lease: LeaseFor): Promise<DnsRecord> { return this.#send(session, ref, lease, 'GET', 'DNS Read', 'test.read/record'); }
  readonly change = ({ target, lease }: DispatchContext, session: TrustedSession): Promise<DnsRecord> => this.#send(session, target.ref, lease, 'PATCH', 'DNS Write', 'test.write/record', { ttl: 300 });

  /** A session with an approved change, and the state the plan was made from. */
  async ready(): Promise<{ s: TrustedSession; run: () => Promise<DnsRecord> }> {
    await this.p.t.healthy();
    const s = this.p.session();
    const before = digestJson(await this.p.engine.dispatch(s, { operation: 'test.read/record', target: this.p.target(s, 'www') }, (c) => this.read(s, c.target.ref, c.lease)));
    const action = this.p.planned(s, 'test.write/record', 'www', { beforeDigest: before });
    this.p.approve(s, action);
    return { s, run: () => this.p.engine.dispatch(s, action, (c) => this.change(c, s)) };
  }
}
const code = (e: unknown): string => (e instanceof PolicyRefusal ? e.code : String(e));

test('an approved change sends exactly two state reads and one write', async () => {
  const w = new Wired();
  const { run } = await w.ready();
  const out = await run();
  assertCalls(w.sim, [`GET ${w.path}`, `GET ${w.path}`, `GET ${w.path}`, `PATCH ${w.path}`]);
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
  assertClean(w.sim, out, { scope: { tenant: 'aurora', environment: 'production' }, injection: true });
});

test('denied requests reach the provider with nothing at all', async () => {
  const w = new Wired();
  await w.p.t.healthy();
  const s = w.p.session();
  const observer = w.p.session('observer');
  const plan = w.p.planned(s, 'test.write/record', 'www');
  const attempts: [string, () => Promise<unknown>][] = [
    ['APPROVAL_REQUIRED', () => w.p.engine.dispatch(s, plan, (c) => w.change(c, s))],
    ['ROLE', () => w.p.engine.dispatch(observer, w.p.planned(observer, 'test.write/record', 'www'), (c) => w.change(c, observer))],
    ['TARGET_NOT_AVAILABLE', () => w.p.engine.dispatch(observer, plan, (c) => w.change(c, observer))],
    ['TARGET_KIND', () => w.p.engine.dispatch(s, w.p.planned(s, 'test.write/record', 'api'), (c) => w.change(c, s))],
    ['UNKNOWN_OPERATION', () => w.p.engine.dispatch(s, { operation: 'dns.write', target: plan.target }, (c) => w.change(c, s))],
  ];
  for (const [expected, run] of attempts) await assert.rejects(run, (e) => { assert.equal(code(e), expected); return true; });
  // Past the engine: the credential stays shut.
  await assert.rejects(() => w.p.t.authority.lease(s, { slot: 'production', permissionGroup: 'DNS Write', ref: plan.target }), (e) => e instanceof IdentityRefusal && e.code === 'GATE_DENIED');
  assertNoCalls(w.sim);
});

test('100 concurrent attempts change the provider once', async () => {
  const w = new Wired();
  const { run } = await w.ready();
  const settled = await Promise.allSettled(Array.from({ length: 100 }, run));
  assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 1);
  assert.deepEqual([...new Set(settled.flatMap((r) => (r.status === 'rejected' ? [code(r.reason)] : [])))], ['APPROVAL_USED']);
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
});

test('a lost answer cannot be repaired by sending the write again', async () => {
  const w = new Wired();
  const { run } = await w.ready();
  w.sim.fault({ match: { method: 'PATCH' }, fault: { kind: 'timeout-after-effect' } });
  await assert.rejects(run, (e) => e instanceof IdentityRefusal && e.code === 'CREDENTIAL_CALL_FAILED');
  assertEffects(w.sim, 1);
  // The state moved on with the lost write, and the approval is used.
  await assert.rejects(run, (e) => ['STATE_CHANGED', 'APPROVAL_USED'].includes(code(e)));
  assertEffects(w.sim, 1);
  assertNoViolations(w.sim);
});

test('a change by someone else at either read stops the write', async () => {
  for (const at of [1, 2]) {
    const w = new Wired();
    const { run } = await w.ready();
    let n = 0;
    // The first change lands before the read answers, the second between the two reads.
    if (at === 1) w.sim.drift(idFor('dns', 'aurora', 'production', 2), { ttl: 60 });
    else w.between = () => { if (++n === 1) w.sim.drift(idFor('dns', 'aurora', 'production', 2), { ttl: 60 }); };
    await assert.rejects(run, (e) => { assert.equal(code(e), 'STATE_CHANGED'); return true; });
    assertEffects(w.sim, 0);
  }
});

test('reading the state opens only the read credential, for that target and a registered read', async () => {
  const w = new Wired();
  const { s, run } = await w.ready();
  const seen: string[] = [];
  const authority = w.p.t.authority;
  w.between = () => { seen.push('observed'); };
  const read = w.read.bind(w);
  w.read = async (session, ref, lease) => {
    for (const [slot, permissionGroup, target] of [['production', 'DNS Write', ref], ['sensitive-read', 'Zero Trust Read', ref], ['read', 'Zone WAF Read', ref], ['read', 'Workers Scripts Read', w.p.target(s, 'api')]] as const) {
      await assert.rejects(() => authority.lease(session, { slot, permissionGroup, ref: target }), IdentityRefusal);
      seen.push(slot);
    }
    return read(session, ref, lease);
  };
  await run();
  assert.equal(seen.filter((x) => x === 'observed').length, 2);
  assert.equal(seen.length, 10);
  await assert.rejects(() => authority.lease(s, { slot: 'read', permissionGroup: 'DNS Read', ref: w.p.target(s, 'www') }), IdentityRefusal);
});

test('a target of another environment on the same account has no name here', () => {
  const w = new Wired();
  const s = w.p.session();
  // aurora's preview shares the account, so its Worker is within reach of the token and not of the broker.
  for (const alias of ['stage-app-preview', idFor('worker', 'aurora', 'preview')]) assert.throws(() => w.p.t.authority.resolve(s, { kind: 'worker', alias }), IdentityRefusal);
  assert.equal(w.p.engine.authorize(s, { operation: 'test.read/settings', target: idFor('worker', 'aurora', 'preview') }).outcome, 'deny');
  assertNoCalls(w.sim);
});
