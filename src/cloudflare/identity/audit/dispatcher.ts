// Runs actions through policy (#83) with the ledger around them. Every request
// leaves a record, a write leaves one before it is sent, and an unclear write
// is never sent again: its target is read instead.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Plan, PLAN } from '../../architecture/catalog/index.ts';
import { type ActionRequest, type DispatchContext, type PolicyEngine, PolicyRefusal } from '../policy/index.ts';
import { exactFields, instant, type ProfileAuthority, type SignedDocument, type TrustedSession, type TrustStore } from '../profile/index.ts';
import { type Entry, HOUSEKEEPING, type Ledger, operationKey, undone, writeDigest } from './ledger.ts';
import { type AuditRecord, LEDGER_REASONS, type LedgerReason, type Outcome } from './record.ts';

export interface EffectResult<T> {
  readonly value: T;
  /** Only a ray id is kept. */
  readonly providerRequestId?: string;
}
/** An adapter throws this only when the provider answered and certainly did not act. */
export class ProviderRefused extends Error {
  readonly providerRequestId: string | null;
  constructor(providerRequestId: string | null = null) { super('the provider refused the call'); this.name = 'ProviderRefused'; this.providerRequestId = providerRequestId; }
}

/** The adapter stopped before anything was sent, for a reason of its own. */
export class NotSent extends Error {
  readonly code: string;
  constructor(code = 'NOT_SENT') { super('nothing was sent'); this.name = 'NotSent'; this.code = code; }
}
/** The provider said that it took the write, and the target does not show it. No waiting time disproves that, so only the target or a person can settle it. */
export class AcceptedUnseen extends Error {
  readonly providerRequestId: string | null;
  constructor(providerRequestId: string | null = null) { super('the provider took the write'); this.name = 'AcceptedUnseen'; this.providerRequestId = providerRequestId; }
}

/** The statuses of #62. `auditId` is null only when nothing could be recorded. */
export interface RunResult<T> {
  readonly status: 'ok' | 'denied' | 'unavailable' | 'failed' | 'pending' | 'unknown';
  readonly auditId: string | null;
  /** The operation that already answered this request, if there is one. */
  readonly duplicateOf: string | null;
  readonly code: string | null;
  /** The adapter's result. Null for a repeat or a readback: results are not stored. */
  readonly value: T | null;
}

export interface AuditedPolicyOptions {
  readonly engine: PolicyEngine;
  readonly ledger: Ledger;
  readonly authority: ProfileAuthority;
  readonly clock: Clock;
  /** The same plan store that the engine uses. */
  readonly plan: (session: TrustedSession, planRef: string) => unknown;
  /** How long after a lost answer the old state may still be stale. Until then it does not prove that nothing happened. A function can give each kind of target its own time. */
  readonly settleMs?: number | ((entry: Entry) => number);
  /** Keys with the role `operator`, whose issuer is a person. They can settle what a readback cannot. */
  readonly operators?: TrustStore;
}

export const RESOLUTION_SCHEMA = 'sceno.cloudflare.audit-resolution/v2';
/** A person's statement about one unknown write, signed with an operator key. */
export interface Resolution { readonly schema: typeof RESOLUTION_SCHEMA; readonly auditId: string; /** Digest of the record that says that the answer was lost. Whoever names it has seen it. */ readonly unknownDigest: string; readonly project: string; readonly environment: string; readonly outcome: Outcome; readonly evidenceRef: string; readonly decidedAt: string }

export const EXPORT_SCHEMA = 'sceno.cloudflare.audit-export/v1';
export interface AuditExport {
  readonly schema: typeof EXPORT_SCHEMA;
  readonly project: string;
  readonly environment: string;
  readonly window: { readonly from: string; readonly to: string };
  readonly exportedAt: string;
  /** The last record of the whole journal. Keep it elsewhere: with it, a cut-off journal can be noticed. */
  readonly head: { readonly seq: number; readonly digest: string };
  readonly counters: { readonly records: number; readonly redactedValues: number; readonly retiredRecords: number; readonly unresolved: number };
  readonly records: readonly AuditRecord[];
}

