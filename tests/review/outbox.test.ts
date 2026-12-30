import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DecisionReader } from '../../src/admission/index.ts';
import { buildBundle } from '../../src/ci/index.ts';
import { NO_JOBS, ProcessJobs, proveIsolation } from '../../src/execution/index.ts';
import type { EngineeringReceipt } from '../../src/execution/index.ts';
import type { ExternalRequest, HumanApproval } from '../../src/orchestration/index.ts';
import { buildPacket, FakeTransport, MAX_ACTION_MS, Outbox, render } from '../../src/review/index.ts';
import type { ActionRequest, PacketInput, Proposal } from '../../src/review/index.ts';
import { recordDigest, sha256 } from '../../src/policy/index.ts';
import { load, scene, SKIP } from '../admission/helpers.ts';
import { kit } from '../ci/helpers.ts';
import { shop, SRC as REAL_SRC, TEST as REAL_TEST } from '../execution/helpers.ts';
import { bench, GEO, HUMAN, MINUTE } from '../orchestration/helpers.ts';
import { ciFor, edit, packetInput, PATCH, receiptFor, REPO, reviewOf, SRC, TEST, TRUST } from './helpers.ts';

/** A leased subtask, a packet for it, and a fake destination. */
async function desk(patch = PATCH, receiptOf: (base: string) => EngineeringReceipt = (base) => receiptFor(patch, { baseSha: base, sealed: { ...receiptFor(patch).sealed, startSha: base } }), base?: string, over: Partial<PacketInput> = {}) {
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
  const propose = (ttlMs = 20 * MINUTE): Proposal => outbox.propose({ packet, lease, ttlMs });
  /** What a named person does, outside this program. */
  const approve = (p: Proposal, change: Partial<HumanApproval> = {}): HumanApproval => {
    const a = { schema: b.api.APPROVAL_SCHEMA, approver: HUMAN, requestDigest: b.api.requestDigest(p.external), expiresAt: b.clock.now() + 10 * MINUTE, ...change };
    b.s.approved.add(b.api.digest(a));
    return a;
  };
  return { b, s, key, lease, qualification, branch: plan.subtasks[0]!.branch, packet, transport, outbox, propose, approve, patch: Buffer.from(patch) };
}
const reasonOf = (r: ReturnType<Outbox['send']>): string => (r.sent ? 'sent' : r.reason);

