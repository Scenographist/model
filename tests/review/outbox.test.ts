import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildBundle } from '../../src/ci/index.ts';
import { NO_JOBS, ProcessJobs, proveIsolation } from '../../src/execution/index.ts';
import type { EngineeringReceipt } from '../../src/execution/index.ts';
import type { ExternalRequest, HumanApproval } from '../../src/orchestration/index.ts';
import { buildPacket, FakeTransport, MAX_ACTION_MS, Outbox, render } from '../../src/review/index.ts';
import type { ActionRequest, PacketInput, Proposal } from '../../src/review/index.ts';
import { recordDigest, sha256 } from '../../src/policy/index.ts';
import { load, SKIP } from '../admission/helpers.ts';
import { kit } from '../ci/helpers.ts';
import { shop, SRC as REAL_SRC, TEST as REAL_TEST } from '../execution/helpers.ts';
import { bench, GEO, HUMAN, MINUTE } from '../orchestration/helpers.ts';
import { ciFor, packetInput, PATCH, receiptFor, REPO, reviewOf, SRC, TEST } from './helpers.ts';

/** A leased subtask, a packet for it, and a fake destination. */
async function desk(patch = PATCH, receiptOf: (base: string) => EngineeringReceipt = (base) => receiptFor(patch, { baseSha: base, sealed: { outcome: 'pass', verifiedBy: 'verifier-1' } }), base?: string, over: Partial<PacketInput> = {}) {
  const b = await bench();
  const baseSha = base ?? b.repo.head;
  const plan = b.api.decompose({ schema: b.api.TASK_SCHEMA, id: 'units', baseSha, taskClass: 'routine', domains: [], paths: [SRC, TEST], actions: ['propose_patch'] }, b.roles);
  const { key, qualification } = b.register({ plan, functions: { 'units-1': 'geometry' } });
  const claimed = b.supervisor.claim(key, 'units-1', GEO, 30 * MINUTE);
  assert.ok(claimed.granted);
  const { lease } = claimed;
  const receipt = receiptOf(baseSha);
  const s = { tip: baseSha, input: packetInput(patch, { receipt, baseCi: ciFor({}, baseSha), reviews: [reviewOf(receipt, patch)], requiredRoles: qualification.assignments[0]!.reviewers, issue: { ...packetInput().issue, number: 16 }, ...over }) };
  const packet = buildPacket(s.input);
  const transport = new FakeTransport();
  const outbox = new Outbox({ supervisor: b.supervisor, clock: b.clock, transport, destination: { repository: REPO, baseBranch: 'main' }, baseShaNow: () => s.tip, rebuild: () => buildPacket(s.input) });
  const propose = (ttlMs = 20 * MINUTE): Proposal => outbox.propose({ packet, lease, scope: b.scope, planDigest: qualification.planDigest, headBranch: plan.subtasks[0]!.branch, ttlMs });
  /** What a named person does, outside this program. */
  const approve = (p: Proposal, change: Partial<HumanApproval> = {}): HumanApproval => {
    const a = { schema: b.api.APPROVAL_SCHEMA, approver: HUMAN, requestDigest: b.api.requestDigest(p.external), expiresAt: b.clock.now() + 10 * MINUTE, ...change };
    b.s.approved.add(b.api.digest(a));
    return a;
  };
  return { b, s, key, lease, packet, transport, outbox, propose, approve, patch: Buffer.from(patch) };
}
const reasonOf = (r: ReturnType<Outbox['send']>): string => (r.sent ? 'sent' : r.reason);

