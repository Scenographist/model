// From an incident to a checked repair: evidence, proposal, policy, a person's
// approval, the change, proof, record (#107 on #83, #84 and #96 to #99).
// This part asks and carries out. It cannot approve, and nothing that it reads
// from evidence, from a provider or from a model can stand in for an approval.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { ChangePlan, EffectResult } from '../../changes/planner/index.ts';
import { planProblems } from '../../changes/planner/index.ts';
import type { IncidentDocuments } from './documents.ts';
import { type Entry, HOUSEKEEPING, type Ledger } from '../../identity/audit/index.ts';
import type { ApprovalRequest, SignedApproval } from '../../identity/policy/index.ts';
import type { TrustedSession } from '../../identity/profile/index.ts';
import type { Action, Incident, Observation, Packet, Plan, PublishingDesk, Response, Receipt } from '../response/index.ts';

/** One kind of repair on the hosted executors. The host makes it. It knows which real resource and which earlier state a name of the evidence stands for. */
export interface Repairs {
  readonly actions: readonly Action[];
  /** Plans and stores the one change. It only reads. Refuses a name or an earlier state that it does not know. */
  plan(session: TrustedSession, step: { readonly action: Action; readonly targetRef: string; readonly toRef: string }): Promise<ChangePlan>;
  /** Sends nothing from `notAfter` on, nor when `fits` says no. It reads the resource once more right before the write, and sends nothing when that is not the state of the plan. */
  run(session: TrustedSession, plan: ChangePlan, grantRef: string, requestId: string, notAfter: number, fits: () => boolean): Promise<EffectResult>;
  look(session: TrustedSession, plan: ChangePlan, entryRef: string): Promise<EffectResult>;
}
/** Values of the alerting metric from after a moment. `unavailable` names sources that gave no answer. */
export interface Metrics { after(incident: Incident, from: number): Promise<{ readonly observations: readonly Observation[]; readonly unavailable: readonly string[] }> }
export interface SupervisedOptions {
  readonly response: Response;
  readonly repairs: Repairs;
  readonly metrics: Metrics;
  /** Asks the policy engine for what a person has to sign. */
  readonly requestApproval: (session: TrustedSession, planRef: string) => Promise<ApprovalRequest>;
  /** What was signed. The engine checked the signatures. */
  readonly approval: (approvalRef: string) => SignedApproval | null;
  readonly ledger: Ledger;
  /** The host's desk, which knows what it published. */
  readonly desk: Pick<PublishingDesk, 'shown'>;
  readonly now: () => number;
  /** Reads the evidence again. What was read earlier counts only for a short time. */
  readonly refresh?: () => Promise<void>;
  /** Keeps the incidents and their repairs for the next process. Without it a restart loses them, and only the ledger knows the change. */
  readonly documents?: Pick<IncidentDocuments, 'repairs' | 'keep'>;
  /** The plans of earlier processes. Needed with `documents`. */
  readonly plans?: { read(planRef: string): ChangePlan | null };
}

interface Case { readonly packet: Packet; readonly plan: Plan; issue: number | null; /** Every change that was planned for it. The newest is last. */ readonly changes: ChangePlan[]; /** Something is being prepared or carried out. */ busy: boolean; /** Who had signed the approval that the last run named. Stored before anything is sent. */ asked: { readonly grantRef: string; readonly people: readonly string[] } | null; approvers: readonly string[]; repairedAt: number | null }
/** A repair as data. The changes are in the plan store, and what became of them is in the ledger. */
export interface SavedRepair { readonly ref: string; readonly incidentId: string; readonly plan: Plan; readonly packet: Packet; readonly issue: number | null; readonly changes: readonly string[]; readonly asked: Case['asked']; readonly approvers: readonly string[]; readonly repairedAt: number | null }
export const repairRef = (incidentId: string): string => `repair-${incidentId}`;
export const RECORD_ID = 'sceno.model.cf-repair-record/v1';
/** The operation under which the ledger keeps the digest of each record. No tool has this name. */
export const RECORD_OPERATION = 'incident.repair/record';
/** What happened, by reference. Each reference leads to a record that somebody else keeps. */
export interface RepairRecord {
  readonly schema: typeof RECORD_ID;
  readonly evidence: 'simulated';
  readonly incidentId: string;
  readonly evidenceDigest: string;
  readonly proposalRef: string;
  readonly packetDigest: string;
  readonly issue: number | null;
  readonly changePlanRef: string | null;
  readonly approvers: readonly string[];
  readonly auditId: string | null;
  readonly change: 'none' | 'applied' | 'not-applied' | 'unknown';
  /** Only the workflow of #107 says `resolved`, and only after good values. */
  readonly incident: Incident['state'];
  readonly digest: string;
}

