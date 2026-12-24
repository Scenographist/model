import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { ManualClock } from '../../../../src/core/clock.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { APPROVAL_FOR, compileCatalog, type OperationSpec, type Plan, type Risk } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type ActionRequest, type ApprovalRequest, type Decision, MemoryReservationStore, PolicyEngine, PolicyRefusal, riskOf, sensitiveReads, SignedApprovalVerifier, slotFor } from '../../../../src/cloudflare/identity/policy/index.ts';
import { reviewedCatalog, syntheticCatalog, syntheticFragment, SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { inspectIdentity, type Environment, type Role, type Slot, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { CANARY, syntheticKey } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const MINUTE = 60_000;
const ENVIRONMENTS = ['development', 'preview', 'production'] as const;
const verdict = (d: Decision): string => (d.outcome === 'deny' ? d.code : d.outcome);
const refused = async (code: string, run: () => unknown): Promise<void> => {
  await assert.rejects(async () => run(), (e) => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code); return true; });
};
/** A policy with one approved deployment, ready to dispatch. */
function ready(environment: Environment = 'development', operation = 'test.write/deploy', alias = 'api', change: Partial<Plan> = {}): { p: SyntheticPolicy; s: TrustedSession; action: ActionRequest & { planRef: string }; request: ApprovalRequest } {
  const p = new SyntheticPolicy('alpha', { environment });
  const s = p.session();
  const action = p.planned(s, operation, alias, change);
  return { p, s, action, request: p.approve(s, action) };
}
const digestOf = (p: SyntheticPolicy, a: ActionRequest): string => p.plans.get(a.planRef!)!.beforeDigest;

test('role, environment and class decide together, exactly as the table says', () => {
  const operations: [string, string, readonly [Risk, Risk, Risk]][] = [
    ['test.read/settings', 'api', ['R', 'R', 'R']], ['test.read/policies', 'api', ['S', 'S', 'S']],
    ['test.write/deploy', 'api', ['D', 'H', 'H']], ['test.write/dns', 'www', ['H', 'H', 'H']], ['test.delete/database', 'scenes', ['X', 'X', 'X']],
  ];
  // Written out by hand, not computed from the engine's own table.
  const may: Record<Role, string> = { observer: 'RS', developer: 'RSD', operator: 'RSDHX', approver: '' };
  let cells = 0;
  for (const [e, environment] of ENVIRONMENTS.entries()) {
    const p = new SyntheticPolicy('alpha', { environment });
    for (const role of ['observer', 'developer', 'operator', 'approver'] as const) {
      const s = p.session(role, { subject: role === 'approver' ? 'person:owner' : 'agent:destroyer', entitlements: ['sensitive-read'] });
      for (const [operation, alias, risks] of operations) {
        const risk = risks[e]!;
        const action = risk === 'R' || risk === 'S' ? { operation, target: p.target(s, alias) } : p.planned(s, operation, alias);
        const d = p.engine.authorize(s, action, p.state.get(alias)!);
        assert.equal(d.risk, risk, `${operation} in ${environment}`);
        assert.equal(verdict(d), !may[role].includes(risk) ? 'ROLE' : risk === 'R' ? 'read' : 'needsGrant', `${role} ${operation} ${environment}`);
        cells++;
      }
    }
    assert.deepEqual(p.provider, []);
  }
  assert.equal(cells, 60);
});

test('production, DNS, routing, WAF, Access, secret and migration writes need a person, also under a harmless name', () => {
  for (const environment of ENVIRONMENTS) {
    const p = new SyntheticPolicy('alpha', { environment });
    const s = p.session();
    for (const impact of ['dns', 'route', 'tls', 'waf', 'access', 'secret', 'migration', 'account-security', 'billing']) {
      const a = p.planned(s, `test.write/${impact}`, 'api');
      const d = p.engine.authorize(s, a, digestOf(p, a));
      assert.deepEqual([d.risk, d.outcome === 'needsGrant' && d.approval], ['H', 'human'], `${impact} ${environment}`);
    }
    // The plain write is class D on a Worker in development. On a DNS record or a route it is not.
    for (const alias of ['www', 'api-route']) {
      const a = p.planned(s, 'test.write/plain', alias);
      assert.equal(p.engine.authorize(s, a, digestOf(p, a)).risk, 'H');
    }
    const a = p.planned(s, 'test.write/plain', 'api');
    assert.equal(p.engine.authorize(s, a, digestOf(p, a)).risk, environment === 'development' ? 'D' : 'H');
  }
});

test('a plan can raise the class and never lower it', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session('operator', { subject: 'agent:destroyer' });
  const risk = (change: Partial<Plan>, operation = 'test.write/deploy', alias = 'api'): Risk | null => { const a = p.planned(s, operation, alias, change); return p.engine.authorize(s, a, digestOf(p, a)).risk; };
  assert.equal(risk({ risk: 'L' }), 'H');
  assert.equal(risk({ risk: 'X' }), 'X');
  assert.equal(risk({ risk: 'L', action: 'delete' }), 'X');
  assert.equal(risk({ risk: 'L' }, 'test.delete/database', 'scenes'), 'X');
});

test('the class of a dependency counts, and an unknown dependency counts as destructive', () => {
  const catalog = syntheticCatalog();
  const read = catalog.operations.find((o) => o.variant === 'settings')!;
  const risk = (uses: string[]): Risk => riskOf(catalog, { ...read, uses }, 'development', 'worker', null).risk;
  assert.deepEqual([risk([]), risk(['test.write/deploy']), risk(['test.write/deploy', 'test.write/dns']), risk(['test.delete/database']), risk(['nobody.knows/this'])], ['R', 'D', 'H', 'X', 'X']);
});

test('dependencies count through every level', () => {
  const [read, write] = ['settings', 'dns'].map((v) => syntheticCatalog().operations.find((o) => o.variant === v)!) as [OperationSpec, OperationSpec];
  const step = (variant: string, uses: string[]): OperationSpec => ({ ...read, variant, uses });
  const operations = [step('one', ['test.read/two']), step('two', ['test.read/one', 'test.write/dns']), write];
  assert.equal(riskOf({ operations }, operations[0]!, 'development', 'worker', null).risk, 'H');
});