describe('outbox', { skip: SKIP }, () => {
  it('simulates one approved draft, once', async () => {
    const d = await desk();
    const p = d.propose();
    const approval = d.approve(p);
    const r = d.outbox.send(d.lease, p, d.patch, approval);
    assert.ok(r.sent && r.simulated);
    assert.deepEqual(d.transport.sent, [p.request]);
    assert.deepEqual([p.request.draft, p.request.action, p.request.actor, p.request.repository], [true, 'open_pr', GEO, REPO]);
    assert.equal(p.request.bodySha256, sha256(render(d.packet)));
    assert.equal(reasonOf(d.outbox.send(d.lease, p, d.patch, approval)), 'approval-used');
    assert.equal(d.transport.sent.length, 1);
  });

  it('spends nothing and sends nothing when anything changed', async () => {
    const d = await desk();
    const p = d.propose();
    const approval = d.approve(p);
    const { b, s } = d;
    const send = (proposal = p, patch = d.patch, a = approval) => reasonOf(d.outbox.send(d.lease, proposal, patch, a));
    /** A request edited by somebody who also fixes up the digest the broker sees. */
    const forged = (request: Partial<ActionRequest>, external: Partial<ExternalRequest> = {}): Proposal => {
      const next = { ...p.request, ...request };
      return { ...p, request: next, external: { ...p.external, payloadDigest: recordDigest(next), ...external } };
    };
    assert.equal(send(p, Buffer.from(PATCH.replace('0.3048', '0.3049'))), 'payload-changed');
    assert.equal(send({ ...p, body: `${p.body}\nmore` }), 'payload-changed');
    assert.equal(send({ ...p, request: { ...p.request, title: 'Other' } }), 'payload-changed');
    assert.equal(send(forged({ title: 'Other' })), 'no-approval', 'the approval was for other bytes');
    assert.equal(send(forged({ expiresAt: p.request.expiresAt + 1 })), 'no-approval');
    assert.equal(send(forged({ repository: 'example/other' })), 'target-changed');
    assert.equal(send(forged({ repository: 'example/other' }, { repository: 'example/other' })), 'target-changed');
    assert.equal(send(forged({ baseBranch: 'release' })), 'target-changed');
    assert.equal(send(forged({ issue: 5 })), 'target-changed');
    assert.equal(send(forged({ headBranch: 'main' }, { target: 'main' })), 'not-own-branch');
    assert.equal(send(forged({ draft: false as never })), 'action-not-permitted');
    assert.equal(send(forged({ action: 'merge' as never }, { action: 'merge' })), 'action-not-permitted');
    assert.equal(send(forged({ actor: 'agent-cad-1' }, { agentId: 'agent-cad-1' })), 'actor-changed');
    assert.equal(send(forged({ leaseEpoch: 2 }, { leaseEpoch: 2 })), 'stale-lease');

    s.tip = 'd'.repeat(40);
    assert.equal(send(), 'base-moved');
    s.tip = 'main';
    assert.equal(send(), 'base-moved');
    s.tip = p.request.baseSha;
    const input = s.input;
    s.input = { ...input, reviews: [{ ...input.reviews[0]!, verdict: 'reject' }] };
    assert.equal(send(), 'evidence-changed');
    s.input = { ...input, baseCi: ciFor({ conclusion: 'incomplete' }, p.request.baseSha) };
    assert.equal(send(), 'evidence-changed');
    s.input = { ...input, risks: ['Another risk.'] };
    assert.equal(send(), 'evidence-changed');
    s.input = input;

    assert.equal(send(p, d.patch, { ...approval, approver: 'agent-cad-1' }), 'approver-not-separate');
    assert.equal(send(p, d.patch, d.approve(p, { approver: 'stranger' })), 'approver-not-human');
    assert.equal(send(p, d.patch, d.approve(p, { expiresAt: b.clock.now() })), 'approval-expired');
    b.s.approved.clear();
    assert.equal(send(), 'untrusted-approval', 'withdrawn by the person');
    assert.equal(d.transport.sent.length, 0);
    d.approve(p);
    assert.equal(send(), 'sent', 'none of that used the approval up');
  });

  it('ends with the lease, the proposal and the emergency stop', async () => {
    const late = await desk();
    const p = late.propose(MINUTE);
    const a = late.approve(p);
    late.b.clock.advance(MINUTE);
    assert.equal(reasonOf(late.outbox.send(late.lease, p, late.patch, a)), 'proposal-expired');

    const after = async (act: (d: Awaited<ReturnType<typeof desk>>) => void) => {
      const d = await desk();
      const q = d.propose();
      const approval = d.approve(q);
      act(d);
      const reason = reasonOf(d.outbox.send(d.lease, q, d.patch, approval));
      assert.equal(d.transport.sent.length, 0);
      return reason;
    };
    assert.equal(await after((d) => d.b.supervisor.revoke(GEO)), 'stale-lease');
    assert.equal(await after((d) => { d.b.s.stop = true; }), 'emergency-stop');
    assert.equal(await after((d) => d.b.supervisor.halt(d.lease)), 'stale-lease');
    assert.equal(await after((d) => { d.b.supervisor.halt(d.lease); assert.ok(d.b.supervisor.claim(d.key, 'units-1', GEO, MINUTE).granted); }), 'stale-lease');
    assert.equal(await after((d) => d.b.authority.evaluations.clear()), 'evaluations-withdrawn');
  });

  it('proposes only a ready packet, for its own place, for at most an hour', async () => {
    const d = await desk();
    const base = { packet: d.packet, lease: d.lease, scope: d.b.scope, planDigest: 'a'.repeat(64), headBranch: 'agent/x', ttlMs: MINUTE };
    const refuses = (code: string, over: object): void => { assert.throws(() => d.outbox.propose({ ...base, ...over }), { code }); };
    refuses('packet-blocked', { packet: buildPacket({ ...d.s.input, baseCi: null }) });
    refuses('packet-altered', { packet: { ...d.packet, risks: ['none'] } });
    refuses('actor-mismatch', { lease: { ...d.lease, agentId: 'agent-geometry-2' } });
    refuses('invalid-expiry', { ttlMs: MAX_ACTION_MS + 1 });
    refuses('destination-mismatch', { scope: { ...d.b.scope, repository: 'example/other' } });
    refuses('destination-mismatch', { scope: { ...d.b.scope, issue: 7 } });
  });

  it('accepts no other transport', async () => {
    const d = await desk();
    const options = { supervisor: d.b.supervisor, clock: d.b.clock, destination: { repository: REPO, baseBranch: 'main' }, baseShaNow: () => '', rebuild: () => d.packet };
    for (const transport of [{ deliver: () => {}, sent: [] }, Object.create(FakeTransport.prototype) as object, null]) assert.throws(() => new Outbox({ ...options, transport: transport as never }), { code: 'transport-not-permitted' });
  });
});

