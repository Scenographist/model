// From an incident to a checked repair: evidence, proposal, policy, a person's
// approval, the change, proof, record (#107 on #83, #84 and #96 to #99).
// This part asks and carries out. It cannot approve, and nothing that it reads
// from evidence, from a provider or from a model can stand in for an approval.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { ChangePlan, EffectResult } from '../../changes/planner/index.ts';
import { planProblems } from '../../changes/planner/index.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import type { ApprovalRequest, SignedApproval } from '../../identity/policy/index.ts';
import type { TrustedSession } from '../../identity/profile/index.ts';
import type { Action, Incident, Observation, Packet, Plan, Response, Receipt } from '../response/index.ts';

/** One kind of repair on the hosted executors. The host makes it. It knows which real resource and which earlier state a name of the evidence stands for. */
export interface Repairs {
  readonly actions: readonly Action[];
  /** Plans and stores the one change. It only reads. Refuses a name or an earlier state that it does not know. */
  plan(session: TrustedSession, step: { readonly action: Action; readonly targetRef: string; readonly toRef: string }): Promise<ChangePlan>;
  run(session: TrustedSession, plan: ChangePlan, grantRef: string, requestId: string): Promise<EffectResult>;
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
  readonly now: () => number;
}

interface Case { readonly packet: Packet; readonly plan: Plan; issue: number | null; change: ChangePlan | null; approvers: readonly string[]; entryRef: string | null; repairedAt: number | null }
export const RECORD_ID = 'sceno.model.cf-repair-record/v1';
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
  constructor(options: SupervisedOptions) { this.#o = options; }

  /** Investigates and proposes. A question to a person has no change behind it. */
  async report(session: TrustedSession, input: Parameters<Response['investigate']>[0]): Promise<{ readonly incident: Incident; readonly plan: Plan | null; readonly packet: Packet | null }> {
    const { response } = this.#o;
    // A new proposal must not hide a change that may still arrive.
    for (const [id, c] of this.#cases) if (c.entryRef !== null && this.#standing(c) === 'unknown' && await this.#settle(session, id, c) === 'unknown') throw new Refusal('CHANGE_OPEN', 'nobody knows yet how an earlier repair ended');
    const incident = response.investigate(input);
    if (!['open', 'unresolved'].includes(incident.state)) { const old = this.#cases.get(incident.id); return { incident, plan: old?.plan ?? null, packet: old?.packet ?? null }; }
    const made = response.propose(incident.id);
    this.#cases.set(incident.id, { ...made, issue: null, change: null, approvers: [], entryRef: null, repairedAt: null });
    return { incident: this.#incident(incident.id), ...made };
  }
  /** The host published the packet at its desk, with the permission of a person. */
  published(id: string, numbers: { readonly issue: number; readonly upToDate?: boolean }): void { this.#o.response.published(id, numbers); this.#case(id).issue = numbers.issue; }

  /** Plans the change of the proposal and says what a person has to sign. It changes nothing. */
  async prepare(session: TrustedSession, id: string): Promise<{ readonly change: ChangePlan; readonly request: ApprovalRequest }> {
    const c = this.#case(id), { plan } = c, { repairs, now } = this.#o, incident = this.#incident(id);
    if (incident.state !== 'published' || c.entryRef !== null) throw new Refusal('WRONG_STATE', 'only a published proposal without a change can be prepared');
    if (plan.action === 'none' || plan.targetRef === null || plan.toRef === null || !repairs.actions.includes(plan.action)) throw new Refusal('PERSON_ONLY', 'no executor here does this repair');
    if (plan.expiresAt <= now()) throw new Refusal('STALE', 'the proposal has expired');
    const change = await repairs.plan(session, { action: plan.action, targetRef: plan.targetRef, toRef: plan.toRef });
    // Whoever maps the names may be wrong too. A repair changes what is there and never makes or removes anything.
    if (planProblems(change).length || change.target.environment !== incident.environment || !['configure', 'rollback'].includes(change.action)) throw new Refusal('INVALID', 'the change is not a repair in the environment of the incident');
    if (change.beforeDigest !== plan.stateDigest) throw new Refusal('STALE', 'the resource had changed since the evidence was read');
    c.change = change;
    return { change, request: await this.#o.requestApproval(session, change.ref) };
  }

  /** Carries out the prepared change with an approval that people signed. The caller names it, and the policy engine decides whether it counts. */
  async run(session: TrustedSession, id: string, grantRef: string, requestId: string): Promise<EffectResult> {
    const c = this.#case(id), { change } = c;
    if (!change || this.#incident(id).state !== 'published') throw new Refusal('WRONG_STATE', 'nothing is prepared');
    if (c.plan.expiresAt <= this.#o.now()) throw new Refusal('STALE', 'the proposal has expired');
    const signed = this.#o.approval(grantRef), people = signed?.request.plan?.ref === change.ref ? signed.approvers.map((a) => a.approver) : [];
    const result = await this.#o.repairs.run(session, change, grantRef, requestId);
    // The ledger says whether it ran, and not the answer of the executor.
    const own = this.#o.ledger.byPlan(change.ref);
    if (own !== null) { c.entryRef = own.auditId; if (own.facts.approvalRef === grantRef) c.approvers = people; }
    await this.#settle(session, id, c, false);
    return result;
  }

  /** Looks at an open change and at the values since the repair. Called as often as needed. It writes nothing outside. */
  async verify(session: TrustedSession, id: string): Promise<RepairRecord> {
    const c = this.#case(id);
    await this.#settle(session, id, c);
    if (c.repairedAt !== null && ['executed', 'unresolved'].includes(this.#incident(id).state)) {
      const from = c.repairedAt, got = await this.#o.metrics.after(this.#incident(id), from).catch(() => ({ observations: [], unavailable: ['metrics'] }));
      this.#o.response.verify(id, { ...got, observations: got.observations.filter((o) => o.at > from) });
    }
    return this.record(id);
  }

  record(id: string): RepairRecord {
    const c = this.#case(id), i = this.#incident(id);
    const body = {
      schema: RECORD_ID, evidence: 'simulated', incidentId: id, evidenceDigest: i.evidenceDigest, proposalRef: c.plan.ref, packetDigest: c.packet.digest, issue: c.issue, changePlanRef: c.change?.ref ?? null,
      approvers: c.approvers, auditId: c.entryRef, change: this.#standing(c), incident: i.state,
    } as const;
    return { ...body, digest: digestJson(body) };
  }

  #case(id: string): Case { const c = this.#cases.get(id); if (!c) throw new Refusal('NOT_FOUND', 'no such incident'); return c; }
  #incident(id: string): Incident { return this.#o.response.incidents.find((i) => i.id === id)!; }
  #standing(c: Case): RepairRecord['change'] { return c.change === null ? 'none' : standing(this.#o.ledger, c.change.ref); }

  /** Asks the target about an open change, and hands the ledger's word to the workflow as its receipt. */
  async #settle(session: TrustedSession, id: string, c: Case, ask = true): Promise<RepairRecord['change']> {
    const { ledger, repairs, response, now } = this.#o;
    if (c.change === null || c.entryRef === null) return 'none';
    if (ask && this.#standing(c) === 'unknown') await repairs.look(session, c.change, c.entryRef).catch(() => null);
    const state = this.#standing(c), entry = ledger.entry(c.entryRef);
    if (state !== 'applied' || c.repairedAt !== null || !entry?.startedAt || !c.approvers.length || this.#incident(id).state !== 'published') return state;
    // Good values count from the moment at which the change was seen, and the plan's end from when it was sent.
    const receipt: Receipt = { planRef: c.plan.ref, by: c.approvers[0]!, at: Date.parse(entry.startedAt), outcome: 'done', beforeDigest: entry.facts.beforeDigest!, afterDigest: entry.facts.afterDigest! };
    response.executed(id, receipt);
    c.repairedAt = now();
    return state;
  }
}

function standing(ledger: Ledger, planRef: string): RepairRecord['change'] {
  const e = ledger.byPlan(planRef);
  return e === null ? 'none' : e.status === 'succeeded' || (e.status === 'reconciled' && e.outcome === 'applied') ? 'applied' : e.status === 'failed' || e.status === 'reconciled' ? 'not-applied' : 'unknown';
}

/** Compares a record with the ledger. A record that a model wrote, or that somebody edited, does not pass. */
export function recordProblems(r: RepairRecord, ledger: Ledger): string[] {
  const { digest, ...body } = r, out: string[] = [], e = r.auditId === null ? null : ledger.entry(r.auditId);
  if (digestJson(body) !== digest) out.push('DIGEST');
  if (r.auditId !== null && (!e || r.changePlanRef === null || ledger.byPlan(r.changePlanRef)?.auditId !== r.auditId)) out.push('AUDIT_ID');
  if (r.change !== (r.changePlanRef === null ? 'none' : standing(ledger, r.changePlanRef))) out.push('OUTCOME');
  if (r.incident === 'resolved' && (r.change !== 'applied' || !r.approvers.length)) out.push('UNPROVEN');
  return out;
}
