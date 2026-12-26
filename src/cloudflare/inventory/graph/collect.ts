// Runs one read operation, page by page, inside the assigned scope.
//
// Nothing reaches the transport until the session, the scope, the operation,
// its grants, the policy and the audit record have all agreed. The scope is read
// again before every page, and a change discards what was already collected.
import { isoTime, type Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { LIMITS, operationId, type OperationSpec } from '../../architecture/catalog/index.ts';
import type {
  AssignedAccount, AssignedScope, AssignedZone, AuditEvent, AuditPort, FailureCode, Params, PolicyPort, ResolvedScope, ScopePort, TransportPort, TransportResult, TrustedSession,
} from './ports.ts';

export type CoverageState =
  /** Every page was read, so a resource that is not in it does not exist. */
  | 'complete'
  /** Something is missing. Nothing may be called absent. */
  | 'partial'
  /** Not permitted. Nothing is known. */
  | 'inaccessible'
  /** The provider did not answer. Nothing is known. */
  | 'unavailable'
  /** Switched off for this project. No call was made. */
  | 'disabled';

export const COVERAGE_REASONS = [
  'NOT_ENABLED', 'PERMISSION_UNDECLARED', 'GRANT_MISSING', 'POLICY_DENIED', 'GRANT_REQUIRED', 'PROVIDER_DENIED', 'SCOPE_CHANGED',
  'LISTING_INCOMPLETE', 'CONFLICTING_ITEM', 'MALFORMED_ITEM', 'MALFORMED_PAGE', 'THROTTLED', 'TIMEOUT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_FAILED', 'NOT_FOUND', 'PARTIAL_ANSWER', 'BUDGET_SPENT', 'CANCELLED', 'DOMAIN_OUTSIDE_SCOPE',
] as const;
export type CoverageReason = (typeof COVERAGE_REASONS)[number];

export interface Coverage {
  readonly state: CoverageState;
  readonly reasons: readonly CoverageReason[];
  readonly calls: number;
  readonly observedAt: string;
}

export interface Collected<T> { readonly items: readonly T[]; readonly coverage: Coverage }

export interface CollectorPorts {
  readonly session: TrustedSession;
  readonly scopes: ScopePort;
  readonly policy: PolicyPort;
  readonly audit: AuditPort;
  readonly transport: TransportPort;
  readonly clock: Clock;
}

export interface Place {
  /** Alias of an assigned account. */
  readonly account: string;
  /** Alias of an assigned zone. */
  readonly zone?: string;
  /** Path variables other than the account and zone, taken from an assigned resource. */
  readonly path?: Readonly<Record<string, string>>;
}

export interface Reading<T> {
  readonly operation: OperationSpec;
  readonly place: Place;
  readonly params?: Params;
  /** Finds the items in one page's result. Null means the page has an unexpected shape. */
  readonly items: (result: unknown) => readonly unknown[] | null;
  /** Keeps only safe fields. Null drops an item that is malformed; `skip` drops one that is not in scope. */
  readonly project: (item: unknown) => T | null | typeof SKIP;
  /** Identity for removing duplicates across pages. */
  readonly identity: (item: T) => string;
  /** For a read of one named resource: "not found" is then an answer. For a listing it never is. */
  readonly single?: true;
  /** Fewer pages than the operation allows, when several reads of it share one job. */
  readonly maxPages?: number;
}

export const SKIP = Symbol('not in scope');

const FAILURE: Readonly<Record<FailureCode, readonly [CoverageState, CoverageReason]>> = {
  INVALID: ['unavailable', 'PROVIDER_FAILED'],
  DENIED: ['inaccessible', 'PROVIDER_DENIED'],
  NOT_SENT: ['inaccessible', 'POLICY_DENIED'],
  NOT_FOUND: ['unavailable', 'NOT_FOUND'],
  UNAVAILABLE: ['unavailable', 'PROVIDER_UNAVAILABLE'],
  STALE: ['unavailable', 'PROVIDER_FAILED'],
  PARTIAL: ['unavailable', 'PROVIDER_FAILED'],
  THROTTLED: ['unavailable', 'THROTTLED'],
  TIMEOUT: ['unavailable', 'TIMEOUT'],
  PROVIDER: ['unavailable', 'PROVIDER_FAILED'],
  UNKNOWN: ['unavailable', 'PROVIDER_FAILED'],
};

/** The scope for this session now, or null when it has ended or does not match. */
export function currentScope(ports: Pick<CollectorPorts, 'session' | 'scopes' | 'clock'>): AssignedScope | null {
  const { session, scopes, clock } = ports;
  if (!(clock.now() < session.expiresAt)) return null;
  const scope = scopes.current(session);
  if (scope === null || scope.project !== session.project || scope.environment !== session.environment || !(clock.now() < scope.expiresAt)) return null;
  return scope;
}

/** All of the scope counts: a resource can be unassigned without a new revision. */
export const authorityOf = (s: AssignedScope): string => digestJson(s);

export function writeAudit(ports: Pick<CollectorPorts, 'audit' | 'session' | 'clock'>, event: Omit<AuditEvent, 'at' | 'actor' | 'project' | 'environment'>): string {
  const { session, audit, clock } = ports;
  const id = audit.record({ at: isoTime(clock), actor: session.subject, project: session.project, environment: session.environment, ...event });
  if (id === null) throw new Refusal('AUDIT_UNAVAILABLE', 'the audit record could not be stored, so the operation did not run');
  return id;
}

function preflight(ports: CollectorPorts, scope: AssignedScope, op: OperationSpec, account: AssignedAccount, zone: AssignedZone | undefined, place: Place):
  readonly [CoverageState, CoverageReason] | null {
  const id = operationId(op);
  if (op.feature.state !== 'offline' || !scope.allowedOps.includes(id)) return ['disabled', 'NOT_ENABLED'];
  // A token of the account is the only way in that this broker has. Nothing else is tried.
  if (op.permissions.auth !== 'account-token') return ['inaccessible', 'PERMISSION_UNDECLARED'];
  if (op.permissions.evidence === null || !op.permissions.candidates.length) return ['inaccessible', 'PERMISSION_UNDECLARED'];
  const granted = op.permissions.candidates.some((c) => (c.scope === 'zone' ? zone?.grants : c.scope === 'account' ? account.grants : undefined)?.includes(c.group));
  if (!granted) return ['inaccessible', 'GRANT_MISSING'];
  const risk = op.risk[scope.environment];
  if (risk !== 'R' && risk !== 'S') return ['inaccessible', 'POLICY_DENIED'];
  const target = digestJson([account.accountId, zone?.zoneId ?? null, place.path ?? {}]);
  const decision = ports.policy.authorize(ports.session, target, { operationId: id, risk }, ports.clock);
  if (decision === 'approved' || (decision === 'read' && risk === 'R')) return null;
  return decision === 'deny' ? ['inaccessible', 'POLICY_DENIED'] : ['inaccessible', 'GRANT_REQUIRED'];
}

/** Rejects when the signal aborts, even if the transport ignores it. The caller knows why it aborted. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new Refusal('TIMEOUT', 'the read was stopped'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export async function collect<T>(ports: CollectorPorts, reading: Reading<T>, deadlineMs: number = reading.operation.budget.deadlineMs, signal?: AbortSignal): Promise<Collected<T>> {
  const { operation: op, place } = reading;
  const { clock } = ports;
  const started = clock.now();
  if (op.provider.kind === 'local' || op.effect !== 'read') throw new Error(`${operationId(op)} is not a provider read`);
  if (!(Number.isInteger(deadlineMs) && deadlineMs >= LIMITS.deadlineMs.min && deadlineMs <= LIMITS.deadlineMs.max)) throw new Refusal('INVALID', 'the deadline is out of range');
  const id = operationId(op);
  const inputDigest = digestJson({ op: id, place, params: reading.params ?? {} });
  const requestIds: string[] = [];
  let calls = 0;
  const finish = (state: CoverageState, reasons: Iterable<CoverageReason>, items: readonly T[] = []): Collected<T> => {
    const coverage = { state, reasons: [...new Set(reasons)].sort(), calls, observedAt: isoTime(clock) };
    writeAudit(ports, {
      operation: id, phase: calls ? 'result' : 'denied', policyRevision: scope?.policyRevision ?? null, inputDigest,
      outcome: [state, ...coverage.reasons].join(' '), providerRequestIds: requestIds, calls, durationMs: clock.now() - started,
    });
    return { items, coverage };
  };

  const scope = currentScope(ports);
  const account = scope?.accounts.find((a) => a.alias === place.account);
  const zone = place.zone === undefined ? undefined : scope?.zones.find((z) => z.alias === place.zone);
  // The same answer whether the place does not exist or belongs to someone else.
  if (!scope || !account || (place.zone !== undefined && zone?.account !== account.alias) || (op.scope.boundary === 'zone') !== (place.zone !== undefined)) return finish('inaccessible', ['POLICY_DENIED']);
  const refused = preflight(ports, scope, op, account, zone, place);
  if (refused) return finish(refused[0], [refused[1]]);
  if (signal?.aborted) return finish('unavailable', ['CANCELLED']);
  const authority = authorityOf(scope);
  const ended = (): boolean => { const now = currentScope(ports); return now === null || authorityOf(now) !== authority; };
  writeAudit(ports, { operation: id, phase: 'intent', policyRevision: scope.policyRevision, inputDigest, outcome: 'permitted', providerRequestIds: [], calls: 0, durationMs: 0 });

  const resolved: ResolvedScope = { accountId: account.accountId, ...(zone ? { zoneId: zone.zoneId } : {}), path: { ...place.path } };
  const params: Params = { ...reading.params, ...(op.paging && op.paging.codec !== 'single' ? { pageSize: op.paging.pageSize } : {}) };
  const abort = new AbortController();
  const cancel = clock.after(deadlineMs, () => abort.abort());
  const stop = (): void => abort.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const seen = new Set<string>();
  const found = new Map<string, T>();
  const digests = new Map<string, string>();
  const reasons = new Set<CoverageReason>();
  let next: string | undefined;
  try {
    for (;;) {
      if (ended()) return finish('inaccessible', ['SCOPE_CHANGED']);
      let page: TransportResult;
      calls += 1;
      try {
        page = await abortable(ports.transport.request(id, resolved, params, abort.signal, next), abort.signal);
      } catch (error) {
        // Whatever the transport threw may hold provider text. Only its kind is kept.
        page = { ok: false, code: error instanceof Refusal && error.code === 'TIMEOUT' ? 'TIMEOUT' : 'UNKNOWN', requestId: null };
      }
      if (ended()) return finish('inaccessible', ['SCOPE_CHANGED']);
      if (signal?.aborted) return finish('unavailable', ['CANCELLED']);
      if (page.requestId !== null && /^[A-Za-z0-9-]{1,64}$/.test(page.requestId)) requestIds.push(page.requestId);
      if (!page.ok) {
        const [state, reason] = FAILURE[page.code] ?? FAILURE.UNKNOWN;
        if (reason === 'NOT_FOUND' && reading.single) return finish('complete', [reason]);
        // After a first page something is known, so the answer is incomplete, not missing.
        return calls > 1 ? finish('partial', [...reasons, 'LISTING_INCOMPLETE', reason], [...found.values()]) : finish(state, [reason]);
      }
      if (page.partialErrors) reasons.add('PARTIAL_ANSWER');
      if (page.incomplete) reasons.add('LISTING_INCOMPLETE');
      const items = reading.items(page.result);
      // Nothing could be read. An empty list would look as if there were nothing.
      if (items === null && calls === 1) return finish('unavailable', [...reasons, 'MALFORMED_PAGE']);
      if (items === null) reasons.add('MALFORMED_PAGE');
      for (const item of items ?? []) {
        const kept = reading.project(item);
        if (kept === SKIP && !reading.single) continue;
        // Asked for one thing by name, an answer about something else is no answer.
        if (kept === null || kept === SKIP) { reasons.add('MALFORMED_ITEM'); continue; }
        const identity = reading.identity(kept);
        const digest = digestJson(kept);
        const before = digests.get(identity);
        digests.set(identity, digest);
        if (before === undefined) found.set(identity, kept);
        // Two answers for one identity cannot both be right, so neither is kept. Page order must not decide.
        else if (before !== digest) { found.delete(identity); reasons.add('CONFLICTING_ITEM'); }
      }
      if (page.next === null) break;
      if (!op.paging || op.paging.codec === 'single' || seen.has(page.next) || calls >= Math.min(op.paging.maxPages, reading.maxPages ?? Infinity)) { reasons.add('LISTING_INCOMPLETE'); break; }
      seen.add(page.next);
      next = page.next;
    }
  } finally {
    cancel();
    signal?.removeEventListener('abort', stop);
  }
  return finish(reasons.size ? 'partial' : 'complete', reasons, [...found.values()]);
}