test('a helper that is not a tool cannot be called or discovered', () => {
  const p = new SyntheticPolicy('alpha');
  const s = p.session();
  assert.deepEqual(['test.read/helper', 'constructor', CANARY].map((o) => p.engine.registered(o)), [true, false, false]);
  assert.equal(verdict(p.engine.authorize(s, { operation: 'test.read/helper', target: p.target(s, 'api') })), 'UNKNOWN_OPERATION');
  assert.ok(!p.engine.discover(s).includes('test.read/helper') && p.engine.discover(s).includes('test.read/inventory'));
});

test('a read of the whole project may use any of its accounts and zones, in its own session and for its own permission', async () => {
  const p = new SyntheticPolicy('alpha');
  await p.t.healthy();
  const [s, other] = [p.session(), p.session()];
  const ref = (x: TrustedSession, kind: 'project' | 'account' | 'worker', alias: string): string => p.t.authority.resolve(x, { kind, alias }).ref;
  await p.engine.dispatch(s, { operation: 'test.read/inventory', target: ref(s, 'project', 'alpha-stage') }, async (c) => {
    assert.ok(await c.lease('Workers Scripts Read', ref(s, 'account', 'main')));
    await refused('GATE_DENIED', () => c.lease('D1 Read', ref(s, 'account', 'main')));
    await refused('GATE_DENIED', () => p.t.authority.lease(other, { slot: 'read', permissionGroup: 'Workers Scripts Read', ref: ref(other, 'account', 'main') }));
  });
  await p.engine.dispatch(s, { operation: 'identity.inspect/profile', target: ref(s, 'project', 'alpha-stage') }, async (c) => { await refused('GATE_DENIED', () => c.lease('Workers Scripts Read', ref(s, 'account', 'main'))); });
});

test('money is compared exactly', () => {
  const p = new SyntheticPolicy('alpha', { profile: { budgets: { callsPerMinute: 1, concurrentCalls: 1, pagesPerJob: 1, spendMicroUsd: 100_000 } } });
  const s = p.session();
  const at = (amount: string): string => { const a = p.planned(s, 'test.write/deploy', 'api', { estimatedCost: { currency: 'USD', amount } }); return verdict(p.engine.authorize(s, a, digestOf(p, a))); };
  assert.deepEqual(['0', '0.1', '0.1000', '0.1001', '0.5', '1'].map(at), ['needsGrant', 'needsGrant', 'needsGrant', 'COST_OVER_BUDGET', 'COST_OVER_BUDGET', 'COST_OVER_BUDGET']);
});

test('a request never outlives its plan, its session or its class', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const at = (minutes: number): string => new Date(p.t.clock.now() + minutes * MINUTE).toISOString();
  const expiry = (session: TrustedSession, change: Partial<Plan> = {}): string => { const a = p.planned(session, 'test.write/deploy', 'api', change); return p.engine.requestApproval(session, a, digestOf(p, a)).expiresAt; };
  assert.equal(expiry(p.session()), at(15));
  assert.equal(expiry(p.session(), { expiry: at(5) }), at(5));
  assert.equal(expiry(p.session('operator', { expiresAt: at(3) })), at(3));
});

test('a plan store that answers with another plan is not believed', () => {
  const p = new SyntheticPolicy('alpha');
  const s = p.session();
  const [a, b] = [p.planned(s, 'test.write/deploy', 'api'), p.planned(s, 'test.write/deploy', 'api')];
  p.plans.set(a.planRef, p.plans.get(b.planRef)!);
  assert.equal(verdict(p.engine.authorize(s, a, digestOf(p, a))), 'PLAN_INVALID');
});

test('nothing a caller adds to a request counts as an approval', async () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  const claims = { approved: true, approval: 'human', approver: 'person:owner', risk: 'L', role: 'operator', force: true, approvalRef: 'ref_0', grant: {} };
  assert.equal(p.engine.authorize(s, { ...a, ...claims }, digestOf(p, a)).outcome, 'needsGrant');
  await refused('APPROVAL_REQUIRED', () => p.engine.dispatch(s, { ...a, ...claims }, p.effect));
  for (const document of [claims, { approved: true }, true, null, 'approved', { keyId: 'person-owner', body: claims, signature: 'A'.repeat(86) + '==' }]) await assert.rejects(async () => p.engine.submitApproval(document), Refusal);
  assert.deepEqual(p.provider, []);
});

test('an approved write runs once: state, reservation, state, effect', async () => {
  const { p, s, action } = ready('production');
  assert.equal(await p.engine.dispatch(s, action, p.effect), 'done');
  assert.deepEqual(p.provider, ['observe api', 'observe api', 'effect']);
  await refused('APPROVAL_USED', () => p.engine.dispatch(s, action, p.effect));
  assert.throws(() => p.engine.requestApproval(s, action, digestOf(p, action)), (e) => e instanceof PolicyRefusal && e.code === 'APPROVAL_USED');
  assert.equal(p.effects, 1);
});

test('of 100 concurrent attempts to use one grant, exactly one succeeds', async () => {
  // A store whose answer arrives in an unhelpful order, so attempts overlap at every step.
  class Slow extends MemoryReservationStore {
    n = 0;
    override async consume(r: Parameters<MemoryReservationStore['consume']>[0]): ReturnType<MemoryReservationStore['consume']> {
      for (let i = (this.n++ * 7) % 13; i > 0; i--) await Promise.resolve();
      return super.consume(r);
    }
  }
  const p = new SyntheticPolicy('alpha', { environment: 'production', policy: { reservations: new Slow() } });
  const s = p.session();
  const action = p.planned(s, 'test.write/deploy', 'api');
  p.approve(s, action);
  const settled = await Promise.allSettled(Array.from({ length: 100 }, () => p.engine.dispatch(s, action, p.effect)));
  assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(settled.every((r) => r.status === 'fulfilled' || (r.reason instanceof PolicyRefusal && r.reason.code === 'APPROVAL_USED')));
  assert.equal(p.effects, 1);
});

