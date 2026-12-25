// Puts the policy engine (#83) and its ledger (#84) in front of a deployment.
// One call is one action there: decided, recorded and, for a write, reserved
// before the broker runs. Outside such an action every port here says no.
//
// The types are written out, so that this file needs nothing from those issues.
import { AsyncLocalStorage } from 'node:async_hooks';
import { type Clock, isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Envelope, TrustedSession } from '../boundary/port.ts';
import { type Catalog, checkResult, type ErrorCode, type OperationSpec, type ResolvedCall, resolveCall, type Result, type Status } from '../catalog/runtime.ts';
import type { ResolvedScope } from '../transport/index.ts';
import type { Deployment, DeploymentIntent, DeploymentPorts } from './compose.ts';
import type { Installation } from './installation.ts';

/** `planRef` is there for a write, and `requestId` lets the ledger find a repeat. */
export interface PolicedAction { readonly operation: string; readonly target: string; readonly requestId: string; readonly planRef?: string; readonly recoveryEvidenceRef?: string }
/** The secret of #75. It does not hand out a result that repeats it. */
interface Lease { use<T>(fn: (material: string) => T | Promise<T>): Promise<T> }
export interface PolicedContext {
  readonly target: { readonly ref: string };
  /** The approved plan, or null for a read. */
  readonly plan: unknown;
  lease(permissionGroup: string, ref: string): Promise<Lease>;
}
export interface AuditedPort<S> {
  run<T>(identity: S, action: PolicedAction, effect: (context: PolicedContext) => Promise<{ readonly value: T; readonly providerRequestId?: string }>): Promise<{ readonly status: string; readonly auditId: string | null; readonly duplicateOf: string | null; readonly code: string | null; readonly value: T | null }>;
  /** Reads the target of a write whose outcome is unknown. Null while it still is. */
  reconcile(identity: S, auditId: string): Promise<'applied' | 'not-applied' | null>;
}
export interface Approval { readonly planRef: string; readonly inputDigest: string; readonly recoveryEvidenceRef?: string }
/** The digest of all that a call asks for. Its request id and deadline change nothing about that. */
export function approvedInput(input: ResolvedCall['input']): string { const { requestId: _r, deadlineMs: _d, ...rest } = input as JsonObject; return digestJson(rest); }
export interface PolicedOptions<S> {
  readonly clock: Clock;
  readonly catalog: Catalog;
  readonly installation: Installation;
  readonly audited: AuditedPort<S>;
  /** The session of the profile authority (#75) that this one stands for, or null. */
  readonly identityOf: (session: TrustedSession) => S | null;
  /** What was approved for this call. The caller cannot name it, so the host looks it up. `inputDigest` is `approvedInput` of what the approver saw: any other input has no approval. */
  readonly approvalOf: (session: TrustedSession, call: ResolvedCall) => Approval | null;
  /** The real identifiers behind the target. Asked only inside an allowed action. */
  readonly scopeOf: (identity: S, spec: OperationSpec, context: PolicedContext) => ResolvedScope | null | Promise<ResolvedScope | null>;
  /** The handle that the credential is opened for: the target, or for a project the account or zone of the operation. */
  readonly ownerOf: (identity: S, spec: OperationSpec, context: PolicedContext) => string;
  /** The error by which the ledger knows that the provider certainly did nothing: `ProviderRefused` of #84. */
  readonly refused: (providerRequestId: string | null) => Error;
  /** Keeps refusals that never became an action, for example `ledgerAudit`. */
  readonly audit: DeploymentPorts['audit'];
}
interface Running<S> { readonly identity: S; readonly operation: string; readonly context: PolicedContext; secret: string | null; claimed: boolean; auditId: string | null; providerRequestId: string | null }
const STALE = new Set(['SESSION_NOT_LIVE', 'STATE_CHANGED', 'PRECONDITION']);
const NO_RECORD = 'ref_no-audit-record-0000';

