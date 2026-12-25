// The planner's `Ledger` port on the durable journal of #84. It keeps no state
// of its own: what the planner asks for comes from the journal and from the
// stored plan. Where the two sides have different rules, the stricter one holds.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Entry as Kept, Ledger as Journal } from '../../identity/audit/index.ts';
import { ANSWERED_CODES, CHANGE_CODES } from './codes.ts';
import {
  type ChangePlan, type Decision, type Entry, type EntryState, type Environment, idempotencyOf, type Ledger, type PlanStore, type Reservation,
} from '../planner/index.ts';

export interface DurableLedgerOptions {
  readonly projectRef: string;
  /** One journal per environment, all of this project, each opened with `LEDGER_CODES`. An environment without one takes no change. */
  readonly journals: Partial<Readonly<Record<Environment, Journal>>>;
  /** Where a decision goes that names no environment. It needs a journal. */
  readonly home: Environment;
  /** Has to outlive the process too. A change whose plan is gone cannot be told, and then nothing runs. */
  readonly plans: Pick<PlanStore, 'get'>;
  /** The name in the journal, such as `agent:release-bot`, of each actor who may make a change. */
  readonly actors: ReadonlyMap<string, string>;
  /** What the changes of 30 days may cost in all, for each environment. */
  readonly budgetMicroUsd: number;
}

const NAME = /^(agent|person):[a-z0-9]+(-[a-z0-9]+)*$/;
const OPERATION = /^[a-z][A-Za-z0-9-]*(\.[a-z][A-Za-z0-9-]*)+\/[a-z][A-Za-z0-9-]*$/;
const REVISION = /^[a-z0-9][a-z0-9.-]{0,63}$/;
/** Whose writes on record are asked about later. */
const NOT_PROVEN = ['APPLIED_WITHOUT_ACK', 'NOT_APPLIED'];
const BROKER = 'broker:change-planner';
/** Refusals of the journal that leave the grant and the plan as they were. Every other one means that the journal cannot be used. */
const FOR_NOW = ['RECONCILE_FIRST', 'TARGET_QUIET', 'COST_OVER_BUDGET'];
const codeOf = (e: unknown): string | null => (e instanceof Refusal ? e.code : null);

/** The journal takes short lowercase names. A handle can have capitals, so its digest stands for it. */
export const aliasOf = (targetRef: string): string => `h-${digestJson(targetRef).slice(0, 48)}`;
const kindOf = (kind: string): string => kind.replaceAll('.', '-');
const slotOf = (plan: ChangePlan): { readonly kind: string; readonly alias: string } => ({ kind: kindOf(plan.target.kind), alias: aliasOf(plan.target.ref) });

export class DurableLedger implements Ledger {
  readonly #o: DurableLedgerOptions;
  readonly #journals: readonly Journal[];
  readonly #refs: ReadonlyMap<string, string>;
  /** Grants that a call is using just now, with its plan. Two journals cannot see each other's. */
  readonly #inUse = new Map<string, string>();

  constructor(options: DurableLedgerOptions) {
    const { journals, home, actors } = options;
    const given = Object.entries(journals).filter((x): x is [string, Journal] => x[1] !== undefined);
    if (!journals[home]) throw new TypeError('the home environment needs a journal');
    if (given.some(([environment, j]) => j.environment !== environment) || new Set(given.map(([, j]) => j.project)).size !== 1) throw new TypeError('the journals are not those of one project');
    // Without the codes an accepted write would look like a lost one, and later like one that never came.
    if (given.some(([, j]) => ![...CHANGE_CODES].every((c) => j.knows(c)) || ![...ANSWERED_CODES].every((c) => j.answers(c)))) throw new TypeError('every journal has to be opened with LEDGER_CODES');
    // Two actors with one name would be one actor in every check that keeps them apart.
    if ([...actors.values()].some((n) => !NAME.test(n) || n.length > 80) || new Set(actors.values()).size !== actors.size) throw new TypeError('every actor needs a name of its own');
    this.#o = { ...options, actors: new Map(actors) };
    this.#journals = given.map(([, j]) => j);
    this.#refs = new Map([...actors].map(([ref, name]) => [name, ref]));
  }

  async recordDecision(d: Decision): Promise<string> {
    const journal = d.environment === null ? this.#o.journals[this.#o.home]! : this.#journal(d.environment);
    return journal.recordDecision({
      decision: d.outcome === 'allowed' ? 'approved' : 'deny', reason: d.code,
      facts: {
        actor: this.#o.actors.get(d.actorRef) ?? 'agent:unregistered', operation: OPERATION.test(d.operation) && d.operation.length <= 100 ? d.operation : 'unregistered',
        policyRevision: d.policyRevision !== null && REVISION.test(d.policyRevision) ? d.policyRevision : 'none',
        // Not as `planRefDigest`: in the journal that uses the plan up.
        targetAlias: d.targetRef === null ? null : aliasOf(d.targetRef), rollbackRef: d.planRef,
      },
    });
  }