test('every bound field matters: change one and the approval is not for this any more', () => {
  const later = (p: SyntheticPolicy): string => new Date(p.t.clock.now() + 10 * MINUTE).toISOString();
  const planChanges: [string, (p: SyntheticPolicy) => Partial<Plan>][] = [
    ['after state', () => ({ afterDigest: sha256('other') })], ['artifact', () => ({ artifactDigest: sha256('other') })], ['action', () => ({ action: 'rollback' })],
    ['cost', () => ({ estimatedCost: { currency: 'USD', amount: '0.01' } })], ['rollback', () => ({ rollbackRef: 'ref_another-rollback000' })], ['expiry', (p) => ({ expiry: later(p) })],
    ['preconditions', () => ({ preconditions: [] })], ['risk', () => ({ risk: 'H' })],
  ];
  for (const [name, change] of planChanges) {
    const { p, s, action } = ready('production');
    assert.equal(p.engine.authorize(s, action, digestOf(p, action)).outcome, 'approved');
    p.plans.set(action.planRef, { ...p.plans.get(action.planRef)!, ...change(p) });
    assert.equal(verdict(p.engine.authorize(s, action, digestOf(p, action))), 'needsGrant', name);
  }
  {
    const { p, s, action } = ready('production');
    const { artifactDigest: _, ...rest } = p.plans.get(action.planRef)!;
    p.plans.set(action.planRef, rest);
    assert.equal(verdict(p.engine.authorize(s, action, rest.beforeDigest)), 'needsGrant', 'artifact removed');
  }
  const { p, s, action } = ready('production');
  const before = digestOf(p, action);
  assert.equal(verdict(p.engine.authorize(s, { ...action, operation: 'test.write/plain' }, before)), 'needsGrant', 'operation');
  assert.equal(verdict(p.engine.authorize(s, action, sha256('moved on'))), 'STATE_CHANGED', 'observed state');
  assert.equal(verdict(p.engine.authorize(s, action, null)), 'STATE_CHANGED', 'state never read');
  p.plans.set(action.planRef, { ...p.plans.get(action.planRef)!, beforeDigest: sha256('moved on') });
  assert.equal(verdict(p.engine.authorize(s, action, sha256('moved on'))), 'needsGrant', 'prior state');
  p.plans.set(action.planRef, { ...p.plans.get(action.planRef)!, policyRevision: 'policy-2' });
  assert.equal(verdict(p.engine.authorize(s, action, sha256('moved on'))), 'PLAN_INVALID', 'policy');
  const other = p.planned(s, 'test.write/deploy', 'api');
  p.plans.set(action.planRef, { ...p.plans.get(other.planRef)!, ref: action.planRef, scopeRef: p.target(s, 'www') });
  assert.equal(verdict(p.engine.authorize(s, action, digestOf(p, other))), 'PLAN_INVALID', 'target');
});

test('an approval cannot move to another session, subject or tenant', async () => {
  const { p, s, action, request } = ready('production');
  for (const change of [{}, { subject: 'agent:someone-else' }]) {
    const other = p.session('operator', change);
    assert.equal(verdict(p.engine.authorize(other, action, digestOf(p, action))), 'TARGET_NOT_AVAILABLE');
    const own = p.planned(other, 'test.write/deploy', 'api', { ...p.plans.get(action.planRef)!, scopeRef: p.target(other, 'api') });
    assert.equal(p.engine.authorize(other, own, digestOf(p, own)).outcome, 'needsGrant');
  }
  const beta = new SyntheticPolicy('beta', { environment: 'production' });
  await refused('APPROVAL_UNKNOWN', () => beta.engine.submitApproval(p.sign(request)));
  assert.equal(verdict(beta.engine.authorize(s, action, digestOf(p, action))), 'SESSION_NOT_LIVE');
});

test('the request shows the approver everything the decision depends on', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api', { estimatedCost: { currency: 'USD', amount: '1.5' } });
  const plan = p.plans.get(a.planRef)!;
  assert.deepEqual(p.engine.requestApproval(s, a, plan.beforeDigest), {
    schema: 'sceno.cloudflare.approval-request/v1', sessionRef: s.ref, subject: 'agent:synthetic-builder', role: 'operator', project: 'alpha-stage', environment: 'production', operation: 'test.write/deploy',
    operationDigest: digestJson(syntheticCatalog().operations.find((o) => o.variant === 'deploy')!), target: { ref: a.target, kind: 'worker', alias: 'api' }, risk: 'H',
    plan: { ref: a.planRef, digest: digestJson(plan), action: 'deploy', beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest, artifactDigest: plan.artifactDigest, preconditions: ['state-unchanged'], rollbackRef: plan.rollbackRef, expiry: plan.expiry, costCap: { currency: 'USD', amount: '1.5' } },
    recoveryEvidenceRef: null, policyRevision: 'policy-1', profileVersion: 1, epoch: p.t.authority.assertSession(s).epoch,
    nonce: p.engine.requestApproval(s, a, plan.beforeDigest).nonce, approvalsNeeded: 1, issuedAt: new Date(p.t.clock.now()).toISOString(), expiresAt: new Date(p.t.clock.now() + 15 * MINUTE).toISOString(),
  });
});

test('an approver signs the request as shown; any edit to it is refused', async () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  const r = p.engine.requestApproval(s, a, digestOf(p, a));
  assert.equal(p.engine.requestApproval(s, a, digestOf(p, a)), r, 'the same action gives the same request');
  let edits = 0;
  // Walks every field of the request and changes it.
  const edit = (v: unknown, path: (string | number)[]): void => {
    if (v !== null && typeof v === 'object') { for (const k of Object.keys(v)) edit(Reflect.get(v, k), [...path, k]); return; }
    const copy = structuredClone(r) as unknown as Record<string, unknown>;
    let at = copy;
    for (const k of path.slice(0, -1)) at = at[k] as Record<string, unknown>;
    at[path.at(-1)!] = typeof v === 'number' ? v + 1 : `${String(v)}x`;
    assert.throws(() => p.engine.submitApproval(p.sign(copy as unknown as ApprovalRequest)), (e) => e instanceof Refusal && e.code === 'APPROVAL_UNKNOWN', path.join('.'));
    edits++;
  };
  edit(r, []);
  assert.ok(edits >= 30, `${edits} fields`);
  assert.equal(p.engine.authorize(s, a, digestOf(p, a)).outcome, 'needsGrant');
  p.engine.submitApproval(p.sign(r));
  assert.equal(p.engine.authorize(s, a, digestOf(p, a)).outcome, 'approved');
});

