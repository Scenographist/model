/**
 * What an operator sees and may do when nobody knows whether a change happened.
 *
 * The state is that of the audit ledger (#84): a write is `unknown` until it is
 * `reconciled`. This desk adds no state of its own. It shows what is known, takes
 * another look at the target, and passes on the signed word of a person, but only
 * together with a look that was recorded after the answer was lost. It never sends
 * a change, never frees a target because time has passed, and is no tool for an agent.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { validate, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { DIGEST, object, oneOf, REF } from '../../architecture/catalog/index.ts';
import { type AuditedPolicy, type AuditedPolicyOptions, type AuditRecord, type Entry, HOUSEKEEPING, type Outcome, QUIET_MS } from '../../identity/audit/index.ts';
import { OBSERVE_MS } from '../../identity/policy/index.ts';
import type { SignedDocument, TrustedSession } from '../../identity/profile/index.ts';
import type { OpenRecord } from '../../mcp/jobs/contract.ts';
import { inTurn, landingMs, patientPolicy } from '../../mcp/jobs/host.ts';
import type { JobJournal } from '../../mcp/jobs/journal.ts';
import type { JobManager } from '../../mcp/jobs/manager.ts';

/** How old a look may be when a person relies on it. */
export const LOOK_VALID_MS = 15 * 60_000;
/** After this a look that has not ended is given up. */
export const LOOK_LIMIT_MS = 2 * OBSERVE_MS;
/** What a look saw, compared with the plan. `same` is a plan whose change is not visible. */
export const SEEN = ['before', 'after', 'other', 'same', 'unreadable'] as const;
export type Seen = (typeof SEEN)[number];
/** `look` first, then `person` if looks alone do not settle it. */
export const NEXT_STEPS = ['look', 'wait', 'restore-read-access', 'person'] as const;
export type NextStep = (typeof NEXT_STEPS)[number];

export interface Look {
  /** Names one record of the ledger. A person cites it in a resolution. */
  readonly evidenceRef: string;
  readonly seen: Seen;
  readonly observedDigest: string | null;
  readonly by: string;
  readonly at: string;
}
export interface OpenCase {
  readonly auditId: string;
  readonly state: 'unknown';
  readonly operation: string;
  readonly target: { readonly kind: string; readonly alias: string };
  /** Who asked for the change. */
  readonly actor: string;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly startedAt: string;
  readonly unknownSince: string;
  /** A resolution has to name it. It shows that the person speaks about this loss. */
  readonly unknownDigest: string;
  /** The provider said that it took the change. Then no look at the old state settles it, however late. */
  readonly accepted: boolean;
  /** Until then the change may still land, whatever a look shows. Null when nobody knows how long that is. */
  readonly mayLandUntil: string | null;
  readonly looks: number;
  readonly lastLook: Look | null;
  readonly next: NextStep;
  /** What a person may say now. Empty while there is no look that they could rely on. */
  readonly outcomes: readonly Outcome[];
  /** Jobs that wait for this case. */
  readonly jobRefs: readonly string[];
}
/** A job that says it was sent and whose start the ledger does not have. One of the two files is an old copy. */
export interface StrayJob { readonly jobRef: string; readonly resource: string; readonly environment: string; readonly next: 'restore-ledger' }
export interface Board { readonly project: string; readonly environment: string; readonly blocksAllChanges: boolean; readonly cases: readonly OpenCase[]; readonly strays: readonly StrayJob[] }

