import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import type { ExternalRequest, HumanApproval, Lease, Supervisor } from '../orchestration/index.ts';
import { deepFreeze, HEX40, recordDigest, sha256 } from '../policy/index.ts';
import type { ReviewPacket } from './packet.ts';
import { render } from './packet.ts';

export const ACTION_SCHEMA = 'sceno.model.action-request/v1';
/** Longest time between a proposal and its use. */
export const MAX_ACTION_MS = 60 * 60 * 1000;

/** Everything one external action would do. An approval covers this record as a whole, by digest. */
export interface ActionRequest {
  readonly schema: string;
  readonly action: 'open_pr';
  readonly draft: true;
  readonly repository: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly headBranch: string;
  readonly issue: number;
  readonly runId: string;
  readonly subtaskId: string;
  readonly actor: string;
  readonly leaseEpoch: number;
  readonly title: string;
  readonly bodySha256: string;
  readonly patchDigest: string;
  /** The tree the branch head must hold. A real transport has to check that before it sends anything. */
  readonly resultTree: string | null;
  readonly packetDigest: string;
  readonly expiresAt: number;
}
export interface Proposal {
  readonly request: ActionRequest;
  /** What the product's broker decides on. Its payload digest is the digest of `request`. */
  readonly external: ExternalRequest;
  readonly body: string;
}
export interface Destination { readonly repository: string; readonly baseBranch: string }

/** Records what would have been sent. There is no other transport, and this one has no network code. */
export class FakeTransport {
  readonly #sent: ActionRequest[] = [];
  static is(value: unknown): value is FakeTransport {
    return typeof value === 'object' && value !== null && #sent in value;
  }
  deliver(request: ActionRequest): void {
    this.#sent.push(deepFreeze(structuredClone(request)));
  }
  get sent(): readonly ActionRequest[] {
    return [...this.#sent];
  }
}
const recordSimulation = FakeTransport.prototype.deliver;

export interface OutboxOptions {
  readonly supervisor: Supervisor;
  readonly clock: Clock;
  readonly transport: FakeTransport;
  readonly destination: Destination;
  /** The tip of the destination branch now, from a trusted reader. */
  readonly baseShaNow: () => string;
  /** Builds the packet again from today's evidence, so that a withdrawn review or revoked CI is noticed. */
  readonly rebuild: () => ReviewPacket;
}
export type SendAnswer = { readonly sent: true; readonly simulated: true; readonly approvalDigest: string } | { readonly sent: false; readonly reason: string };

/**
 * Drafts one external action and simulates sending it. The product's broker
 * holds the approval to one use. Just before that, this class checks that the
 * thing approved is still the thing that would happen.
 */
export class Outbox {
  readonly #o: OutboxOptions;

  constructor(options: OutboxOptions) {
    if (!FakeTransport.is(options.transport)) throw new Refusal('transport-not-permitted', 'only the fake transport exists');
    this.#o = { ...options, destination: { ...options.destination } };
  }