test('no one approves for themselves, for a machine, late, twice or after a revocation', async () => {
  const start = (subject = 'agent:builder'): [SyntheticPolicy, ApprovalRequest] => {
    const p = new SyntheticPolicy('alpha', { environment: 'production' });
    const s = p.session('operator', { subject });
    const a = p.planned(s, 'test.write/deploy', 'api');
    return [p, p.engine.requestApproval(s, a, digestOf(p, a))];
  };
  for (const subject of ['person:builder', 'agent:builder']) {
    const [p, r] = start(subject);
    await refused('SELF_APPROVAL', () => p.engine.submitApproval(p.sign(r, 'person:builder')));
  }
  const [p, r] = start();
  await refused('APPROVAL_INVALID', () => p.engine.submitApproval(p.sign(r, 'person:owner', 'approve', { approver: 'person:second' })));
  await refused('APPROVAL_INVALID', () => p.engine.submitApproval(p.sign(r, 'person:owner', 'approve', { schema: 'sceno.cloudflare.approval/v2' })));
  await refused('APPROVAL_INVALID', () => p.engine.submitApproval(p.sign(r, 'person:owner', 'confirm')));
  for (const ms of [-31_000, 31_000]) await refused('APPROVAL_INVALID', () => p.engine.submitApproval(p.sign(r, 'person:owner', 'approve', { decidedAt: new Date(p.t.clock.now() + ms).toISOString() })));
  await refused('ENVELOPE_INVALID', () => p.engine.submitApproval({ ...p.sign(r), signature: '' }));
  await refused('SIGNATURE_UNTRUSTED', () => p.engine.submitApproval({ ...p.sign(r), keyId: 'person-second' }));
  assert.throws(() => new SignedApprovalVerifier([{ keyId: 'k', approver: 'agent:model', publicKey: syntheticKey('k').publicKey }]), TypeError);
  p.engine.submitApproval(p.sign(r));
  await refused('NOT_INDEPENDENT', () => p.engine.submitApproval(p.sign(r)));
  {
    const [q, open] = start();
    q.t.clock.advance(15 * MINUTE);
    await refused('APPROVAL_EXPIRED', () => q.engine.submitApproval(q.sign(open)));
  }
  const [q, open] = start();
  q.t.authority.revokeSubject('person:owner');
  await refused('APPROVAL_EXPIRED', () => q.engine.submitApproval(q.sign(open)));
  const s = q.session();
  const a = q.planned(s, 'test.write/deploy', 'api');
  const next = q.engine.requestApproval(s, a, digestOf(q, a));
  await refused('APPROVER_REVOKED', () => q.engine.submitApproval(q.sign(next)));
  q.engine.submitApproval(q.sign(next, 'person:second'));
});

test('a rejection closes the request, also after an approval', async () => {
  const { p, s, action, request } = ready('production');
  p.engine.submitApproval(p.sign(request, 'person:second', 'reject'));
  await refused('APPROVAL_REJECTED', () => p.engine.dispatch(s, action, p.effect));
  assert.deepEqual(p.provider, []);
});

test('a destructive operation needs its own subject, evidence and two different people', async () => {
  const p = new SyntheticPolicy('alpha');
  const ordinary = p.session();
  const b = p.planned(ordinary, 'test.delete/database', 'scenes', { action: 'delete', risk: 'X' });
  assert.equal(verdict(p.engine.authorize(ordinary, b, digestOf(p, b))), 'DESTRUCTIVE_DISABLED');
  const s = p.session('operator', { subject: 'agent:destroyer' });
  const a = p.planned(s, 'test.delete/database', 'scenes', { action: 'delete', risk: 'X' });
  const { recoveryEvidenceRef: _, ...without } = a;
  assert.equal(verdict(p.engine.authorize(s, without, digestOf(p, a))), 'RECOVERY_EVIDENCE');
  p.recoverable = false;
  assert.equal(verdict(p.engine.authorize(s, a, digestOf(p, a))), 'RECOVERY_EVIDENCE');
  p.recoverable = true;
  const r = p.engine.requestApproval(s, a, digestOf(p, a));
  assert.deepEqual(p.engine.submitApproval(p.sign(r)), { approvalsGiven: 1, approvalsNeeded: 2 });
  await refused('APPROVAL_REQUIRED', () => p.engine.dispatch(s, a, p.effect));
  await refused('NOT_INDEPENDENT', () => p.engine.submitApproval(p.sign(r, 'person:owner', 'confirm')));
  await refused('APPROVAL_INVALID', () => p.engine.submitApproval(p.sign(r, 'person:second', 'approve')));
  assert.deepEqual(p.provider, []);
  p.engine.submitApproval(p.sign(r, 'person:second', 'confirm'));
  assert.equal(p.engine.authorize(s, { ...a, recoveryEvidenceRef: 'ref_other-evidence000000' }, digestOf(p, a)).outcome, 'needsGrant');
  assert.equal(await p.engine.dispatch(s, a, p.effect), 'done');
  assert.equal(p.effects, 1);
});

test('a denied, unapproved or malformed request makes no provider call', async () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const observer = p.session('observer');
  const plan = p.planned(s, 'test.write/deploy', 'api');
  const cases: [string, TrustedSession, ActionRequest][] = [
    ['UNKNOWN_OPERATION', s, { operation: 'test.write/everything', target: plan.target }], ['UNKNOWN_OPERATION', s, { operation: '__proto__', target: plan.target }],
    ['OPERATION_DISABLED', s, { operation: 'test.read/disabled', target: plan.target }], ['TARGET_NOT_AVAILABLE', s, { operation: 'test.read/settings', target: 'ref_00000000000000000000000000000000' }],
    ['TARGET_KIND', s, { operation: 'test.read/settings', target: p.target(s, 'scenes') }], ['ENTITLEMENT', s, { operation: 'test.read/policies', target: plan.target }],
    ['PLAN_REQUIRED', s, { operation: plan.operation, target: plan.target }], ['PLAN_INVALID', s, { ...plan, planRef: 'ref_0000000000000000' }], ['APPROVAL_REQUIRED', s, plan],
    ['ROLE', observer, p.planned(observer, 'test.write/deploy', 'api')], ['SESSION_NOT_LIVE', { ...s }, plan],
    ['COST_UNKNOWN', s, ((): ActionRequest => { const a = p.planned(s, plan.operation, 'api'); const { estimatedCost: _, ...rest } = p.plans.get(a.planRef)!; p.plans.set(a.planRef, rest); return a; })()],
    ['COST_OVER_BUDGET', s, p.planned(s, plan.operation, 'api', { estimatedCost: { currency: 'USD', amount: '5.0001' } })], ['COST_OVER_BUDGET', s, p.planned(s, plan.operation, 'api', { estimatedCost: { currency: 'EUR', amount: '0' } })],
    ['PLAN_INVALID', s, p.planned(s, plan.operation, 'api', { expiry: new Date(p.t.clock.now()).toISOString() })], ['PRECONDITION', s, p.planned(s, plan.operation, 'api', { preconditions: ['owner-asleep'] })],
  ];
  for (const [code, session, action] of cases) await refused(code, () => p.engine.dispatch(session, action, p.effect));
  assert.deepEqual([p.provider, p.t.vault.opened, p.t.calls], [[], [], []]);
  assert.equal(verdict(p.engine.authorize(s, p.planned(s, plan.operation, 'api', { estimatedCost: { currency: 'USD', amount: '5' } }), p.state.get('api')!)), 'needsGrant');
});