  async reserve(e: Omit<Entry, 'ref' | 'state' | 'code' | 'startedAt' | 'receiptDigest'>): Promise<Reservation> {
    // A journal knows only its own grants, and a grant counts once in the whole project.
    if ((this.#inUse.get(e.grantRef) ?? e.planRef) !== e.planRef || this.#open().some((j) => j.environment !== e.environment && j.usedApproval(e.grantRef))) return { status: 'grant-used' };
    this.#inUse.set(e.grantRef, e.planRef);
    try { return await this.#reserve(e); } finally { this.#inUse.delete(e.grantRef); }
  }
  async #reserve(e: Omit<Entry, 'ref' | 'state' | 'code' | 'startedAt' | 'receiptDigest'>): Promise<Reservation> {
    const actor = this.#o.actors.get(e.actorRef);
    if (e.projectRef !== this.#o.projectRef || actor === undefined) throw new Refusal('NOT_REGISTERED', 'the project or the actor has no place in this ledger');
    const plan = await this.#plan(e.planRef);
    if (plan.digest !== e.planDigest || plan.target.ref !== e.targetRef || plan.target.environment !== e.environment || plan.operation?.id !== e.operation || e.idempotencyDigest !== idempotencyOf(plan.ref)) throw new Refusal('PLAN_MISMATCH', 'the stored plan is another one');
    const journal = this.#journal(e.environment);
    const cost = plan.estimatedCost;
    let id: string | null;
    try {
      id = await journal.reserve({
        approvalRef: e.grantRef, nonce: e.grantRef, bindingDigest: digestJson(e), planRef: plan.ref, planDigest: plan.digest, subject: actor, project: journal.project, environment: e.environment, operation: e.operation,
        target: slotOf(plan) as never, policyRevision: plan.policyRevision, risk: plan.risk, beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest,
        // The plan says what recovery would aim at. It also leads from the record back to the plan.
        rollbackRef: plan.ref,
        cost: cost.status === 'known' ? { currency: cost.currency, amount: `${Math.floor(cost.monthlyMinor / 100)}.${String(cost.monthlyMinor % 100).padStart(2, '0')}` } : { currency: 'USD', amount: '0' },
        budgetMicroUsd: this.#o.budgetMicroUsd, requestDigest: null,
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'TARGET_BUSY') {
        const open = journal.ofTarget(aliasOf(e.targetRef)).findLast((x) => x.status === 'reserved' || x.status === 'started' || x.status === 'unknown');
        if (open) return { status: 'busy', entry: await this.#entry(open) };
      }
      if (code === null || !FOR_NOW.includes(code)) throw error;
      const first = code === 'RECONCILE_FIRST' ? journal.unresolved()[0] : undefined;
      // It may be the write of somebody who does not use this planner, and then no plan here tells about it.
      const entry = first ? await this.#entry(first).catch(() => null) : null;
      return entry?.targetRef === e.targetRef ? { status: 'busy', entry } : { status: 'refused', code, entry };
    }
    if (id !== null) return { status: 'reserved', entry: await this.#must(id) };
    const old = await this.find(plan.ref);
    return old ? { status: 'duplicate', entry: old } : { status: 'grant-used' };
  }

  /** The time of the record counts, not `at`: it is never earlier, so nothing is given up too soon. */
  async start(ref: string, _at: string): Promise<Entry> { await this.#holding(ref).start(ref); return this.#must(ref); }
  async abandon(ref: string, code: string): Promise<Entry> { await this.#own(ref).abandon(ref, code); return this.#must(ref); }

  async finalize(ref: string, state: Exclude<EntryState, 'reserved' | 'reconciled'>, code: string, receiptDigest: string | null): Promise<Entry> {
    // `pending` is an accepted change that nobody has seen yet. Its result is not known, so for the journal it is open like any other.
    // Only its own journal counts here: another one that has stopped must not cost us the answer of the provider.
    await this.#own(ref).finalize(ref, { status: state === 'pending' ? 'unknown' : state, reason: code, resultDigest: receiptDigest });
    return this.#must(ref);
  }

  async reconcile(ref: string, outcome: 'succeeded' | 'failed', code: string, receiptDigest: string | null): Promise<Entry> {
    const journal = this.#holding(ref);
    // The process that sent it may be gone or still waiting. Either way no answer is on record.
    if (journal.entry(ref)?.status === 'started') await journal.finalize(ref, { status: 'unknown', reason: 'NO_ACK' });
    await journal.reconcile(ref, { outcome: outcome === 'succeeded' ? 'applied' : 'not-applied', observedDigest: null, actor: BROKER, reason: outcome === 'succeeded' ? code : 'NOT_APPLIED', resultDigest: receiptDigest });
    return this.#must(ref);
  }

  async get(ref: string): Promise<Entry | null> {
    const kept = this.#open().map((j) => j.entry(ref)).find((e) => e !== null && e.key !== null);
    return kept ? this.#entry(kept) : null;
  }
  async find(planRef: string): Promise<Entry | null> {
    const kept = this.#open().map((j) => j.byPlan(digestJson(planRef))).find((e) => e !== null);
    return kept ? this.#entry(kept) : null;
  }
  async unanswered(targetRef: string): Promise<Entry | null> {
    const all: Entry[] = [];
    for (const j of this.#open()) {
      for (const kept of j.ofTarget(aliasOf(targetRef))) {
        if (kept.startedAt === null || (kept.status !== 'reconciled' && kept.status !== 'succeeded')) continue;
        const e = await this.#entry(kept);
        if (NOT_PROVEN.includes(e.code)) all.push(e);
      }
    }
    return all.reduce<Entry | null>((a, b) => (a !== null && (a.startedAt ?? '') > (b.startedAt ?? '') ? a : b), null);
  }

  /** What a halted journal remembers may differ from what is on disk, so it answers nothing either. */
  #open(): readonly Journal[] {
    if (this.#journals.some((j) => j.halted)) throw new Refusal('AUDIT_UNAVAILABLE', 'the journal has to be opened again');
    return this.#journals;
  }
  #journal(environment: Environment): Journal {
    const j = this.#o.journals[environment];
    if (!j) throw new Refusal('AUDIT_UNAVAILABLE', 'this environment has no journal');
    return j;
  }
  #holding(ref: string): Journal { this.#open(); return this.#own(ref); }
  #own(ref: string): Journal {
    const j = this.#journals.find((x) => x.entry(ref) !== null);
    if (!j) throw new Refusal('AUDIT_UNAVAILABLE', 'no such entry');
    return j;
  }
  async #plan(planRef: string | null): Promise<ChangePlan> {
    const plan = planRef === null ? null : await this.#o.plans.get(planRef);
    if (!plan || plan.ref !== planRef) throw new Refusal('PLAN_MISSING', 'the plan of a change is not in the store');
    return plan;
  }
  async #must(ref: string): Promise<Entry> {
    return this.#entry(this.#own(ref).entry(ref)!);
  }

  async #entry(e: Kept): Promise<Entry> {
    const { facts } = e;
    const plan = await this.#plan(facts.rollbackRef);
    const slot = slotOf(plan);
    // The journal vouches for these, so a plan that does not fit them is not the one that ran.
    if (facts.planRefDigest !== digestJson(plan.ref) || facts.beforeDigest !== plan.beforeDigest || facts.afterDigest !== plan.afterDigest || facts.targetAlias !== slot.alias || facts.targetKind !== slot.kind || facts.operation !== plan.operation?.id || facts.environment !== plan.target.environment) throw new Refusal('PLAN_MISMATCH', 'the stored plan is not the one on record');
    const actorRef = this.#refs.get(e.subject);
    if (actorRef === undefined) throw new Refusal('NOT_REGISTERED', 'the actor of this change is not known any more');
    return {
      ref: e.auditId, projectRef: this.#o.projectRef, environment: plan.target.environment, actorRef, operation: facts.operation, idempotencyDigest: idempotencyOf(plan.ref),
      planRef: plan.ref, planDigest: plan.digest, targetRef: plan.target.ref, grantRef: facts.approvalRef ?? '', ...standing(e), startedAt: e.startedAt, receiptDigest: e.resultDigest,
    };
  }
}

/** The state and code of the planner for what the journal says. */
function standing(e: Kept): { readonly state: EntryState; readonly code: string } {
  switch (e.status) {
    case 'reserved': return { state: 'reserved', code: 'RESERVED' };
    case 'started': return { state: 'pending', code: 'STARTED' };
    case 'unknown': return { state: e.answered && e.reason === 'PROPAGATING' ? 'pending' : 'unknown', code: e.reason === null || ['RESTART', 'NO_ANSWER'].includes(e.reason) ? 'NO_ACK' : e.reason };
    case 'reconciled': return { state: 'reconciled', code: e.outcome === 'not-applied' ? 'NOT_APPLIED' : e.reason ?? 'APPLIED_WITHOUT_ACK' };
    case 'succeeded': return { state: 'succeeded', code: e.reason ?? 'APPLIED_WITHOUT_ACK' };
    default: return { state: 'failed', code: e.startedAt === null && e.reason === 'NOT_SENT' ? 'NOT_STARTED' : e.reason ?? 'OTHER' };
  }
}