interface Known { readonly key: string; readonly beforeDigest: string | null; /** Null when its plan cannot be found. Then only the plan's reference says whether it is the same request. */ readonly inputDigest: string | null; readonly planRefDigest: string; readonly target: { readonly kind: string; readonly alias: string } }
const DEFAULT_SETTLE_MS = 60_000;
/** The years that the time format of the contracts allows. */
const FIRST_MS = Date.UTC(2000, 0);
const LAST_MS = Date.UTC(2100, 0) - 1;
const reason = (code: LedgerReason): Refusal => new Refusal(code, LEDGER_REASONS[code]);

export class AuditedPolicy {
  readonly #o: AuditedPolicyOptions;
  constructor(options: AuditedPolicyOptions) { this.#o = options; }

  /** Runs one action, or says why not. Throws only for a bug. */
  async run<T>(session: TrustedSession, action: ActionRequest, effect: (context: DispatchContext) => Promise<EffectResult<T>>): Promise<RunResult<T>> {
    const { engine, ledger } = this.#o;
    const facts = this.#facts(session, action);
    const known = this.#known(session, action);
    try {
      if (ledger.halted) throw reason('AUDIT_UNAVAILABLE');
      const repeat = known && this.#earlier(known);
      if (repeat) return await this.#repeat(facts, repeat);
      const decision = engine.authorize(session, action, known?.beforeDigest ?? null);
      if (decision.outcome === 'deny') throw new PolicyRefusal(decision, decision.code);
      if (decision.outcome === 'needsGrant') throw new PolicyRefusal(decision, 'APPROVAL_REQUIRED');
      // Before the first request of a write, which reads the state of its target. A read records itself below.
      if (decision.outcome === 'approved' && known) await ledger.recordDecision({ decision: 'approved', facts: { ...facts, approvalRef: decision.approvalRef } });
      return await engine.dispatch(session, action, (context) => (context.plan ? this.#write(session, context, effect) : this.#read(context, facts, effect)));
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return this.#refused(facts, known, e);
    }
  }

  // ---- Reads --------------------------------------------------------------

  async #read<T>(context: DispatchContext, facts: Facts, effect: (context: DispatchContext) => Promise<EffectResult<T>>): Promise<RunResult<T>> {
    const { ledger } = this.#o;
    const { decision } = context;
    const auditId = await ledger.recordDecision({ decision: decision.outcome === 'approved' ? 'approved' : 'read', facts: { ...facts, operation: decision.operation, approvalRef: decision.outcome === 'approved' ? decision.approvalRef : null } });
    let done: EffectResult<T>;
    try { done = await effect(context); } catch (e) {
      await ledger.finalize(auditId, { status: 'failed', reason: 'READ_FAILED', providerRequestId: e instanceof ProviderRefused ? e.providerRequestId : null });
      return { status: 'failed', auditId, duplicateOf: null, code: 'READ_FAILED', value: null };
    }
    // A result that cannot be recorded is not handed out: finalize throws, and the caller gets AUDIT_UNAVAILABLE.
    await ledger.finalize(auditId, { status: 'succeeded', resultDigest: digestOf(done.value), providerRequestId: done.providerRequestId });
    return { status: 'ok', auditId, duplicateOf: null, code: null, value: done.value };
  }

  // ---- Writes -------------------------------------------------------------

  async #write<T>(session: TrustedSession, context: DispatchContext, effect: (context: DispatchContext) => Promise<EffectResult<T>>): Promise<RunResult<T>> {
    const { ledger } = this.#o;
    const { decision } = context;
    // The engine consumed the approval just before, in the line that made this entry.
    const { auditId } = ledger.byApproval(decision.outcome === 'approved' ? decision.approvalRef : '')!;
    try { await ledger.start(auditId); } catch (e) {
      if (!(e instanceof Refusal) || ledger.halted) throw e;
      await ledger.abandon(auditId, e.code);
      return { status: 'denied', auditId, duplicateOf: null, code: e.code, value: null };
    }
    const result = (status: RunResult<T>['status'], code: string | null, value: T | null = null): RunResult<T> => ({ status, auditId, duplicateOf: null, code, value });
    try {
      const done = await effect(context);
      try { await ledger.finalize(auditId, { status: 'succeeded', resultDigest: digestOf(done.value), providerRequestId: done.providerRequestId }); } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        return result('unknown', 'AUDIT_UNAVAILABLE');
      }
      return result('ok', null, done.value);
    } catch (e) {
      const { accepted } = ledger.entry(auditId)!;
      const certain = !accepted && (e instanceof ProviderRefused || e instanceof NotSent), why = accepted ? 'ACCEPTED_UNSEEN' : e instanceof ProviderRefused ? 'PROVIDER_REFUSED' : e instanceof NotSent ? e.code : e instanceof AcceptedUnseen ? 'ACCEPTED_UNSEEN' : 'NO_ANSWER';
      const providerRequestId = e instanceof ProviderRefused || e instanceof AcceptedUnseen ? e.providerRequestId : null;
      try { await ledger.finalize(auditId, { status: certain ? 'failed' : 'unknown', reason: why, providerRequestId }); } catch (x) {
        if (!(x instanceof Refusal)) throw x;
        return result('unknown', 'AUDIT_UNAVAILABLE');
      }
      if (certain) return result('failed', why);
    }
    const outcome = await this.#readback(session, ledger.entry(auditId)!, context.target.ref);
    return outcome === 'applied' ? result('ok', null) : outcome === 'not-applied' ? result('failed', 'NO_ANSWER') : result('unknown', lossOf(ledger.entry(auditId)!));
  }