describe('outbox', { skip: SKIP }, () => {
  it('records a simulation without calling a replacement delivery method', async () => {
    const d = await desk(), proposal = d.propose();
    let replaced = false;
    d.transport.deliver = () => { replaced = true; };
    assert.equal(reasonOf(d.outbox.send(d.lease, proposal, d.patch, d.approve(proposal))), 'sent');
    assert.equal(replaced, false);
    assert.deepEqual(d.transport.sent, [proposal.request]);
  });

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
    assert.equal(send(forged({ title: 'Other' })), 'packet-mismatch');
    assert.equal(send(forged({ expiresAt: p.request.expiresAt + 1 })), 'no-approval');
    assert.equal(send(forged({ repository: 'example/other' })), 'target-changed');
    assert.equal(send(forged({ repository: 'example/other' }, { repository: 'example/other' })), 'target-changed');
    assert.equal(send(forged({ baseBranch: 'release' })), 'target-changed');
    assert.equal(send(forged({ issue: 5 })), 'request-mismatch');
    assert.equal(send(forged({ issue: 5 }, { issue: 5 })), 'packet-mismatch');
    assert.equal(send(forged({ headBranch: 'main' }, { target: 'main' })), 'not-own-branch');
    assert.equal(send(forged({}, { action: 'comment' })), 'request-mismatch', 'the broker would be asked about something else');
    assert.equal(send(forged({ draft: false as never })), 'action-not-permitted');
    assert.equal(send(forged({ action: 'merge' as never }, { action: 'merge' })), 'action-not-permitted');
    assert.equal(send(forged({ actor: 'agent-cad-1' }, { agentId: 'agent-cad-1' })), 'actor-changed');
    assert.equal(send(forged({ leaseEpoch: 2 }, { leaseEpoch: 2 })), 'stale-lease');

    // A person may approve what they were shown, and that was not the packet.
    const other = `${p.body}\nAlso ships a new feature.`;
    for (const [q, body] of [[forged({ bodySha256: sha256(other) }), other], [forged({ title: 'Other' }), p.body]] as const) {
      const shown = { ...q, body };
      assert.equal(send(shown, d.patch, d.approve(shown)), 'packet-mismatch');
    }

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

  it('delivers a copy that nobody can change', async () => {
    const d = await desk();
    const p = structuredClone(d.propose()) as { request: { title: string } } & Proposal;
    assert.equal(reasonOf(d.outbox.send(d.lease, p, d.patch, d.approve(p))), 'sent');
    const { title } = d.packet;
    p.request.title = 'Other';
    assert.equal(d.transport.sent[0]!.title, title);
    assert.throws(() => { (d.transport.sent[0] as { title: string }).title = 'Other'; }, TypeError);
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
    const base = { packet: d.packet, lease: d.lease, ttlMs: MINUTE };
    const refuses = (code: string, over: object): void => { assert.throws(() => d.outbox.propose({ ...base, ...over }), { code }); };
    refuses('packet-blocked', { packet: buildPacket({ ...d.s.input, baseCi: null }) });
    refuses('packet-altered', { packet: { ...d.packet, risks: ['none'] } });
    refuses('actor-mismatch', { lease: { ...d.lease, agentId: 'agent-geometry-2' } });
    refuses('invalid-expiry', { ttlMs: MAX_ACTION_MS + 1 });
    const elsewhere = (issue: object) => ({ packet: buildPacket({ ...d.s.input, issue: { ...d.s.input.issue, ...issue } }) });
    refuses('destination-mismatch', elsewhere({ repository: 'example/other' }));
    refuses('destination-mismatch', elsewhere({ number: 7 }));
    const receipt = receiptFor(PATCH);
    refuses('packet-out-of-plan', { packet: buildPacket(packetInput(PATCH, { receipt, reviews: d.s.input.requiredRoles.map((role) => reviewOf(receipt, PATCH, { role, reviewer: `agent-${role}-1` })) })) });
    const wide = PATCH + edit('shared/lens/other.mjs', '@@ -1 +1 @@\n-a\n+b\n');
    const r2 = receiptFor(wide, { baseSha: d.s.tip, sealed: { ...receiptFor(wide).sealed, startSha: d.s.tip } }, [SRC, TEST, 'shared/lens/other.mjs']);
    refuses('packet-out-of-plan', { packet: buildPacket({ ...d.s.input, receipt: r2, patch: Buffer.from(wide), scope: r2.patchFiles, reviews: [reviewOf(r2, wide)] }) });
    const p = d.outbox.propose(base);
    assert.deepEqual([p.external.target, p.external.planDigest], [d.branch, d.qualification.planDigest], 'both come from the registered plan');
    d.b.supervisor.halt(d.lease);
    refuses('stale-lease', {});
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
    const evidence = ci.good();
    const delivery = await ci.deliver(evidence);
    const authority = await scene();
    const rights = { retrieval: 'denied', evaluation: 'granted', 'repair-guidance': 'denied', training: 'denied' } as const;
    const members = evidence.flatMap(({ members }) => Object.values(members)) as Parameters<typeof authority.admit>[1][];
    const decisions = members.map((m) => authority.admit(m.schema.includes('browser') ? 'browser-receipt' : 'test-events', m, rights).decision);
    const reader = new DecisionReader(authority.options);
    const ciInput = ci.input(delivery.digests, [delivery.root], {}, {
      admission: (kind, record) => reader.checkRecord(kind, record, authority.scope({ purpose: 'evaluation', testedSha: shop1.repo.head })),
    });
    const baseCi = buildBundle(ci.ci, ciInput);
    assert.equal(baseCi.conclusion, 'independently-verified');
    let currentCi = baseCi;
    const trusted = { ...TRUST, receipt: (x: string) => shop1.engineering.issued(x), ci: (x: string) => x === currentCi.digest };
    const d = await desk(patch!.toString(), () => receipt, shop1.repo.head, { baseCi, trusted });
    const { digest: _, ...body } = receipt;
    const copy = { ...body, taskId: 'units-9' };
    assert.ok(buildPacket({ ...d.s.input, receipt: { ...copy, digest: recordDigest(copy) } }).blockers.includes('receipt-not-issued'), 'a record written by somebody else');
    assert.deepEqual([d.packet.state, d.packet.blockers, d.packet.files.map((f) => f.path)], ['ready-for-owner', [], [REAL_SRC, REAL_TEST]]);
    const p = d.propose();
    assert.equal(reasonOf(d.outbox.send(d.lease, p, d.patch, d.approve(p))), 'sent');

    const withdrawn = await desk(patch!.toString(), () => receipt, shop1.repo.head, { baseCi, trusted });
    const held = withdrawn.propose(), approval = withdrawn.approve(held);
    assert.equal(reasonOf(withdrawn.outbox.send(withdrawn.lease, held, withdrawn.patch, withdrawn.approve(held, { approver: GEO }))), 'approver-not-separate');
    authority.revoke(decisions[0]!);
    currentCi = buildBundle(ci.ci, ciInput);
    assert.ok(currentCi.checks.some(({ problems }) => problems.includes('admission-revoked')));
    withdrawn.s.input = { ...withdrawn.s.input, baseCi: currentCi };
    assert.ok(buildPacket(withdrawn.s.input).blockers.includes('ci-incomplete'));
    assert.equal(reasonOf(withdrawn.outbox.send(withdrawn.lease, held, withdrawn.patch, approval)), 'evidence-changed');
    assert.deepEqual(withdrawn.transport.sent, []);

    const without = await shop({ jobs: NO_JOBS });
    const refused = await without.engineering.submit(without.submission({ writer: GEO }));
    const blocked = buildPacket({ ...d.s.input, receipt: refused.receipt });
    assert.ok(blocked.blockers.includes('not-verified'), 'no sandbox, no packet');
  });
});