export interface Policed {
  readonly ports: Pick<DeploymentPorts, 'authorize' | 'credentials' | 'writes' | 'audit'>;
  /** The way in for an adapter. The deployment has to be made with `ports`. */
  over(deployment: Deployment): { readonly call: (envelope: Envelope, session: TrustedSession, signal: AbortSignal) => Promise<Result> };
  /** Asks again what became of a write, by the audit id that the caller got. */
  settle(session: TrustedSession, auditId: string): Promise<'applied' | 'not-applied' | null>;
}

export function policed<S>(o: PolicedOptions<S>): Policed {
  const { catalog, installation, audited } = o, running = new AsyncLocalStorage<Running<S>>();
  const specs = new Map(catalog.operations.map((s) => [`${s.tool}/${s.variant}`, s]));
  /** The broker's record of each write that the ledger calls unknown. It holds the package in place until then. */
  const open = new Map<string, string>();
  const settled = (auditId: string): void => {
    const mine = open.get(auditId);
    if (mine === undefined) return;
    open.delete(auditId);
    if (installation.unresolved.includes(mine)) installation.reconciled(mine);
  };

  /** The engine decides which group, for which class and only while the action runs. */
  const opened = async (now: Running<S>): Promise<Lease | null> => {
    const spec = specs.get(now.operation)!;
    for (const { group } of spec.permissions.candidates) {
      try { return await now.context.lease(group, o.ownerOf(now.identity, spec, now.context)); } catch (e) { if (!(e instanceof Refusal)) throw e; }
    }
    return null;
  };

  const ports: Policed['ports'] = {
    async authorize(_session, spec, input) {
      const now = running.getStore();
      return now && now.operation === `${spec.tool}/${spec.variant}` && input.target === now.context.target.ref ? o.scopeOf(now.identity, spec, now.context) : null;
    },
    credentials: {
      async lease(scope, operation) {
        const now = running.getStore();
        if (!now || now.operation !== operation || now.secret === null) return null;
        // Opened again for every request, so that a stop or a revocation counts between two of them.
        const { secret } = now, same = await (await opened(now))?.use((m) => m === secret);
        return same === true ? { ref: scope.credentialRef, secret } : null;
      },
    },
    // The ledger took the reservation before the action started, and it gives one action one write.
    writes: { claim: (_scope, operation) => { const now = running.getStore(); if (!now || now.operation !== operation || !now.context.plan || now.claimed) return false; now.claimed = true; return true; } },
    audit: {
      // The record of the action is there already. A second one would count the call twice.
      begin(intent: DeploymentIntent) { const now = running.getStore(); if (!now) return o.audit.begin(intent); now.auditId ??= intent.auditId; },
      end(auditId, outcome) {
        const now = running.getStore();
        if (!now) return o.audit.end(auditId, outcome);
        now.providerRequestId = outcome.attempts.at(-1)?.providerRequestId ?? now.providerRequestId;
      },
    },
  };

  const call = async (deployment: Deployment, envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<Result> => {
    let made: ResolvedCall | null = null, identity: S | null = null;
    try { made = resolveCall(catalog, envelope.tool, envelope.input as JsonObject); identity = deployment.sessions.holds(session) ? o.identityOf(session) : null; } catch { /* the deployment refuses it and keeps a record */ }
    if (!made || identity === null) return deployment.call(envelope, session, signal);
    const known = made, { spec, operation } = known, write = spec.effect !== 'read', { requestId, target } = known.input as { readonly requestId: string; readonly target: string };
    let approval: Pick<PolicedAction, 'planRef' | 'recoveryEvidenceRef'> = {};
    // A lookup that fails has found nothing. The engine then refuses the write, and the ledger has that.
    if (write) try { const a = o.approvalOf(session, known); if (a && a.inputDigest === approvedInput(known.input)) approval = { planRef: a.planRef, ...(a.recoveryEvidenceRef === undefined ? {} : { recoveryEvidenceRef: a.recoveryEvidenceRef }) }; } catch { /* no approval */ }
    // What was decided on is what runs, whatever becomes of the caller's object meanwhile.
    const decided: Envelope = { tool: spec.tool, input: known.input };
    let now: Running<S> | null = null, answer: Result | null = null;
    const done = await audited.run(identity, { operation, target, requestId, ...approval }, (context) => running.run(now = { identity: identity!, operation, context, secret: null, claimed: false, auditId: null, providerRequestId: null }, async () => {
      const mine = now!, lease = await opened(mine), run = (): Promise<Result> => deployment.call(decided, session, signal);
      // The secret stays inside `use` for as long as the call runs. Without one the deployment refuses the call.
      // An answer that repeats it does not come out, and then nobody gets one.
      answer = lease === null ? await run() : await lease.use(async (secret) => { mine.secret = secret; try { return await run(); } finally { mine.secret = null; } });
      const { providerRequestId } = mine, { status } = answer;
      if (status === 'ok' || status === 'partial') return { value: answer, ...(providerRequestId === null ? {} : { providerRequestId }) };
      // Only a write can be unclear. Every other answer says that nothing was changed.
      if (status === 'unknown') throw new Error('the outcome is unknown');
      throw o.refused(providerRequestId);
    }));
    const held = (now as Running<S> | null)?.auditId ?? null;
    if (done.auditId !== null && held !== null && installation.unresolved.includes(held)) { open.set(done.auditId, held); if (done.status !== 'unknown') settled(done.auditId); }
    return result(known, requestId, done, answer, now !== null);
  };

  function result(known: ResolvedCall, requestId: string, done: Awaited<ReturnType<AuditedPort<S>['run']>>, answer: Result | null, ran: boolean): Result {
    const { auditId, duplicateOf, code } = done, write = known.spec.effect !== 'read';
    const say = (status: Status, error: ErrorCode, ...warnings: string[]): Result => checkResult(known, {
      v: 1, requestId, status, evidenceRefs: duplicateOf === null ? [] : [duplicateOf], observedAt: isoTime(o.clock), warnings: [...new Set([...(answer?.warnings ?? []), ...warnings])].sort(), auditId: auditId ?? NO_RECORD, error: { code: error, retryable: false },
    });
    if (auditId === null || code === 'AUDIT_UNAVAILABLE') return say(write && ran ? 'unknown' : 'unavailable', write && ran ? 'UNKNOWN' : 'UNAVAILABLE', 'audit-unavailable');
    // The answer to a repeat, or to a write that was only found by reading, is lost. Then this says what is known and gives no data.
    if (duplicateOf !== null) return say('unknown', 'UNKNOWN', 'duplicate', ...(done.status === 'ok' ? ['applied'] : []));
    if (answer !== null && answer.status !== 'unknown') return checkResult(known, { ...answer, auditId });
    if (ran && done.status !== 'failed') return say('unknown', 'UNKNOWN', ...(done.status === 'ok' ? ['applied'] : []));
    if (ran) return say('failed', 'PROVIDER', ...(write ? ['not-applied'] : []));
    if (done.status === 'unavailable') return say('unavailable', 'UNAVAILABLE');
    return say('denied', STALE.has(code ?? '') && known.spec.errors.includes('STALE') ? 'STALE' : 'DENIED', ...(code === 'APPROVAL_REQUIRED' ? ['approval-required'] : []));
  }

  return {
    ports,
    over: (deployment) => Object.freeze({ call: (e: Envelope, s: TrustedSession, signal: AbortSignal) => call(deployment, e, s, signal) }),
    async settle(session, auditId) {
      const identity = o.identityOf(session);
      if (identity === null) throw new Refusal('SESSION_NOT_LIVE', 'the session has ended');
      const outcome = await audited.reconcile(identity, auditId);
      if (outcome !== null) settled(auditId);
      return outcome;
    },
  };
}
