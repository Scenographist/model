// The planner's view of the durable ledger (#84). It keeps nothing of its own:
// an entry is made from the record and the stored plan each time someone asks.
// The idea of reading planner entries back from the journal is from cf/ledger-link.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { AuditRecord, Entry as Kept, Ledger as Journal } from '../../identity/audit/index.ts';
import type { ChangePlan, Decision, Entry, EntryState, Ledger } from '../planner/index.ts';

export interface ViewOptions {
  readonly journal: Journal;
  readonly plans: { read(planRef: string): ChangePlan | null; byRefDigest(digest: string): ChangePlan | null };
  readonly projectRef: string;
  /** The planner's reference for an actor of the journal. */
  readonly actorRef: (subject: string) => string;
  /** The actor of the session, for decisions made before the host is asked. */
  readonly subject: string;
}

/** Marks the record that says why a last check stopped a plan. `planRefDigest` would claim that the plan was used. */
export const guardMark = (planRef: string): string => digestJson({ guard: planRef });
const OPERATION = /^[a-z][A-Za-z0-9-]*(\.[a-z][A-Za-z0-9-]*)+\/[a-z][A-Za-z0-9-]*$/;

export class LedgerView implements Ledger {
  readonly #o: ViewOptions;
  constructor(options: ViewOptions) { this.#o = options; }

  /** A refusal of a caller's own early check. An allowed decision is the policy engine's to record. */
  async recordDecision(d: Decision): Promise<string> {
    const { journal, subject } = this.#o;
    return journal.recordDecision({
      decision: d.outcome === 'denied' ? 'deny' : 'read', reason: d.code,
      facts: { actor: subject, operation: OPERATION.test(d.operation) ? d.operation : 'unregistered', policyRevision: d.policyRevision ?? 'none', inputDigest: digestJson({ planRef: d.planRef, requestId: d.requestId }) },
    });
  }
  async find(planRef: string): Promise<Entry | null> { const e = this.#open().byPlan(planRef); return e ? this.#entry(e) : null; }
  async get(entryRef: string): Promise<Entry | null> { const e = this.#open().entry(entryRef); return e?.facts.planRefDigest ? this.#entry(e) : null; }
  async unanswered(targetRef: string): Promise<Entry | null> {
    const ids = new Set(this.#open().records.filter((r) => r.event === 'started').map((r) => r.auditId));
    let newest: Entry | null = null;
    for (const id of ids) {
      const e = await this.get(id);
      if (e?.targetRef === targetRef && (e.code === 'APPLIED_WITHOUT_ACK' || e.code === 'NOT_APPLIED') && (e.startedAt ?? '') >= (newest?.startedAt ?? '')) newest = e;
    }
    return newest;
  }

  // Only the policy engine's own path writes here. A second one would be a second ledger.
  reserve(): never { return refuse(); }
  start(): never { return refuse(); }
  abandon(): never { return refuse(); }
  finalize(): never { return refuse(); }
  reconcile(): never { return refuse(); }

  /** What a stopped journal remembers may differ from what is on disk, so it answers nothing. */
  #open(): Journal {
    if (this.#o.journal.halted) throw new Refusal('AUDIT_UNAVAILABLE', 'the journal has to be opened again');
    return this.#o.journal;
  }
  #entry(e: Kept): Entry {
    const { facts } = e, plan = facts.planRefDigest === null ? null : this.#o.plans.byRefDigest(facts.planRefDigest);
    if (!plan?.operation) throw new Refusal('PLAN_MISSING', 'the plan of a change is not in the store');
    if (facts.beforeDigest !== plan.beforeDigest || facts.afterDigest !== plan.afterDigest || facts.operation !== plan.operation.id) throw new Refusal('PLAN_MISMATCH', 'the stored plan is not the one on record');
    const own = this.#o.journal.records.filter((r) => r.auditId === e.auditId), last = own.findLast((r) => r.event === e.status);
    const stopped = this.#o.journal.records.findLast((r) => r.inputDigest === guardMark(plan.ref));
    const { state, code } = standing(e, last ?? null, stopped?.reason ?? null);
    return {
      ref: e.auditId, projectRef: this.#o.projectRef, environment: plan.target.environment, actorRef: this.#o.actorRef(facts.actor), operation: plan.operation.id, idempotencyDigest: digestJson({ plan: plan.ref }),
      planRef: plan.ref, planDigest: plan.digest, targetRef: plan.target.ref, grantRef: facts.approvalRef ?? '', state, code, startedAt: e.startedAt, receiptDigest: e.resultDigest,
    };
  }
}
const refuse = (): never => { throw new Refusal('ILLEGAL_TRANSITION', 'only the policy engine and its ledger change an entry'); };

function standing(e: Kept, last: AuditRecord | null, stopped: string | null): { readonly state: EntryState; readonly code: string } {
  switch (e.status) {
    case 'reserved': return { state: 'reserved', code: 'RESERVED' };
    case 'started': return { state: 'pending', code: 'STARTED' };
    // The provider took it and it does not show yet, or nobody knows whether it arrived.
    case 'unknown': return e.lossReason === 'ACCEPTED_UNSEEN' ? { state: 'pending', code: 'PROPAGATING' } : { state: 'unknown', code: 'NO_ACK' };
    case 'reconciled': return { state: 'reconciled', code: e.outcome === 'not-applied' ? 'NOT_APPLIED' : 'APPLIED_WITHOUT_ACK' };
    case 'succeeded': return { state: 'succeeded', code: 'APPLIED' };
    default: {
      const code = last?.reason ?? 'OTHER';
      return { state: 'failed', code: code === 'NOT_SENT' && stopped !== null ? stopped : code === 'PROVIDER_REFUSED' ? 'PROVIDER_REJECTED' : code };
    }
  }
}