test('the profile must list the operation at its real risk', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production', ceiling: 'D' });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  assert.equal(verdict(p.engine.authorize(s, a, digestOf(p, a))), 'NOT_IN_PROFILE');
  assert.equal(p.engine.authorize(s, { operation: 'test.read/settings', target: a.target }).outcome, 'read');
});

test('the emergency stop halts everything but local work, and an unknown state is a stop', async () => {
  for (const stop of [true, undefined, null, 0, 'released', () => { throw new Error('unreachable'); }]) {
    const { p, s, action } = ready('production');
    const q = new SyntheticPolicy('alpha', { policy: { stopped: typeof stop === 'function' ? stop : () => stop } });
    const t = q.session();
    assert.equal(verdict(q.engine.authorize(t, { operation: 'test.read/settings', target: q.target(t, 'api') })), 'EMERGENCY_STOP');
    assert.deepEqual(q.engine.discover(t), []);
    p.stop = typeof stop === 'function' ? true : stop;
    await refused('EMERGENCY_STOP', () => p.engine.dispatch(s, action, p.effect));
    assert.deepEqual(p.provider, []);
  }
});

test('a stop, a revocation or drift at any later point still prevents the effect', async () => {
  const changes: [string, (p: SyntheticPolicy) => void, string][] = [
    ['stop', (p) => { p.stop = true; }, 'EMERGENCY_STOP'], ['revocation', (p) => p.t.authority.revokeSubject('agent:synthetic-builder'), 'SESSION_NOT_LIVE'],
    ['rotation', (p) => p.t.vault.rotate(p.t.profile.credentialRefs.read.ref, null), 'SESSION_NOT_LIVE'], ['drift', (p) => { p.state.set('api', sha256('drift')); }, 'STATE_CHANGED'],
    ['time', (p) => p.t.clock.advance(1_000), 'APPROVAL_REQUIRED'], ['a read that hangs', (p) => p.t.clock.advance(30_000), 'STATE_UNAVAILABLE'],
  ];
  for (const at of [1, 2]) for (const [name, change, code] of changes) {
    const { p, s, action } = ready('production');
    if (name === 'time') p.t.clock.advance(15 * MINUTE - 1_000);
    let n = 0;
    p.duringObserve = () => { if (++n === at) change(p); };
    await assert.rejects(() => p.engine.dispatch(s, action, p.effect), (e) => { assert.ok(e instanceof PolicyRefusal, `${name} at ${at}: ${String(e)}`); assert.equal(e.code, code, `${name} at ${at}`); return true; });
    assert.equal(p.effects, 0, `${name} at ${at}`);
  }
});

test('the permit for reading state covers registered class R reads of that kind and nothing else', async () => {
  const { p, s, action } = ready('production');
  const permits = (permissionGroup: string, slot: Slot = 'read', ref = action.target): boolean => p.engine.permits(s, { slot, permissionGroup, ref });
  const seen: boolean[][] = [];
  p.duringObserve = () => { seen.push([permits('Workers Scripts Read'), permits('Zero Trust Read'), permits('DNS Read'), permits('Workers Scripts Write'), permits('Workers Scripts Read', 'production'), permits('Workers Scripts Read', 'read', p.target(s, 'www'))]); };
  await p.engine.dispatch(s, action, p.effect);
  assert.deepEqual(seen, [[true, false, false, false, false, false], [true, false, false, false, false, false]]);
  assert.equal(permits('Workers Scripts Read'), false);
});

test('a reservation store sees the whole action, and its refusals reach the caller', async () => {
  const seen: unknown[] = [];
  const p = new SyntheticPolicy('alpha', { environment: 'production', policy: { reservations: { consume: async (r) => { seen.push(r); throw new Refusal('LEDGER_SAYS_NO', 'synthetic'); } } } });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  const plan = p.plans.get(a.planRef)!;
  const { nonce } = p.approve(s, a);
  const d = p.engine.authorize(s, a, plan.beforeDigest);
  assert.ok(d.outcome === 'approved');
  for (const requestId of ['r-1', undefined]) await refused('LEDGER_SAYS_NO', () => p.engine.dispatch(s, { ...a, ...(requestId ? { requestId } : {}) }, p.effect));
  const want = {
    approvalRef: d.approvalRef, nonce, bindingDigest: d.bindingDigest, planRef: plan.ref, planDigest: digestJson(plan), subject: s.subject, project: 'alpha-stage', environment: 'production', operation: a.operation, target: { kind: 'worker', alias: 'api' },
    policyRevision: 'policy-1', risk: 'H', beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest, rollbackRef: plan.rollbackRef, cost: { currency: 'USD', amount: '0' }, budgetMicroUsd: 5_000_000,
  };
  assert.deepEqual(seen, [{ ...want, requestDigest: digestJson('r-1') }, { ...want, requestDigest: null }]);
  assert.equal(p.effects, 0);
});

test('a refusal says whether the approval was used up', async () => {
  for (const at of [1, 2]) for (const down of [false, true]) {
    const { p, s, action } = ready('production');
    let n = 0;
    p.duringObserve = () => { if (++n === at) { if (down) throw new Error('down'); p.stop = true; } };
    await assert.rejects(() => p.engine.dispatch(s, action, p.effect), (e) => e instanceof PolicyRefusal && e.usedApproval !== null === (at === 2));
  }
});

test('reading the state back needs a live session and no stop', async () => {
  const { p, s, action } = ready('production');
  assert.equal(await p.engine.stateOf(s, action.target), p.state.get('api'));
  p.duringObserve = () => { throw new Error(CANARY); };
  await refused('STATE_UNAVAILABLE', () => p.engine.stateOf(s, action.target));
  p.duringObserve = null;
  p.stop = true;
  await refused('EMERGENCY_STOP', () => p.engine.stateOf(s, action.target));
  p.stop = false;
  await refused('SESSION_STALE', () => p.engine.stateOf({ ...s }, action.target));
  assert.equal(p.effects, 0);
});