export const RECEIPT_ID = 'sceno.cloudflare.reconciliation-receipt/v1';
/** Made from the ledger alone, so it is the same whoever asks and however often, also after a restart. */
export interface ReconciliationReceipt {
  readonly schema: typeof RECEIPT_ID;
  readonly project: string;
  readonly environment: string;
  readonly auditId: string;
  readonly operation: string;
  readonly target: { readonly kind: string; readonly alias: string };
  readonly outcome: Outcome;
  readonly settledBy: 'look' | 'person';
  readonly by: string;
  readonly unknownDigest: string;
  readonly evidence: Look;
  /** The record that ended it. */
  readonly recordDigest: string;
  readonly settledAt: string;
  /** No other change to the target before this. */
  readonly targetQuietUntil: string;
  readonly digest: string;
}
const UTC: Schema = { type: 'string', pattern: '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$', maxLength: 24 };
const SUBJECT: Schema = { type: 'string', pattern: '^(agent|person|broker):[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 80 };
const NAME: Schema = { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 64 };
const nullable = (s: Schema): Schema => ({ oneOf: [s, { type: 'null' }] });
export const RECEIPT_SCHEMA: Schema = object({
  schema: { const: RECEIPT_ID }, project: NAME, environment: oneOf('development', 'preview', 'production'), auditId: REF, operation: { type: 'string', pattern: '^[a-z][A-Za-z0-9.-]*/[a-z][A-Za-z0-9-]*$', maxLength: 100 },
  target: object({ kind: { type: 'string', pattern: '^[a-z][a-z0-9.-]*$', maxLength: 40 }, alias: NAME }), outcome: oneOf('applied', 'not-applied'), settledBy: oneOf('look', 'person'), by: SUBJECT, unknownDigest: DIGEST,
  evidence: object({ evidenceRef: REF, seen: oneOf(...SEEN), observedDigest: nullable(DIGEST), by: SUBJECT, at: UTC }), recordDigest: DIGEST, settledAt: UTC, targetQuietUntil: UTC, digest: DIGEST,
});

export const DESK_REFUSALS = {
  CASE_NOT_OPEN: 'there is no open case with this id',
  EVIDENCE_MISSING: 'the statement names no look at the target that was recorded after the answer was lost',
  EVIDENCE_OLD: 'a newer look exists, or this one is too old to rely on',
  EVIDENCE_UNREADABLE: 'that look could not read the target, so it shows nothing',
  EVIDENCE_CONTRADICTS: 'that look shows the opposite',
  EVIDENCE_EARLY: 'the change may still land, so nobody can say yet that it did not happen',
  OWN_CHANGE: 'whoever asked for a change does not say how it ended',
} as const;
const refuse = (code: keyof typeof DESK_REFUSALS): Refusal => new Refusal(code, DESK_REFUSALS[code]);
const later = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString();

export interface DeskOptions {
  /**
   * What the host gave its own `AuditedPolicy`. The desk makes one of its own, because a look may say
   * that a change did not happen only after the time in which it could still land, and the host may wait less.
   */
  readonly audit: AuditedPolicyOptions;
  /** Reads the target and records it, where only the host knows how. It has to wait as long as `audit.settleMs` says, and never less than `QUIET_MS`. */
  readonly read?: (session: TrustedSession, auditId: string) => Promise<unknown>;
  /** The queue and its manager, where changes run as jobs. */
  readonly jobs?: { readonly queue: Pick<JobJournal, 'open' | 'sent'>; readonly manager: Pick<JobManager, 'reconcileUnknown' | 'work'> };
}

export class ReconciliationDesk {
  readonly #o: Pick<DeskOptions, 'jobs'> & Pick<AuditedPolicyOptions, 'ledger' | 'authority' | 'operators'> & { readonly clock: Clock; readonly audited: AuditedPolicy; readonly read: NonNullable<DeskOptions['read']> };
  /** How long after the loss the change may still land. */
  readonly #wait: (e: Entry) => number;
  /** How old the loss was when a look of this desk began, by its record. In the time of the ledger, which no clock setting changes. */
  readonly #began = new Map<string, number>();
  constructor({ audit, read, jobs }: DeskOptions) {
    this.#wait = landingMs(audit);
    const audited = patientPolicy(audit), { ledger, authority, operators, clock } = audit;
    this.#o = { ledger, authority, clock, audited, read: read ?? ((session, auditId) => audited.reconcile(session, auditId)), ...(operators ? { operators } : {}), ...(jobs ? { jobs } : {}) };
  }

  /** Everything whose outcome nobody knows. Reads only what is recorded. */
  board(): Board {
    const { ledger, jobs } = this.#o, open = jobs?.queue.open() ?? [];
    const cases = ledger.unresolved().map((e) => this.#case(e, open));
    const plans = new Set(ledger.records.flatMap((r) => (r.event === 'started' ? [r.planRefDigest] : [])));
    const strays = open.filter((j) => j.dispatchAuditId !== null && (ledger.entry(j.dispatchAuditId) === null || (jobs!.queue.sent(j.jobRef) && j.planRef !== null && !plans.has(digestJson(j.planRef)))));
    return { project: ledger.project, environment: ledger.environment, blocksAllChanges: cases.length > 0, cases, strays: strays.map((j) => ({ jobRef: j.jobRef, resource: j.resource, environment: j.environment, next: 'restore-ledger' })) };
  }

  /** Reads the target once more. Returns the receipt if that settles it, otherwise the case as it is now. */
  look(session: TrustedSession, auditId: string): Promise<ReconciliationReceipt | OpenCase> {
    return inTurn(this.#o.ledger, auditId, async () => {
      const { ledger } = this.#o;
      if (ledger.entry(auditId)?.status !== 'unknown') return this.#settledOr(auditId);
      const age = ledger.sinceLoss(auditId), before = this.#looks(auditId).length;
      await this.#inTime(this.#o.read(session, auditId));
      for (const r of this.#looks(auditId).slice(before)) this.#began.set(refOf(r), age);
      await this.#wake(auditId);
      return this.#settledOr(auditId);
    });
  }

  /**
   * Settles a case on the signed word of a person. The word alone is not enough: it has to name
   * the newest look, which has read the target, and may not say the opposite of what it saw.
   * Without the signature of a person nothing is said about the case, not even whether it exists.
   */
  async resolve(document: SignedDocument): Promise<ReconciliationReceipt> {
    const own = structuredClone(document), said = (own.body !== null && typeof own.body === 'object' ? own.body : {}) as { auditId?: unknown; evidenceRef?: unknown; outcome?: unknown };
    return inTurn(this.#o.ledger, typeof said.auditId === 'string' ? said.auditId : '', () => this.#settle(own, said));
  }
  async #settle(own: SignedDocument, said: { readonly auditId?: unknown; readonly evidenceRef?: unknown; readonly outcome?: unknown }): Promise<ReconciliationReceipt> {
    const { ledger, audited } = this.#o;
    const e = typeof said.auditId === 'string' ? ledger.entry(said.auditId) : null, person = this.#signer(own);
    if (person !== null) {
      try {
        this.#check(e, said);
        if (nameOf(this.#requester(e!)) === nameOf(person)) throw refuse('OWN_CHANGE');
      } catch (x) {
        if (x instanceof Refusal && !ledger.halted) await ledger.recordDecision({ decision: 'deny', reason: 'RESOLUTION_INVALID', predecessor: e?.auditId ?? null, facts: { ...HOUSEKEEPING, actor: person, operation: 'audit.ledger/resolve' } });
        throw x;
      }
    }
    // It checks the signature and the rest, and refuses and records whatever has no person behind it.
    await audited.resolve(own);
    await this.#wake(e!.auditId);
    return this.receipt(e!.auditId)!;
  }

  /** How a case ended, or null. */
  receipt(auditId: string): ReconciliationReceipt | null {
    const { ledger } = this.#o, e = ledger.entry(auditId), end = ledger.records.find((r) => r.auditId === auditId && r.event === 'reconciled');
    if (!e || !end || end.outcome === null || e.unknownAt === null || e.unknownDigest === null) return null;
    const cited = end.receiptRef === null ? end : this.#looks(auditId).find((r) => refOf(r) === end.receiptRef);
    if (!cited) return null;
    const body = {
      schema: RECEIPT_ID, project: ledger.project, environment: ledger.environment, auditId, operation: e.facts.operation, target: { kind: e.facts.targetKind!, alias: e.facts.targetAlias! }, outcome: end.outcome,
      settledBy: end.receiptRef === null ? 'look' : 'person', by: end.actor, unknownDigest: e.unknownDigest, evidence: lookOf(cited), recordDigest: end.digest, settledAt: end.timestamps.recordedAt, targetQuietUntil: later(e.unknownAt, QUIET_MS),
    } as const;
    return { ...body, digest: digestJson(body) };
  }

  /** The policy engine ends its reads by itself. One that the host made may hang, and must not keep a person from settling the case. */
  #inTime(read: Promise<unknown>): Promise<unknown> {
    let stop = (): void => {};
    return Promise.race([read, new Promise<void>((late) => { stop = this.#o.clock.after(LOOK_LIMIT_MS, late); })]).finally(() => stop());
  }
  #settledOr(auditId: string): ReconciliationReceipt | OpenCase {
    const e = this.#o.ledger.entry(auditId);
    if (e?.status === 'unknown') return this.#case(e, this.#o.jobs?.queue.open() ?? []);
    const r = this.receipt(auditId);
    if (!r) throw refuse('CASE_NOT_OPEN');
    return r;
  }

  #check(e: Entry | null, said: { readonly evidenceRef?: unknown; readonly outcome?: unknown }): void {
    if (e?.status !== 'unknown') throw refuse('CASE_NOT_OPEN');
    const looks = this.#looks(e.auditId), cited = looks.find((r) => refOf(r) === said.evidenceRef);
    if (!cited) throw refuse('EVIDENCE_MISSING');
    if (cited !== looks.at(-1) || this.#age(e, cited).now > LOOK_VALID_MS) throw refuse('EVIDENCE_OLD');
    const { seen } = lookOf(cited);
    if (seen === 'unreadable') throw refuse('EVIDENCE_UNREADABLE');
    if ((seen === 'after' && said.outcome !== 'applied') || (seen === 'before' && said.outcome !== 'not-applied')) throw refuse('EVIDENCE_CONTRADICTS');
    if (said.outcome === 'not-applied' && !this.#landed(e, cited)) throw refuse('EVIDENCE_EARLY');
  }
  /** The person whose key signed this, or null. */
  #signer(document: SignedDocument): string | null {
    const { operators, authority } = this.#o;
    try { const { issuer } = operators!.open('operator', document); return issuer.startsWith('person:') && !authority.isRevoked(issuer) ? issuer : null; } catch { return null; }
  }
  /** Later records of a write name whoever looked at it. */
  #requester(e: Entry): string { return this.#o.ledger.records.find((r) => r.auditId === e.auditId)!.actor; }
  /**
   * How old the loss was at this look, and how old the look is now. The ledger counts the time since the loss
   * itself. Only for a look of another process or of a job the times in the records are needed too, and then
   * the reading counts that says less: a clock may have been set in between.
   */
  #age(e: Entry, look: AuditRecord): { readonly atLook: number; readonly now: number } {
    const loss = this.#o.ledger.sinceLoss(e.auditId), at = Date.parse(look.timestamps.recordedAt), atLook = this.#began.get(refOf(look)) ?? Math.min(loss, at - Date.parse(e.unknownAt!));
    return { atLook, now: Math.max(loss - atLook, this.#o.clock.now() - at) };
  }
  /** Whether this look is late enough that the change can no longer land after it. What it saw can be older than its record by as long as a read may take. */
  #landed(e: Entry, look: AuditRecord): boolean {
    const wait = this.#wait(e);
    return this.#age(e, look).atLook >= (Number.isFinite(wait) ? wait : QUIET_MS) + OBSERVE_MS;
  }
  #looks(auditId: string): readonly AuditRecord[] { return this.#o.ledger.records.filter((r) => r.auditId === auditId && r.event === 'readback'); }

  #case(e: Entry, jobs: readonly OpenRecord[]): OpenCase {
    const looks = this.#looks(e.auditId), last = looks.at(-1) ?? null, look = last && lookOf(last), { facts } = e, wait = this.#wait(e);
    const outcomes = last === null ? [] : (['applied', 'not-applied'] as const).filter((outcome) => { try { this.#check(e, { evidenceRef: refOf(last), outcome }); return true; } catch { return false; } });
    const next: NextStep = look?.seen === 'unreadable' ? 'restore-read-access' : outcomes.length > 0 && (look?.seen !== 'before' || e.accepted || !Number.isFinite(wait)) ? 'person' : last !== null && this.#o.ledger.sinceLoss(e.auditId) < (Number.isFinite(wait) ? wait : QUIET_MS) ? 'wait' : 'look';
    return {
      auditId: e.auditId, state: 'unknown', operation: facts.operation, target: { kind: facts.targetKind!, alias: facts.targetAlias! }, actor: this.#requester(e), beforeDigest: facts.beforeDigest!, afterDigest: facts.afterDigest!,
      startedAt: e.startedAt!, unknownSince: e.unknownAt!, unknownDigest: e.unknownDigest!, accepted: e.accepted, mayLandUntil: Number.isFinite(wait) ? later(e.unknownAt!, wait) : null, looks: looks.length, lastLook: look, next, outcomes,
      jobRefs: jobs.filter((j) => j.planRef !== null && digestJson(j.planRef) === facts.planRefDigest).map((j) => j.jobRef),
    };
  }

  /** The jobs of a settled case end as it did. They ask the ledger, and cannot send. */
  async #wake(auditId: string): Promise<void> {
    const { ledger, jobs } = this.#o, e = ledger.entry(auditId);
    if (!jobs || e?.status !== 'reconciled') return;
    for (const j of jobs.queue.open()) if (j.planRef !== null && digestJson(j.planRef) === e.facts.planRefDigest) { const lease = jobs.manager.reconcileUnknown(j.jobRef); if (lease) await jobs.manager.work(lease); }
  }
}

/** As in policy, an agent and a person of one name are the same subject. */
const nameOf = (subject: string): string => subject.replace(/^(agent|person):/, '');
const refOf = (r: AuditRecord): string => `ref_${r.digest}`;
function lookOf(r: AuditRecord): Look {
  const { observedDigest: o, beforeDigest: b, afterDigest: a } = r;
  return { evidenceRef: refOf(r), seen: o === null ? 'unreadable' : o === b && o === a ? 'same' : o === a ? 'after' : o === b ? 'before' : 'other', observedDigest: o, by: r.actor, at: r.timestamps.recordedAt };
}
/** Whether a receipt has its form and its own digest. It says nothing about who made it: compare it with the ledger for that. */
export function soundReceipt(x: unknown): x is ReconciliationReceipt {
  if (!validate(RECEIPT_SCHEMA, x).valid) return false;
  const { digest, ...body } = x as ReconciliationReceipt;
  return digestJson(body) === digest;
}