  propose(o: { readonly packet: ReviewPacket; readonly lease: Lease; readonly ttlMs: number }): Proposal {
    const { packet, lease } = o;
    if (packet.state !== 'ready-for-owner') throw new Refusal('packet-blocked', packet.blockers);
    if (!intact(packet)) throw new Refusal('packet-altered', 'the packet does not match its digest');
    if (packet.writer !== lease.agentId) throw new Refusal('actor-mismatch', 'the lease belongs to somebody else');
    if (!Number.isSafeInteger(o.ttlMs) || o.ttlMs < 1 || o.ttlMs > MAX_ACTION_MS) throw new Refusal('invalid-expiry', 'a proposal lasts at most an hour');
    // Place, branch and paths come from the registered plan, not from the caller.
    const plan = this.#o.supervisor.assignment(lease);
    if (!plan.granted) throw new Refusal('stale-lease', plan.reason);
    const { scope, planDigest, branch } = plan;
    if (packet.baseSha !== plan.baseSha || !packet.files.every((f) => plan.paths.includes(f.path))) throw new Refusal('packet-out-of-plan', 'the packet does not belong to the leased subtask');
    if (scope.repository !== this.#o.destination.repository || packet.issue.repository !== scope.repository || packet.issue.number !== scope.issue) throw new Refusal('destination-mismatch', 'the packet is for another place');
    const body = render(packet);
    const request: ActionRequest = {
      schema: ACTION_SCHEMA, action: 'open_pr', draft: true, repository: scope.repository, baseBranch: this.#o.destination.baseBranch, baseSha: packet.baseSha, headBranch: branch, issue: scope.issue, runId: scope.runId,
      subtaskId: lease.subtaskId, actor: lease.agentId, leaseEpoch: lease.epoch, title: packet.title, bodySha256: sha256(body), patchDigest: packet.patchDigest, resultTree: packet.resultTree, packetDigest: packet.digest, expiresAt: this.#o.clock.now() + o.ttlMs,
    };
    return deepFreeze({
      request, body,
      external: externalOf(request, planDigest),
    });
  }

  /** Simulates the action once. Nothing is used up unless every check here passes first. */
  send(lease: Lease, proposal: Proposal, patch: Buffer, approval: HumanApproval): SendAnswer {
    // A copy, so that what is checked is what is sent.
    const { request: r, external: e, body } = structuredClone(proposal);
    const no = (reason: string): SendAnswer => ({ sent: false, reason });
    const { destination, clock, supervisor, transport } = this.#o;
    if (r.schema !== ACTION_SCHEMA || r.action !== 'open_pr' || r.draft !== true) return no('action-not-permitted');
    if (recordDigest(r) !== e.payloadDigest || sha256(body) !== r.bodySha256 || sha256(patch) !== r.patchDigest) return no('payload-changed');
    if (r.repository !== destination.repository || r.baseBranch !== destination.baseBranch) return no('target-changed');
    if (r.actor !== lease.agentId || r.subtaskId !== lease.subtaskId) return no('actor-changed');
    if (r.leaseEpoch !== lease.epoch) return no('stale-lease');
    // The approval is given for `external`, so it has to ask for exactly this request and nothing else.
    if (recordDigest(e) !== recordDigest(externalOf(r, e.planDigest))) return no('request-mismatch');
    if (!(clock.now() < r.expiresAt)) return no('proposal-expired');
    const tip = this.#o.baseShaNow();
    if (!HEX40.test(tip) || tip !== r.baseSha) return no('base-moved');
    const today = this.#o.rebuild();
    if (today.state !== 'ready-for-owner' || today.digest !== r.packetDigest) return no('evidence-changed');
    if (r.title !== today.title || r.baseSha !== today.baseSha || r.patchDigest !== today.patchDigest || r.resultTree !== today.resultTree || r.issue !== today.issue.number || r.repository !== today.issue.repository || body !== render(today)) return no('packet-mismatch');
    if ([today.writer, today.verifier, ...today.reviews.map((v) => v.reviewer)].includes(approval.approver)) return no('approver-not-separate');
    const answer = supervisor.external(lease, e, [approval], { simulated: true });
    if (!answer.granted || !answer.approvalDigest) return no(answer.reason);
    // The approval is spent before the delivery. If delivery fails, a person must approve again.
    recordSimulation.call(transport, r);
    return { sent: true, simulated: true, approvalDigest: answer.approvalDigest };
  }
}

/** The one broker request that stands for an action request. */
const externalOf = (r: ActionRequest, planDigest: string): ExternalRequest => ({
  agentId: r.actor, action: r.action, subtaskId: r.subtaskId, target: r.headBranch, planDigest, leaseEpoch: r.leaseEpoch, payloadDigest: recordDigest(r), draft: r.draft, repository: r.repository, issue: r.issue, runId: r.runId,
});

function intact(p: ReviewPacket): boolean {
  const { digest, ...body } = p;
  return recordDigest(body) === digest;
}