test('drift found before the reservation leaves the approval unused', async () => {
  const { p, s, action } = ready('production');
  const good = p.state.get('api')!;
  p.state.set('api', sha256('drift'));
  await refused('STATE_CHANGED', () => p.engine.dispatch(s, action, p.effect));
  p.state.set('api', good);
  assert.equal(await p.engine.dispatch(s, action, p.effect), 'done');
});

test('an outage of approvals, reservations or state is a refusal, never a pass', async () => {
  const run = async (policy: ConstructorParameters<typeof SyntheticPolicy>[1], code: string): Promise<void> => {
    const p = new SyntheticPolicy('alpha', { environment: 'production', ...policy });
    const s = p.session();
    const a = p.planned(s, 'test.write/deploy', 'api');
    p.approve(s, a);
    await refused(code, () => p.engine.dispatch(s, a, p.effect));
    assert.equal(p.effects, 0);
  };
  await run({ policy: { reservations: { consume: async () => { throw new Error('down'); } } } }, 'APPROVAL_UNAVAILABLE');
  await run({ policy: { reservations: { consume: async () => 'maybe' as 'consumed' } } }, 'APPROVAL_USED');
  await run({ policy: { observe: async () => { throw new Error(`down ${CANARY}`); } } }, 'STATE_UNAVAILABLE');
  const p = new SyntheticPolicy('alpha', { policy: { verifier: { verify: () => { throw new Refusal('APPROVAL_UNAVAILABLE', 'the verifier cannot answer'); } } } });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  const r = p.engine.requestApproval(s, a, digestOf(p, a));
  await refused('APPROVAL_UNAVAILABLE', () => p.engine.submitApproval(p.sign(r)));
  await refused('APPROVAL_REQUIRED', () => p.engine.dispatch(s, a, p.effect));
  p.t.vault.offline = true;
  assert.equal(verdict(p.engine.authorize(s, a, digestOf(p, a))), 'IDENTITY_UNAVAILABLE');
});

test('discovery shows exactly the operations that a call would not refuse outright', () => {
  for (const role of ['observer', 'developer', 'operator'] as const) for (const environment of ENVIRONMENTS) {
    const p = new SyntheticPolicy('alpha', { environment });
    const s = p.session(role);
    const seen = p.engine.discover(s);
    for (const o of syntheticCatalog().operations) {
      const name = `${o.tool}/${o.variant}`;
      const allowed = p.t.profile.resources.filter((r) => (o.scope.targets as readonly string[]).includes(r.kind)).some(({ alias }) => {
        const a = o.effect === 'read' || o.effect === 'none' ? { operation: name, target: p.target(s, alias) } : p.planned(s, name, alias);
        return p.engine.authorize(s, a, p.state.get(alias)!).outcome !== 'deny';
      }) || (o.scope.targets.includes('project') && p.engine.authorize(s, { operation: name, target: p.t.authority.resolve(s, { kind: 'project', alias: 'alpha-stage' }).ref }).outcome !== 'deny');
      assert.equal(seen.includes(name), allowed, `${role} ${environment} ${name}`);
    }
  }
});

test('a credential opens only inside the dispatch that policy allowed, in its slot and for its permission', async () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  await p.t.healthy();
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  p.approve(s, a);
  const request = { slot: 'production', permissionGroup: 'Workers Scripts Write', ref: a.target } as const;
  await refused('GATE_DENIED', () => p.t.authority.lease(s, request));
  let kept: { use(f: (m: string) => unknown): Promise<unknown> } | null = null;
  await p.engine.dispatch(s, a, async (c) => {
    const lease = await c.lease('Workers Scripts Write');
    kept = lease;
    assert.equal(await lease.use((m) => m.includes('-production-g1')), true);
    await refused('GATE_DENIED', () => c.lease('DNS Write', p.target(s, 'www')));
    await refused('GATE_DENIED', () => p.t.authority.lease(s, { ...request, slot: 'development' }));
    await refused('GATE_DENIED', () => c.lease('Workers Scripts Write', p.target(s, 'web')));
    p.stop = true;
    await refused('GATE_DENIED', () => lease.use(() => 1));
    p.stop = false;
  });
  await refused('GATE_DENIED', () => p.t.authority.lease(s, request));
  await refused('GATE_DENIED', () => kept!.use(() => 1));
  assert.deepEqual((['L', 'R', 'S', 'D', 'H', 'X'] as const).map((r) => slotFor(r, 'development')), [null, 'read', 'sensitive-read', 'development', 'development', 'destructive']);
  assert.deepEqual((['H', 'X'] as const).map((r) => slotFor(r, 'preview')), ['production', 'destructive']);
});

test('a sensitive read needs the entitlement and a grant for this session, target and time', async () => {
  const p = new SyntheticPolicy('alpha');
  const s = p.session('observer', { entitlements: ['sensitive-read'], expiresAt: new Date(p.t.clock.now() + 120 * MINUTE).toISOString() });
  const project = p.t.authority.resolve(s, { kind: 'project', alias: 'alpha-stage' }).ref;
  const gate = sensitiveReads(p.engine, project);
  const look = (view: 'tokenHealth' | 'permissions'): unknown => inspectIdentity(p.t.authority, s, { view }, gate);
  await refused('GATE_DENIED', () => look('tokenHealth'));
  p.approve(s, { operation: 'identity.inspect/tokenHealth', target: project });
  assert.ok(look('tokenHealth'));
  assert.ok(look('tokenHealth'), 'a read changes nothing, so its grant lasts until it expires');
  await refused('GATE_DENIED', () => look('permissions'));
  p.t.clock.advance(60 * MINUTE);
  await refused('GATE_DENIED', () => look('tokenHealth'));
});

test('decisions, requests and refusals show no credential, provider id or caller text', async () => {
  const { p, s, action, request } = ready('production');
  const seen: unknown[] = [request, p.engine.authorize(s, action, digestOf(p, action)), p.engine.discover(s)];
  for (const text of [CANARY, 'https://example.invalid/x']) for (const a of [{ operation: text, target: text }, { ...action, planRef: text }, { ...action, target: text }]) {
    seen.push(p.engine.authorize(s, a, text));
    try { await p.engine.dispatch(s, a, p.effect); } catch (e) { seen.push(e); }
  }
  const ids = [...p.t.directory.values()].map((o) => o.id);
  for (const v of seen) for (const f of [CANARY, 'example.invalid', '-ref:', ...ids]) assert.ok(!`${JSON.stringify(v)}${inspect(v, { depth: 9 })}`.includes(f));
});

