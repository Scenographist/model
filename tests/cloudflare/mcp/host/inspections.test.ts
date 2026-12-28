// The 13 checks of each identity view through the real server, policy and ledger, and the credentials that change while a client is connected.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditedPolicy, Ledger, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { MemoryReservationStore, PolicyEngine, SignedApprovalVerifier } from '../../../../src/cloudflare/identity/policy/index.ts';
import { APPROVAL_SCHEMA, signApproval } from '../../../../src/cloudflare/identity/policy/approvals.ts';
import { syntheticCatalog } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { seededIds, syntheticKey, SyntheticTenant } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import type { BrokerPort, Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { auditedReads, enginePolicy, HostSessions, ledgerAudit, profileBudget } from '../../../../src/cloudflare/mcp/server/host.ts';
import { identityBroker } from '../../../../src/cloudflare/mcp/server/identity.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { type Ask, checkInspections, INSPECT_CHECKS, type View } from '../../verification/conformance/inspections.ts';

/** A host for one tenant, as the launcher would connect it. */
async function host(t: SyntheticTenant, wrap: (b: BrokerPort) => BrokerPort = (b) => b) {
  const { authority, clock, profile } = t, catalog = syntheticCatalog(), ids = seededIds('identity host'), plan = () => null;
  const ledger: Ledger = await Ledger.open({ store: new MemoryJournal(), project: profile.project, environment: profile.environment, clock, elapsed: () => clock.now(), ids });
  const engine = new PolicyEngine({
    authority, catalog, clock, ids, plan, reservations: new MemoryReservationStore(), observe: async () => { throw new Error('nothing here has a state'); }, recovery: () => false, stopped: () => false, destructiveSubjects: [],
    verifier: new SignedApprovalVerifier([{ keyId: 'person-owner', approver: 'person:owner', publicKey: syntheticKey('person:owner').publicKey }]),
  });
  const sessions = new HostSessions(authority, clock), audited = new AuditedPolicy({ engine, ledger, authority, clock, plan });
  const broker = auditedReads({ audited, sessions, catalog, clock, read: wrap(identityBroker({ authority, engine, sessions, clock, auditRef: () => 'ref_identity-record-000' })) }), registry = compileRegistry(fromCatalog(catalog, profile.environment));
  return { ledger, connect: (real: TrustedSession) => {
    const { port } = sessions.open(real), gateway = new Gateway({ registry, session: port, policy: enginePolicy({ engine, authority, catalog, sessions, plan }), broker, audit: ledgerAudit(ledger, () => authority.challenge().policyRevision), clock, budget: profileBudget({ authority, sessions, clock }), newId: ids });
    const target = authority.resolve(real, { kind: 'project', alias: authority.profile(real).project }).ref; let n = 0;
    return {
      ask: async (view: string): Promise<Result> => (await gateway.invoke('identity_inspect', { v: 1, requestId: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, view, target })).result,
      approve: (view: View): void => {
        const request = engine.requestApproval(real, { operation: `identity.inspect/${view}`, target }, null);
        engine.submitApproval(signApproval('person-owner', syntheticKey('person:owner').privateKey, { schema: APPROVAL_SCHEMA, request, approver: 'person:owner', decision: 'approve', decidedAt: new Date(clock.now()).toISOString() } as Parameters<typeof signApproval>[2]));
      },
    };
  } };
}
const throughHost = (wrap?: (b: BrokerPort) => BrokerPort): Ask => async (t, session, { view }, approved) => {
  const h = await host(t, wrap), c = h.connect(session);
  if (approved && view !== 'profile') try { c.approve(view); } catch { /* What may not be asked cannot be approved either. */ }
  const r = await c.ask(view);
  if (r.status === 'ok') return r.data;
  const reason = h.ledger.records.findLast((x) => x.reason !== null)?.reason;
  throw Object.assign(new Error('refused'), { code: reason, reply: r, records: h.ledger.records });
};

/** What the ledger says. A view that this session may not use is not offered to it, so it looks like one that does not exist. */
const HOST_SAYS = { 'nobody approved it': ['APPROVAL_REQUIRED'], 'the session lacks the right': ['UNKNOWN_OPERATION'], 'the profile does not list it': ['UNKNOWN_OPERATION'], 'the profile lists it for less risk': ['UNKNOWN_OPERATION'], 'a view that does not exist': ['OTHER'] };

test('all 13 checks of the three views hold through the host', async () => {
  const rows = await checkInspections(throughHost(), undefined, HOST_SAYS);
  assert.equal(rows.length, 3 * INSPECT_CHECKS.length);
  assert.deepEqual(rows.filter((r) => r.problems.length).map((r) => [r.operation, r.check, ...r.problems]), []);
});

test('an adapter that remembers its last answer is found', async () => {
  let last: Result | undefined;
  const rows = await checkInspections(throughHost((b) => ({ call: async (e, s, x) => { const r = await b.call(e, s, x); if (r.status === 'ok') last ??= r; return last ? { ...last, requestId: r.requestId } : r; } })), undefined, HOST_SAYS);
  assert.ok(rows.some((r) => r.problems.length));
});

const CHANGES: readonly [string, (t: SyntheticTenant) => void, Result['status']?][] = [
  ['its credential is rotated', (t) => { t.vault.rotate(t.profile.credentialRefs.read.ref, t.clock.now() + 3_600_000); }],
  ['its credential is revoked', (t) => { t.authority.revokeCredential('read'); }],
  ['its agent is revoked', (t) => { t.authority.revokeSubject('agent:synthetic-builder'); }],
  // Without a policy in force, no decision can be recorded, and what cannot be recorded is not answered.
  ['its profile is revoked', (t) => { t.authority.revokeProfile(); }, 'unavailable'],
  ['its session runs out', (t) => { t.clock.advance(3_600_000); }],
];
for (const [name, change, status = 'denied'] of CHANGES) test(`a connected client gets nothing more once ${name}`, async () => {
  const t = new SyntheticTenant('alpha', { profile: { allowedOps: ['profile', 'permissions', 'tokenHealth'].map((variant) => ({ operation: 'identity.inspect', variant, maxRisk: 'S' as const })) } }), h = await host(t), c = h.connect(t.session({ entitlements: ['sensitive-read'] }));
  c.approve('permissions'); c.approve('tokenHealth');
  for (const view of ['profile', 'permissions', 'tokenHealth']) assert.equal((await c.ask(view)).status, 'ok', view);
  change(t);
  for (const view of ['profile', 'permissions', 'tokenHealth']) { const r = await c.ask(view); assert.deepEqual([r.status, r.data], [status, undefined], view); }
  assert.deepEqual(t.calls, [], 'nobody asked the provider');
});