  /** Reads the target of an unknown write. Returns the outcome, or null while it is still unknown. */
  async reconcile(session: TrustedSession, auditId: string): Promise<Outcome | null> {
    this.#o.authority.assertSession(session);
    const e = this.#o.ledger.entry(auditId);
    if (e?.status === 'reconciled') return e.outcome;
    if (e?.status !== 'unknown') throw reason('ILLEGAL_TRANSITION');
    return this.#readback(session, e, null);
  }

  async #readback(session: TrustedSession, e: Entry, ref: string | null): Promise<Outcome | null> {
    const { authority, engine, ledger } = this.#o;
    // Before the read, which can last: what it saw may be as old as its start.
    const age = ledger.sinceLoss(e.auditId);
    let observedDigest: string | null = null;
    try { observedDigest = await engine.stateOf(session, ref ?? authority.resolve(session, { kind: e.facts.targetKind as never, alias: e.facts.targetAlias! }).ref); } catch (x) { if (!(x instanceof Refusal)) throw x; }
    // The old state proves nothing while the write may still arrive or reads may be stale.
    // The time runs from the lost answer: the adapter may have sent long after the intent was written.
    const { settleMs = DEFAULT_SETTLE_MS } = this.#o;
    const settled = ledger.entry(e.auditId)?.lossReason !== 'ACCEPTED_UNSEEN' && age >= (typeof settleMs === 'number' ? settleMs : settleMs(e));
    const { beforeDigest, afterDigest } = e.facts;
    // A plan that expects no visible change gives a readback nothing to tell apart.
    const outcome: Outcome | null = beforeDigest === afterDigest ? null : observedDigest === afterDigest ? 'applied' : observedDigest === beforeDigest && settled ? 'not-applied' : null;
    try { await ledger.reconcile(e.auditId, { outcome, observedDigest, actor: session.subject, unlessAccepted: outcome === 'not-applied' }); } catch (x) {
      if (!(x instanceof Refusal)) throw x;
      // Another readback may have settled it meanwhile. If the line could not be written, it stays unknown.
      const now = ledger.entry(e.auditId)!;
      return now.status === 'reconciled' ? now.outcome : null;
    }
    return outcome;
  }

  /** Settles an unknown write that no readback can settle, on the signed word of a person. */
  async resolve(document: SignedDocument): Promise<void> {
    const about: { actor: string; auditId: string | null } = { actor: HOUSEKEEPING.actor, auditId: null };
    try { await this.#settle(document, about); } catch (e) {
      if (!(e instanceof Refusal) || this.#o.ledger.halted) throw e;
      await this.#o.ledger.recordDecision({ decision: 'deny', reason: e.code, predecessor: about.auditId, facts: { ...HOUSEKEEPING, actor: about.actor, operation: 'audit.ledger/resolve' } });
      throw e;
    }
  }

  async #settle(document: SignedDocument, about: { actor: string; auditId: string | null }): Promise<void> {
    const { operators, ledger, authority } = this.#o;
    const bad = (): Refusal => reason('RESOLUTION_INVALID');
    if (!operators) throw bad();
    const { body, issuer } = operators.open('operator', document);
    if (!/^person:[a-z0-9]+(-[a-z0-9]+)*$/.test(issuer)) throw bad();
    about.actor = issuer;
    if (authority.isRevoked(issuer)) throw bad();
    const b = exactFields(body, ['schema', 'auditId', 'unknownDigest', 'project', 'environment', 'outcome', 'evidenceRef', 'decidedAt']) as Resolution | null;
    const e = typeof b?.auditId === 'string' ? ledger.entry(b.auditId) : null;
    about.auditId = e?.auditId ?? null;
    if (!b || !e || b.schema !== RESOLUTION_SCHEMA || b.project !== ledger.project || b.environment !== ledger.environment || (b.outcome !== 'applied' && b.outcome !== 'not-applied')) throw bad();
    if (typeof b.evidenceRef !== 'string' || !/^ref_[A-Za-z0-9_-]{16,64}$/.test(b.evidenceRef)) throw bad();
    // The digest shows that the statement came after the loss. Times would depend on two clocks.
    if (e.unknownDigest === null || b.unknownDigest !== e.unknownDigest || typeof b.decidedAt !== 'string' || !Number.isFinite(instant(b.decidedAt))) throw bad();
    await ledger.reconcile(b.auditId, { outcome: b.outcome, observedDigest: null, actor: issuer, receiptRef: b.evidenceRef });
  }

  // ---- Repeats and refusals -----------------------------------------------

  /** The operation that already answers this request. One that certainly changed nothing does not. */
  #earlier(known: Known): Entry | null {
    const e = this.#o.ledger.find(known.key);
    if (!e || undone(e)) return null;
    const same = e.facts.targetAlias === known.target.alias && e.facts.targetKind === known.target.kind && (known.inputDigest === null ? known.planRefDigest === e.facts.planRefDigest : known.inputDigest === e.facts.inputDigest);
    if (!same) throw reason('IDEMPOTENCY_CONFLICT');
    return e;
  }

  async #repeat<T>(facts: Facts, e: Entry): Promise<RunResult<T>> {
    const auditId = await this.#o.ledger.recordDecision({ decision: 'duplicate', reason: 'DUPLICATE_REQUEST', predecessor: e.auditId, facts });
    const status = e.status === 'unknown' ? 'unknown' : e.status === 'reserved' || e.status === 'started' ? 'pending' : 'ok';
    return { status, auditId, duplicateOf: e.auditId, code: status === 'unknown' ? lossOf(e) : null, value: null };
  }

  async #refused<T>(facts: Facts, known: Known | null, e: Refusal): Promise<RunResult<T>> {
    const { ledger } = this.#o;
    const denied = (auditId: string | null, duplicateOf: string | null = null): RunResult<T> => ({ status: UNAVAILABLE.has(e.code) || (e instanceof PolicyRefusal && e.errorClass === 'UNAVAILABLE') ? 'unavailable' : 'denied', auditId, duplicateOf, code: e.code, value: null });
    if (ledger.halted) return { status: 'unavailable', auditId: null, duplicateOf: null, code: 'AUDIT_UNAVAILABLE', value: null };
    try {
      if (e instanceof PolicyRefusal && e.usedApproval !== null) {
        const { auditId } = ledger.byApproval(e.usedApproval)!;
        await ledger.abandon(auditId, e.code);
        return denied(auditId);
      }
      // The same request got ahead of this one while both were being decided.
      const first = known && (e.code === 'DUPLICATE_REQUEST' || e.code === 'APPROVAL_USED') ? ledger.find(known.key) : null;
      if (first && !undone(first)) return await this.#repeat(facts, first);
      // Or it has already finished, and its own effect is the change that this one ran into.
      const done = known && e.code === 'STATE_CHANGED' ? ledger.find(known.key) : null;
      if (done && !undone(done) && done.facts.inputDigest === known!.inputDigest) return await this.#repeat(facts, done);
      return denied(await ledger.recordDecision({ decision: e.code === 'APPROVAL_REQUIRED' ? 'needsGrant' : 'deny', reason: e.code, facts }));
    } catch (x) {
      if (!(x instanceof Refusal)) throw x;
      return { status: 'unavailable', auditId: null, duplicateOf: null, code: 'AUDIT_UNAVAILABLE', value: null };
    }
  }

  // ---- Export -------------------------------------------------------------

  /** The records of this project and environment in a time window. The export is recorded first. */
  async export(session: TrustedSession, window: { readonly from: number; readonly to: number }): Promise<AuditExport> {
    const { authority, ledger, clock } = this.#o;
    authority.assertSession(session);
    const facts: Facts = { actor: session.subject, operation: 'audit.ledger/export', policyRevision: session.policyRevision };
    const allowed = session.project === ledger.project && session.environment === ledger.environment && session.entitlements.includes('sensitive-read')
      && window.from >= FIRST_MS && window.from <= window.to && window.to <= LAST_MS;
    await ledger.recordDecision({ decision: allowed ? 'read' : 'deny', reason: allowed ? null : 'EXPORT_DENIED', facts });
    if (!allowed) throw reason('EXPORT_DENIED');
    const records = ledger.records.filter((r) => { const at = Date.parse(r.timestamps.recordedAt); return at >= window.from && at < window.to; });
    return {
      schema: EXPORT_SCHEMA, project: ledger.project, environment: ledger.environment, window: { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() }, exportedAt: new Date(clock.now()).toISOString(), head: ledger.head,
      counters: { records: records.length, redactedValues: records.reduce((n, r) => n + r.redacted, 0), retiredRecords: ledger.retired, unresolved: ledger.unresolved().length }, records,
    };
  }

  // ---- Facts --------------------------------------------------------------

  /** What can be said about a request without trusting it. Caller text appears only inside a digest. */
  #facts(session: TrustedSession, action: ActionRequest): Facts {
    const { engine, authority } = this.#o;
    const base = { actor: session.subject, policyRevision: session.policyRevision, inputDigest: digestOf({ operation: action.operation, target: action.target, planRef: action.planRef ?? null, requestId: action.requestId ?? null }), operation: engine.registered(action.operation) ? action.operation : 'unregistered' };
    try { const { alias, kind } = authority.open(session, action.target); return { ...base, targetAlias: alias, targetKind: kind }; } catch { return base; }
  }

  #known(session: TrustedSession, action: ActionRequest): Known | null {
    if (action.planRef === undefined) return null;
    const { ledger, authority } = this.#o;
    let plan: Plan | null = null;
    try { const p = this.#o.plan(session, action.planRef); if (validate(PLAN, p).valid) plan = p as Plan; } catch { /* the engine refuses it */ }
    if (action.requestId === undefined && !plan) return null;
    try {
      const { alias, kind } = authority.open(session, action.target);
      const target = { kind, alias };
      return {
        key: operationKey({ project: ledger.project, environment: ledger.environment, actor: session.subject, operation: action.operation, idempotency: action.requestId === undefined ? digestJson(plan) : digestJson(action.requestId) }),
        planRefDigest: digestJson(action.planRef), beforeDigest: plan && plan.beforeDigest, inputDigest: plan && writeDigest({ operation: action.operation, target, beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest }), target,
      };
    } catch { return null; }
  }
}

type Facts = Parameters<Ledger['recordDecision']>[0]['facts'];
const lossOf = (e: Entry): string => (e.lossReason === 'ACCEPTED_UNSEEN' ? 'ACCEPTED_UNSEEN' : 'NO_ANSWER');
const UNAVAILABLE: ReadonlySet<string> = new Set(['AUDIT_UNAVAILABLE']);
/** A digest of anything JSON can hold. What it cannot hold has no digest, and its place in the record stays empty. */
function digestOf(value: unknown): string | null { try { return value === undefined ? null : digestJson(value); } catch { return null; } }