test('an engine takes only a compiled catalogue', () => {
  const p = new SyntheticPolicy('alpha');
  const real = compileCatalog([syntheticFragment], { ungated: true });
  assert.throws(() => new PolicyEngine({ ...({} as ConstructorParameters<typeof PolicyEngine>[0]), catalog: { ...real } }), TypeError);
  assert.ok(p);
  assert.throws(() => new PolicyEngine({ ...({} as ConstructorParameters<typeof PolicyEngine>[0]), catalog: real }), /review records/);
});

test('an operation that was not reviewed, or that uses one, is neither shown nor run', async () => {
  for (const [skip, operation] of [['test.write/deploy', 'test.write/deploy'], ['test.read/helper', 'test.read/inventory']] as const) {
    const p = new SyntheticPolicy('alpha', { catalog: reviewedCatalog([syntheticFragment], [skip]) });
    const s = p.session();
    const action = operation === 'test.read/inventory' ? { operation, target: p.t.authority.resolve(s, { kind: 'project', alias: 'alpha-stage' }).ref } : p.planned(s, operation, 'api');
    assert.ok(!p.engine.discover(s).includes(operation));
    await refused('OPERATION_DISABLED', () => p.engine.dispatch(s, action, p.effect));
    assert.deepEqual(p.provider, []);
  }
  // The permit for state reads leaves it out too.
  const p = new SyntheticPolicy('alpha', { catalog: reviewedCatalog([syntheticFragment], ['test.read/settings', 'test.read/helper']) });
  const s = p.session();
  const action = p.planned(s, 'test.write/deploy', 'api');
  p.approve(s, action);
  let open: boolean | null = null;
  p.duringObserve = () => { open = p.engine.permits(s, { slot: 'read', permissionGroup: 'Workers Scripts Read', ref: action.target }); };
  await p.engine.dispatch(s, action, p.effect);
  assert.equal(open, false);
});

test('whatever changes something through an operation it uses needs a plan and runs once', async () => {
  const inventory = syntheticFragment.operations.find((o) => o.variant === 'inventory')!;
  const [H, impacts] = [{ development: 'H', preview: 'H', production: 'H' } as const, ['dns'] as const];
  const approval = { development: APPROVAL_FOR.H, preview: APPROVAL_FOR.H, production: APPROVAL_FOR.H };
  const bundle: OperationSpec = { ...inventory, variant: 'bundle', effect: 'write', uses: ['test.write/record'], impacts, risk: H, approval };
  const { operations } = syntheticCatalog();
  const only = (o: OperationSpec): Risk => riskOf({ operations }, o, 'development', 'project', null).risk;
  // Even when an entry calls itself a read of class R.
  assert.equal(only({ ...bundle, effect: 'read', impacts: [], risk: { development: 'R', preview: 'R', production: 'R' } }), 'H');
  // A Worker write may touch a route, so what uses it counts as a write to one.
  assert.equal(only({ ...inventory, uses: ['test.write/plain'] }), 'H');
  assert.equal(only({ ...inventory, uses: ['test.write/deploy'] }), 'D');
  // Risk above S without any write has no plan, and so no way to run.
  const odd = { ...syntheticFragment, operations: syntheticFragment.operations.map((o) => (o.variant === 'policies' ? { ...o, risk: H, approval } : o)) };
  const p = new SyntheticPolicy('alpha', { catalog: reviewedCatalog([odd]) });
  const s = p.session('operator', { entitlements: ['sensitive-read'] });
  await refused('PLAN_REQUIRED', () => p.engine.dispatch(s, { operation: 'test.read/policies', target: p.target(s, 'api') }, p.effect));
});

test('a Worker read opens a zone only for the read inside a zone that it registered', async () => {
  const withUse = (uses: string[]) => reviewedCatalog([{ ...syntheticFragment, operations: syntheticFragment.operations.map((o) => (o.variant === 'inventory' ? { ...o, uses: ['test.read/helper', ...uses], scope: { ...o.scope, targets: ['worker'] as const } } : o)) }]);
  const run = async (uses: string[], check: (lease: (group: string, kind: 'zone' | 'pages-project' | 'dns-record' | 'account', alias: string) => Promise<unknown>) => Promise<void>) => {
    const p = new SyntheticPolicy('alpha', { catalog: withUse(uses) });
    await p.t.healthy();
    const s = p.session();
    await p.engine.dispatch(s, { operation: 'test.read/inventory', target: p.target(s, 'api') }, (c) => check((group, kind, alias) => c.lease(group, p.t.authority.resolve(s, { kind, alias }).ref)));
  };
  await run(['test.read/record'], async (lease) => {
    assert.ok(await lease('DNS Read', 'zone', 'site'));
    // Not one record in it, not the account, and not with the permission of the Worker read.
    await refused('GATE_DENIED', () => lease('DNS Read', 'dns-record', 'www'));
    await refused('GATE_DENIED', () => lease('DNS Read', 'account', 'main'));
    await refused('GATE_DENIED', () => lease('DNS Read', 'pages-project', 'web'));
    await refused('GATE_DENIED', () => lease('Workers Scripts Read', 'zone', 'site'));
  });
  await run([], async (lease) => refused('GATE_DENIED', () => lease('DNS Read', 'zone', 'site')));

  // The look at a target's state gets the target, and no zone.
  const tried: Promise<void>[] = [];
  const p: SyntheticPolicy = new SyntheticPolicy('alpha', { catalog: withUse(['test.read/record']), policy: { observe: async (session, ref) => {
    const lease = (permissionGroup: string, at: string) => p.t.authority.lease(session, { ref: at, slot: 'read', permissionGroup });
    assert.ok(await lease('Workers Scripts Read', ref));
    tried.push(refused('GATE_DENIED', () => lease('DNS Read', p.t.authority.resolve(session, { kind: 'zone', alias: 'site' }).ref)));
    await tried.at(-1);
    return p.state.get('api')!;
  } } });
  await p.t.healthy();
  const s = p.session();
  assert.equal(await p.engine.stateOf(s, p.target(s, 'api')), p.state.get('api'));
  assert.equal(tried.length, 1);

  // A write inside a zone needs that zone as its target. Being used by something else does not open it.
  const record = syntheticFragment.operations.find((o) => o.tool === 'test.write' && o.variant === 'record')!;
  // A local write that uses it, with everything else as for the write itself.
  const { provider, permissions, projection } = syntheticFragment.operations.find((o) => o.variant === 'inventory')!;
  const composed = { ...record, tool: 'test.compose', provider, permissions, projection, uses: ['test.read/helper', 'test.write/record'], scope: { ...record.scope, boundary: 'project' as const, targets: ['worker'] as const } };
  const q = new SyntheticPolicy('alpha', { catalog: reviewedCatalog([{ ...syntheticFragment, operations: [...syntheticFragment.operations, composed] }]) });
  await q.t.healthy();
  const t = q.session(), action = q.planned(t, 'test.compose/record', 'api');
  q.approve(t, action);
  const zone = q.t.authority.resolve(t, { kind: 'zone', alias: 'site' }).ref;
  const open = await q.engine.dispatch(t, action, async (c) => {
    const may = (permissionGroup: string, ref: string): boolean => (['read', 'development', 'production'] as const).some((slot) => q.engine.permits(t, { slot, permissionGroup, ref }));
    return [may('DNS Write', c.target.ref), may('DNS Write', zone)];
  });
  assert.deepEqual(open, [true, false]);
});