export class SupervisedRepair {
  readonly #o: SupervisedOptions;
  readonly #cases = new Map<string, Case>();
  constructor(options: SupervisedOptions) {
    this.#o = options;
    for (const { incidentId, ref: _ref, changes, ...c } of options.documents?.repairs ?? []) {
      const found = changes.map((ref) => { const p = options.plans?.read(ref); if (!p) throw new Refusal('PLAN_MISSING', 'the plan of a repair is not in the store'); return p; });
      this.#cases.set(incidentId, { ...structuredClone(c), changes: found, busy: false });
    }
  }

  /** Investigates and proposes. A question to a person has no change behind it. */
  async report(session: TrustedSession, input: Parameters<Response['investigate']>[0]): Promise<{ readonly incident: Incident; readonly plan: Plan | null; readonly packet: Packet | null }> {
    const { response } = this.#o;
    await this.#fresh();
    // A new proposal must not hide a change that may still arrive.
    // A step that hangs counts until its proposal expires. After that it can send nothing, and what it had sent is in the ledger.
    const busy = (c: Case): boolean => c.busy && this.#o.now() < c.plan.expiresAt, open = (c: Case): boolean => busy(c) || this.#standing(c) === 'unknown';
    for (const [id, c] of this.#cases) if (!busy(c) && open(c)) await this.#settle(session, id, c);
    // Asked at once and for all, because another one can start while the first is looked at.
    if ([...this.#cases.values()].some(open)) throw new Refusal('CHANGE_OPEN', 'a repair is under way, or nobody knows yet how an earlier one ended');
    const incident = response.investigate(input);
    if (!['open', 'unresolved'].includes(incident.state)) { await this.#keep(incident.id); const old = this.#cases.get(incident.id); return { incident, plan: old?.plan ?? null, packet: old?.packet ?? null }; }
    const made = response.propose(incident.id);
    this.#cases.set(incident.id, { ...made, issue: null, changes: [], busy: false, asked: null, approvers: [], repairedAt: null });
    await this.#keep(incident.id);
    return { incident: this.#incident(incident.id), ...made };
  }
  /** The host published the packet at its desk, with the permission of a person. The desk is asked, and not the caller. */
  async published(id: string): Promise<void> {
    const c = this.#case(id), at = this.#o.desk.shown(c.packet);
    if (!at) throw new Refusal('NOT_PUBLISHED', 'nobody can read this proposal, or the issue shows an earlier one');
    this.#o.response.published(id, at);
    c.issue = at.issue;
    await this.#keep(id);
  }

  /** Plans the change of the proposal and says what a person has to sign. It changes nothing. */
  prepare(session: TrustedSession, id: string): Promise<{ readonly change: ChangePlan; readonly request: ApprovalRequest }> { return this.#alone(id, (c) => this.#prepare(session, id, c)); }
  async #prepare(session: TrustedSession, id: string, c: Case): Promise<{ readonly change: ChangePlan; readonly request: ApprovalRequest }> {
    const { plan } = c, { repairs, now } = this.#o, incident = this.#incident(id);
    if (incident.state !== 'published' || this.#ran(c) !== null) throw new Refusal('WRONG_STATE', 'only a published proposal without a change can be prepared');
    if (plan.action === 'none' || plan.targetRef === null || plan.toRef === null || !repairs.actions.includes(plan.action)) throw new Refusal('PERSON_ONLY', 'no executor here does this repair');
    if (plan.expiresAt <= now()) throw new Refusal('STALE', 'the proposal has expired');
    await this.#fresh();
    this.#notChangedAgain(id);
    const change = await repairs.plan(session, { action: plan.action, targetRef: plan.targetRef, toRef: plan.toRef });
    await this.#fresh();
    // Planning may have taken so long that there is another proposal by now.
    if (plan.expiresAt <= now()) throw new Refusal('STALE', 'the proposal has expired');
    this.#notChangedAgain(id);
    // Whoever maps the names may be wrong too. A repair changes what is there and never makes or removes anything.
    if (planProblems(change).length || change.target.environment !== incident.environment || !['configure', 'rollback'].includes(change.action)) throw new Refusal('INVALID', 'the change is not a repair in the environment of the incident');
    if (change.beforeDigest !== plan.stateDigest) throw new Refusal('STALE', 'the resource had changed since the evidence was read');
    const { targetRef, toRef } = plan, was = c.packet.reproduction.changes.findLast((x) => x.resourceRef === targetRef && x.previousRef === toRef)?.beforeDigest;
    if (change.afterDigest !== was) throw new Refusal('INVALID', 'the earlier state is not the one that the evidence saw before the fault');
    c.changes.push(change);
    await this.#keep(id);
    return { change, request: await this.#o.requestApproval(session, change.ref) };
  }

  /** Carries out the prepared change with an approval that people signed. The caller names it, and the policy engine decides whether it counts. */
  run(session: TrustedSession, id: string, grantRef: string, requestId: string): Promise<EffectResult> { return this.#alone(id, (c) => this.#run(session, id, c, grantRef, requestId)); }
  async #run(session: TrustedSession, id: string, c: Case, grantRef: string, requestId: string): Promise<EffectResult> {
    const change = this.#change(c);
    if (!change || this.#incident(id).state !== 'published') throw new Refusal('WRONG_STATE', 'nothing is prepared');
    if (c.plan.expiresAt <= this.#o.now()) throw new Refusal('STALE', 'the proposal has expired');
    await this.#fresh();
    this.#notChangedAgain(id);
    // Asked now, because the engine forgets an approval that has ended. It counts below, if the ledger used this one for this change.
    const people = this.#o.approval(grantRef)?.approvers.map((a) => a.approver) ?? [];
    c.asked = { grantRef, people };
    // Nothing is sent before this is stored. After a crash the ledger says whether it ran, and this says who had signed.
    await this.#keep(id);
    try { return await this.#o.repairs.run(session, change, grantRef, requestId, c.plan.expiresAt, () => this.#o.response.outdated(id) === null); } finally {
      await this.#settle(session, id, c, false);
    }
  }

  /** Looks at an open change and at the values since the repair. Called as often as needed. It writes nothing outside. */
  async verify(session: TrustedSession, id: string): Promise<RepairRecord> {
    const c = this.#case(id);
    await this.#settle(session, id, c);
    if (c.repairedAt !== null && ['executed', 'unresolved'].includes(this.#incident(id).state)) {
      const from = c.repairedAt, got = await this.#o.metrics.after(this.#incident(id), from).catch(() => ({ observations: [], unavailable: ['metrics'] }));
      this.#o.response.verify(id, { ...got, observations: got.observations.filter((o) => o.at > from) });
      await this.#keep(id);
    }
    return this.record(id);
  }

  /** What is known now. The ledger keeps the digest, so that nobody can edit the record or make one up. */
  async record(id: string): Promise<RepairRecord> {
    const { ledger } = this.#o, r = this.#made(id);
    if (!kept(ledger, r.digest)) await ledger.recordDecision({ decision: 'read', facts: { ...HOUSEKEEPING, operation: RECORD_OPERATION, inputDigest: r.digest } });
    return r;
  }
  #made(id: string): RepairRecord {
    const c = this.#case(id), change = this.#change(c), i = this.#incident(id);
    const body = {
      schema: RECORD_ID, evidence: 'simulated', incidentId: id, evidenceDigest: i.evidenceDigest, proposalRef: c.plan.ref, packetDigest: c.packet.digest, issue: c.issue, changePlanRef: change?.ref ?? null,
      approvers: c.approvers, auditId: this.#ran(c)?.auditId ?? null, change: this.#standing(c), incident: i.state,
    } as const;
    return { ...body, digest: digestJson(body) };
  }

  async #fresh(): Promise<void> { await this.#o.refresh?.(); }
  async #keep(id: string): Promise<void> {
    const c = this.#cases.get(id) ?? null;
    await this.#o.documents?.keep(this.#o.response.save(id), c && { ref: repairRef(id), incidentId: id, plan: c.plan, packet: c.packet, issue: c.issue, changes: c.changes.map((p) => p.ref), asked: c.asked, approvers: c.approvers, repairedAt: c.repairedAt });
  }
  #case(id: string): Case { const c = this.#cases.get(id); if (!c) throw new Refusal('NOT_FOUND', 'no such incident'); return c; }
  #incident(id: string): Incident { return this.#o.response.incidents.find((i) => i.id === id)!; }
  /** The change that is still open, or else the one that ran, or else the newest. A person may still carry out one that was planned earlier. */
  #change(c: Case): ChangePlan | null { const { ledger } = this.#o; return c.changes.find((p) => standing(ledger, p.ref) === 'unknown') ?? c.changes.find((p) => ledger.byPlan(p.ref) !== null) ?? c.changes.at(-1) ?? null; }
  #ran(c: Case): Entry | null { const p = this.#change(c); return p === null ? null : this.#o.ledger.byPlan(p.ref); }
  #standing(c: Case): RepairRecord['change'] { const p = this.#change(c); return p === null ? 'none' : standing(this.#o.ledger, p.ref); }
  /** A person's newer change is never undone. Whether the state itself moved is for the executor, which reads the resource and puts the refusal on record. */
  #notChangedAgain(id: string): void { const why = this.#o.response.outdated(id); if (why === 'later-change' || why === 'unreadable') throw new Refusal('STALE', 'the resource was changed again, or nobody can tell'); }
  /** One step of a case at a time, so that no change is replaced while it is being sent. */
  async #alone<T>(id: string, work: (c: Case) => Promise<T>): Promise<T> {
    const c = this.#case(id);
    if (c.busy) throw new Refusal('CHANGE_OPEN', 'another step of this repair is under way');
    c.busy = true;
    try { return await work(c); } finally { c.busy = false; }
  }

  /** Asks the target about an open change, and hands the ledger's word to the workflow as its receipt. */
  async #settle(session: TrustedSession, id: string, c: Case, ask = true): Promise<RepairRecord['change']> {
    const { ledger, repairs, response, now } = this.#o;
    const change = this.#change(c), ran = this.#ran(c);
    if (change === null || ran === null) return 'none';
    // The ledger says whether it ran, and not the answer of the executor, also when there was none.
    if (c.asked !== null && ran.facts.approvalRef === c.asked.grantRef) c.approvers = c.asked.people;
    if (ask && this.#standing(c) === 'unknown') await repairs.look(session, change, ran.auditId).catch(() => null);
    const state = this.#standing(c), entry = ledger.entry(ran.auditId);
    if (state !== 'applied' || c.repairedAt !== null || !entry?.startedAt || !c.approvers.length || this.#incident(id).state !== 'published') return state;
    await this.#fresh();
    // Good values count from the moment at which the change was seen, and the plan's end from when it was sent.
    const receipt: Receipt = { planRef: c.plan.ref, by: c.approvers[0]!, at: Date.parse(entry.startedAt), outcome: 'done', beforeDigest: entry.facts.beforeDigest!, afterDigest: entry.facts.afterDigest! };
    // One that was started too late for its proposal is on record as applied, and the incident goes on with a new proposal.
    try { response.executed(id, receipt); } catch (e) { if (e instanceof Refusal) return state; throw e; }
    c.repairedAt = now();
    await this.#keep(id);
    return state;
  }
}

function standing(ledger: Ledger, planRef: string): RepairRecord['change'] {
  const e = ledger.byPlan(planRef);
  return e === null ? 'none' : e.status === 'succeeded' || (e.status === 'reconciled' && e.outcome === 'applied') ? 'applied' : e.status === 'failed' || e.status === 'reconciled' ? 'not-applied' : 'unknown';
}

const kept = (ledger: Ledger, digest: string): boolean => ledger.records.some((l) => l.operation === RECORD_OPERATION && l.decision === 'read' && l.inputDigest === digest);

/**
 * Compares a record with the ledger. `UNRECORDED` means that the ledger never saw this record. It holds for
 * one that a model wrote or somebody edited, also with a new digest. An older record of the same repair can still pass.
 */
export function recordProblems(r: RepairRecord, ledger: Ledger): string[] {
  const { digest, ...body } = r, out: string[] = [], e = r.auditId === null ? null : ledger.entry(r.auditId);
  if (digestJson(body) !== digest) out.push('DIGEST');
  if (!kept(ledger, digest)) out.push('UNRECORDED');
  if (r.auditId !== null && (!e || r.changePlanRef === null || ledger.byPlan(r.changePlanRef)?.auditId !== r.auditId)) out.push('AUDIT_ID');
  if (r.change !== (r.changePlanRef === null ? 'none' : standing(ledger, r.changePlanRef))) out.push('OUTCOME');
  if (r.incident === 'resolved' && (r.change !== 'applied' || !r.approvers.length)) out.push('UNPROVEN');
  return out;
}