const isolated = SKIP ? false : (await proveIsolation(new ProcessJobs((await load()).product))).qualified;
describe('the whole path', { skip: SKIP || (isolated ? false : 'no strict sandbox on this host') }, () => {
  it('goes from a sandboxed repair and collected CI to one simulated draft', async () => {
    const shop1 = await shop();
    const { receipt, patch } = await shop1.engineering.submit(shop1.submission({ writer: GEO }));
    assert.equal(receipt.outcome, 'verified');
    const ci = await kit(shop1.repo.head);
    const delivery = await ci.deliver(ci.good());
    const baseCi = buildBundle(ci.ci, ci.input(delivery.digests, [delivery.root], { synthetic: true }));
    assert.equal(baseCi.conclusion, 'synthetic');
    const d = await desk(patch!.toString(), () => receipt, shop1.repo.head, { baseCi });
    assert.deepEqual([d.packet.state, d.packet.blockers, d.packet.files.map((f) => f.path)], ['ready-for-owner', [], [REAL_SRC, REAL_TEST]]);
    const p = d.propose();
    assert.equal(reasonOf(d.outbox.send(d.lease, p, d.patch, d.approve(p))), 'sent');

    const without = await shop({ jobs: NO_JOBS });
    const refused = await without.engineering.submit(without.submission({ writer: GEO }));
    const blocked = buildPacket({ ...d.s.input, receipt: refused.receipt });
    assert.ok(blocked.blockers.includes('not-verified'), 'no sandbox, no packet');
  });
});