test('a plan runs once whoever asks, and all costs together stay inside the budget', async () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const [one, two] = [p.session(), p.session()];
  const first = p.planned(one, 'test.write/deploy', 'api', { estimatedCost: { currency: 'USD', amount: '4' } });
  p.approve(one, first);
  const dearer = p.planned(two, 'test.write/deploy', 'api', { estimatedCost: { currency: 'USD', amount: '1.0001' } });
  const last = p.planned(two, 'test.write/deploy', 'api', { estimatedCost: { currency: 'USD', amount: '1' } });
  for (const a of [dearer, last]) p.approve(two, a);
  await p.engine.dispatch(one, first, p.effect);
  await refused('COST_OVER_BUDGET', () => p.engine.dispatch(two, dearer, p.effect));
  await p.engine.dispatch(two, last, p.effect);
  assert.equal(p.effects, 2);

  const store = new MemoryReservationStore();
  const r = { nonce: 'a', planRef: 'p', project: 'x', environment: 'y', cost: { currency: 'USD', amount: '0' }, budgetMicroUsd: 0 } as Parameters<MemoryReservationStore['consume']>[0];
  assert.deepEqual([await store.consume(r), await store.consume({ ...r, nonce: 'b' }), await store.consume({ ...r, planRef: 'q' }), await store.consume({ ...r, nonce: 'b', planRef: 'q' })], ['consumed', 'already-used', 'already-used', 'consumed']);
});

test('what was reserved is what runs, even if the plan store changes its answer', async () => {
  const { p, s, action } = ready('production');
  const a = p.plans.get(action.planRef)!;
  const b = { ...a, afterDigest: sha256('something else') };
  p.plans.set(a.ref, b);
  p.approve(s, action);
  p.plans.set(a.ref, a);
  let n = 0;
  p.duringObserve = () => { if (++n === 2) p.plans.set(a.ref, b); };
  await refused('PLAN_INVALID', () => p.engine.dispatch(s, action, p.effect));
  assert.equal(p.effects, 0);
  await refused('APPROVAL_USED', () => p.engine.dispatch(s, action, p.effect));
});

test('a clock that is set back does not revive an approval', async () => {
  class Corrected extends ManualClock { back = 0; override now(): number { return super.now() - this.back; } }
  const clock = new Corrected();
  const p = new SyntheticPolicy('alpha', { environment: 'production', clock });
  const s = p.session();
  const action = p.planned(s, 'test.write/deploy', 'api');
  p.approve(s, action);
  clock.advance(15 * MINUTE);
  await refused('APPROVAL_REQUIRED', () => p.engine.dispatch(s, action, p.effect));
  clock.back = 20_000;
  await refused('APPROVAL_REQUIRED', () => p.engine.dispatch(s, action, p.effect));
});

test('a check that throws has not passed', async () => {
  const fail = (): never => { throw new Error(CANARY); };
  const p = new SyntheticPolicy('alpha', { policy: { precondition: fail, recovery: fail } });
  const s = p.session('operator', { subject: 'agent:destroyer' });
  await refused('PRECONDITION', () => p.engine.dispatch(s, p.planned(s, 'test.write/deploy', 'api', { preconditions: ['state-unchanged', 'quiet'] }), p.effect));
  await refused('RECOVERY_EVIDENCE', () => p.engine.dispatch(s, p.planned(s, 'test.delete/database', 'scenes'), p.effect));
});

test('a rejection still counts between the reservation and the effect, and not after', async () => {
  const { p, s, action, request } = ready('production');
  let n = 0;
  p.duringObserve = () => { if (++n === 2) p.engine.submitApproval(p.sign(request, 'person:second', 'reject')); };
  await refused('APPROVAL_REJECTED', () => p.engine.dispatch(s, action, p.effect));
  assert.equal(p.effects, 0);
  const b = ready('production');
  await b.p.engine.dispatch(b.s, b.action, async () => { await refused('APPROVAL_EXPIRED', () => b.p.engine.submitApproval(b.p.sign(b.request, 'person:second', 'reject'))); });
});

test('one subject cannot take every open request', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const ask = (s: TrustedSession): ApprovalRequest => { const a = p.planned(s, 'test.write/deploy', 'api'); return p.engine.requestApproval(s, a, digestOf(p, a)); };
  for (let i = 0; i < 100; i++) ask(p.session());
  assert.throws(() => ask(p.session()), (e) => e instanceof PolicyRefusal && e.code === 'APPROVAL_UNAVAILABLE');
  assert.ok(ask(p.session('operator', { subject: 'agent:other' })));
  p.t.clock.advance(15 * MINUTE);
  assert.ok(ask(p.session()));
});

test('a lease from a finished dispatch opens nothing, also during the next one', async () => {
  const p = new SyntheticPolicy('alpha');
  await p.t.healthy();
  const s = p.session();
  const action = { operation: 'test.read/settings', target: p.target(s, 'api') };
  const kept = await p.engine.dispatch(s, action, async (c) => { assert.ok(await c.lease('Workers Scripts Read')); return c.lease; });
  await p.engine.dispatch(s, action, async () => { await refused('NO_CREDENTIAL', () => kept('Workers Scripts Read')); });
});
