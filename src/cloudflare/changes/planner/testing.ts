// Test-only stand-ins for the other issues' services and for Cloudflare. They
// hold everything in memory and make no call. Nothing here may back a real run.
import { ManualClock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { EffectPorts, EffectRequest } from './effect.ts';
import { allOperations, KIND_NAMES, KINDS, normalize, type Kind } from './kinds.ts';
import type { Locks } from './locks.ts';
import { collectClaims, PROJECTION_SCHEMA_ID, type ManagerProjection } from './ownership.ts';
import { stateDigest, type ChangePlan, type ChangeRequest, type PlannerContext } from './plan.ts';
import type { ChangePolicy, Decision, Desired, DispatchRequest, DispatchResult, Entry, EntryState, Evidence, Grant, Ledger, PriceBook, Provider, Reservation, Snapshot } from './ports.ts';
import { iso, refFor, type Environment, type Manager, type Value } from './primitives.ts';

export const SCOPE = 'ref_acct-synthetic01';
export const PROJECT = 'ref_project-synthetic01';
export const ACTOR = 'ref_agent-executor01';
export const POLICY: ChangePolicy = {
  revision: digestJson('synthetic policy 1'), planTtlMs: 900_000, maxSnapshotAgeMs: 300_000, maxOwnerAgeMs: 3_600_000, budgeted: ['d1.database', 'r2.bucket', 'queue', 'kv.namespace'],
  currency: 'USD', approvalAboveMinor: 1_000, capMinor: 10_000, destructive: false,
};

export interface Resource {
  readonly ref: string; readonly kind: Kind; readonly alias: string; readonly value: Value | null;
  readonly environment?: Environment; readonly scopeRef?: string; readonly isolated?: boolean; readonly dependents?: readonly string[]; readonly manager?: Manager;
}
type Stored = Required<Resource>;

/** What goes wrong with the next write. Each is used once. */
export type Fault =
  | 'reject' | 'not-sent'
  /** The request never arrives and no answer comes. */
  | 'lost-request'
  /** The change is made, but the answer never comes. */
  | 'lost-answer'
  /** Accepted; readers see it only after `delayMs`. */
  | 'delayed'
  /** No answer, and the change is made after `delayMs`. */
  | 'late'
  /** Something else than what was asked is stored. */
  | 'diverge';

/** Keeps resources, applies writes and counts them. */
export class SimulatedCloud implements Provider {
  readonly clock: ManualClock;
  readonly resources = new Map<string, Stored>();
  readonly writes: { readonly operationId: string; readonly targetRef: string; readonly applied: boolean }[] = [];
  readonly reads: string[] = [];
  readonly faults: { fault: Fault; delayMs?: number }[] = [];
  readonly inaccessible = new Set<string>();
  readonly unknownFields = new Map<string, readonly string[]>();
  /** Runs once at the start of the next write or read. */
  onWrite: (() => void) | null = null;
  onRead: ((targetRef: string) => void) | null = null;
  #visible: { at: number; ref: string; value: Value | null }[] = [];

  constructor(clock: ManualClock) { this.clock = clock; }

  put(r: Resource): void {
    this.resources.set(r.ref, { environment: 'development', scopeRef: SCOPE, isolated: true, dependents: [], manager: KINDS[r.kind].executors[0] ?? 'api', ...r, value: r.value === null ? null : normalize(r.kind, r.value) });
  }

  #settle(): void {
    for (const v of this.#visible.filter((x) => x.at <= this.clock.now())) this.#store(v.ref, v.value);
    this.#visible = this.#visible.filter((x) => x.at > this.clock.now());
  }
  #store(ref: string, value: Value | null): void {
    const r = this.resources.get(ref);
    if (r) this.resources.set(ref, { ...r, value });
  }

  snapshot(ref: string): Snapshot {
    this.#settle();
    const r = this.resources.get(ref);
    if (!r) throw new Error('the simulator does not know this handle');
    const hidden = this.inaccessible.has(ref);
    const value = hidden ? null : r.value;
    const body = {
      targetRef: ref, kind: r.kind, environment: r.environment, scopeRef: r.scopeRef, alias: r.alias, state: hidden ? 'inaccessible' : value === null ? 'absent' : 'present',
      aliasTaken: value === null && [...this.resources.values()].some((o) => o.ref !== ref && o.kind === r.kind && o.alias === r.alias && o.scopeRef === r.scopeRef && o.value !== null),
      complete: !hidden, value, digest: stateDigest(r.kind, value), observedAt: iso(this.clock.now()), isolated: r.isolated, unknownFields: this.unknownFields.get(ref) ?? [], dependents: r.dependents,
    } as const;
    return { ref: refFor('snap', body), ...body };
  }

  async read(targetRef: string): Promise<Snapshot> {
    this.reads.push(targetRef);
    const hook = this.onRead;
    this.onRead = null;
    hook?.(targetRef);
    return this.snapshot(targetRef);
  }

  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    const hook = this.onWrite;
    this.onWrite = null;
    hook?.();
    this.#settle();
    const { fault, delayMs = 60_000 } = this.faults.shift() ?? { fault: null };
    const applied = fault === null || !['reject', 'not-sent', 'lost-request'].includes(fault);
    if (fault !== 'not-sent') this.writes.push({ operationId: q.operationId, targetRef: q.targetRef, applied });
    if (!(Date.parse(q.notAfter) > this.clock.now())) { this.writes.pop(); return { kind: 'not-sent', code: 'TOO_LATE' }; }
    if (fault === 'reject') return { kind: 'rejected', code: 'PROVIDER' };
    if (fault === 'not-sent') return { kind: 'not-sent', code: 'UNAVAILABLE' };
    if (fault === 'delayed' || fault === 'late') this.#visible.push({ at: this.clock.now() + delayMs, ref: q.targetRef, value: q.value });
    else if (fault === 'diverge') this.#store(q.targetRef, null);
    else if (applied) this.#store(q.targetRef, q.value);
    if (fault === 'lost-request' || fault === 'lost-answer' || fault === 'late') {
      queueMicrotask(() => this.clock.advance(q.deadlineMs));
      return new Promise(() => { /* no answer */ });
    }
    return { kind: 'accepted', receiptRef: refFor('rcpt', { n: this.writes.length, target: q.targetRef }) };
  }

  /** Writes that changed something, per target. */
  effects(targetRef?: string): number { return this.writes.filter((w) => w.applied && (targetRef === undefined || w.targetRef === targetRef)).length; }
}

const ENDED: readonly EntryState[] = ['succeeded', 'failed', 'reconciled'];
export type Boundary = 'recordDecision' | 'reserve' | 'start' | 'abandon' | 'finalize' | 'reconcile' | 'get' | 'find';

/** In memory, so it is not durable. `failAt` breaks one method, before or after it commits. */
export class MemoryLedger implements Ledger {
  readonly decisions: Decision[] = [];
  readonly entries = new Map<string, Entry>();
  readonly grants = new Set<string>();
  failAt: { at: Boundary; when: 'before' | 'after'; times: number } | null = null;

  #commit<T>(at: Boundary, work: () => T): T {
    const f = this.failAt?.at === at && this.failAt.times > 0 ? this.failAt : null;
    if (f) f.times -= 1;
    if (f?.when === 'before') throw new Error('synthetic ledger failure');
    const out = work();
    if (f) throw new Error('synthetic ledger failure');
    return out;
  }
  #set(ref: string, from: readonly EntryState[], change: Partial<Entry>): Entry {
    const e = this.entries.get(ref);
    if (!e || !from.includes(e.state)) throw new Error('not an allowed transition');
    const next = { ...e, ...change };
    this.entries.set(ref, next);
    return next;
  }

  async recordDecision(d: Decision): Promise<string> { return this.#commit('recordDecision', () => { this.decisions.push(d); return refFor('audit', { n: this.decisions.length, d }); }); }
  async reserve(e: Omit<Entry, 'ref' | 'state' | 'code' | 'startedAt' | 'receiptDigest'>): Promise<Reservation> {
    return this.#commit('reserve', () => {
      const ref = refFor('entry', { plan: e.planRef });
      const old = this.entries.get(ref);
      if (old) return { status: 'duplicate', entry: old };
      const busy = [...this.entries.values()].find((x) => x.targetRef === e.targetRef && !ENDED.includes(x.state));
      if (busy) return { status: 'busy', entry: busy };
      if (this.grants.has(e.grantRef)) return { status: 'grant-used' };
      this.grants.add(e.grantRef);
      const entry: Entry = { ...e, ref, state: 'reserved', code: 'RESERVED', startedAt: null, receiptDigest: null };
      this.entries.set(ref, entry);
      return { status: 'reserved', entry };
    });
  }
  async start(ref: string, at: string): Promise<Entry> { return this.#commit('start', () => this.#set(ref, ['reserved'], { state: 'pending', code: 'STARTED', startedAt: at })); }
  async abandon(ref: string, code: string): Promise<Entry> { return this.#commit('abandon', () => this.#set(ref, ['reserved'], { state: 'failed', code })); }
  async finalize(ref: string, state: Exclude<EntryState, 'reserved' | 'reconciled'>, code: string, receiptDigest: string | null): Promise<Entry> {
    return this.#commit('finalize', () => this.#set(ref, ['pending'], { state, code, receiptDigest }));
  }
  async reconcile(ref: string, outcome: 'succeeded' | 'failed', code: string, receiptDigest: string | null): Promise<Entry> {
    return this.#commit('reconcile', () => this.#set(ref, ['pending', 'unknown'], { state: 'reconciled', code: outcome === 'failed' ? 'NOT_APPLIED' : code, receiptDigest }));
  }
  async get(ref: string): Promise<Entry | null> { return this.#commit('get', () => this.entries.get(ref) ?? null); }
  async find(planRef: string): Promise<Entry | null> { return this.#commit('find', () => [...this.entries.values()].find((e) => e.planRef === planRef) ?? null); }
  async unanswered(targetRef: string): Promise<Entry | null> {
    const all = [...this.entries.values()].filter((e) => e.targetRef === targetRef && e.startedAt !== null && ['APPLIED_WITHOUT_ACK', 'NOT_APPLIED'].includes(e.code));
    return all.sort((a, b) => ((a.startedAt ?? '') < (b.startedAt ?? '') ? 1 : -1))[0] ?? null;
  }
}

export class MemoryLocks implements Locks {
  readonly held = new Map<string, string>();
  async take(group: string, planRef: string, expected: string | null): Promise<string> {
    if ((this.held.get(group) ?? null) === expected) this.held.set(group, planRef);
    return this.held.get(group) ?? '';
  }
  async holder(group: string): Promise<string | null> { return this.held.get(group) ?? null; }
}

/** Everything around the planner, with working defaults. Tests change one thing at a time. */
export class World implements PlannerContext, EffectPorts {
  readonly clock = new ManualClock();
  readonly cloud = new SimulatedCloud(this.clock);
  readonly ledger = new MemoryLedger();
  readonly projectRef = PROJECT;
  readonly actorRef = ACTOR;
  policyNow: ChangePolicy = POLICY;
  priceBook: PriceBook = {
    revision: digestJson('synthetic prices 1'), committedMinor: () => 0,
    entries: KIND_NAMES.flatMap((kind) => (['create', 'configure', 'update', 'deploy', 'rollback', 'delete'] as const).map((action) => ({ kind, action, monthlyMinor: 0 }))),
  };
  readonly blocked = new Set<string>();
  readonly desiredDocs = new Map<string, unknown>();
  readonly grants = new Map<string, Grant>();
  readonly planDocs = new Map<string, ChangePlan>();
  readonly evidenceDocs = new Map<string, Evidence>();
  /** Extra projections, next to the one each resource's own manager gives. */
  readonly projections: ManagerProjection[] = [];
  unreadManager = false;
  #snapshots = new Map<string, Snapshot>();
  #n = 0;

  readonly observer = this.cloud;
  readonly provider: Provider = this.cloud;
  readonly policy = { current: async (): Promise<ChangePolicy> => this.policyNow };
  readonly prices = { current: async (): Promise<PriceBook> => this.priceBook };
  readonly desired = { get: async (ref: string): Promise<unknown> => this.desiredDocs.get(ref) ?? null };
  readonly approvals = { get: async (ref: string): Promise<Grant | null> => this.grants.get(ref) ?? null };
  readonly plans = {
    put: async (p: ChangePlan): Promise<void> => { this.planDocs.set(p.ref, structuredClone(p)); },
    get: async (ref: string): Promise<ChangePlan | null> => this.planDocs.get(ref) ?? null,
  };
  readonly evidence = { get: async (ref: string): Promise<Evidence | null> => this.evidenceDocs.get(ref) ?? null };
  readonly snapshots = {
    get: async (ref: string): Promise<Snapshot | null> => this.#snapshots.get(ref) ?? null,
    latest: async (ref: string): Promise<Snapshot | null> => (this.cloud.resources.has(ref) ? this.cloud.snapshot(ref) : null),
  };
  readonly catalogue = {
    operation: (id: string) => {
      const found = allOperations().find((o) => o.id === id);
      return found ? { active: !this.blocked.has(id), permission: found.permission, riskFloor: 'D' as const, digest: digestJson(found) } : null;
    },
  };
  readonly ownership = {
    claims: async (ref: string) => {
      const r = this.cloud.resources.get(ref);
      return collectClaims([...(r ? [this.projection(r)] : []), ...this.projections], ref, !this.unreadManager);
    },
  };

  projection(r: Pick<Stored, 'ref' | 'kind' | 'manager' | 'environment'>, change: Partial<ManagerProjection> = {}, fields: readonly string[] = ['']): ManagerProjection {
    return {
      schema: PROJECTION_SCHEMA_ID, manager: r.manager, stateRef: `ref_state-${r.manager}-000001`, stateDigest: digestJson(`${r.manager} state`), stateVersion: 7, verifiedAt: iso(this.clock.now()),
      environment: r.environment, resources: [{ ref: r.ref, kind: r.kind, fields, pending: 'none' }], ...change,
    };
  }

  /** Stores the resource as it is now and returns the handle of the snapshot. */
  observeNow(ref: string): string {
    const s = this.cloud.snapshot(ref);
    this.#snapshots.set(s.ref, s);
    return s.ref;
  }
  addSnapshot(s: Snapshot): void { this.#snapshots.set(s.ref, s); }

  want(kind: Kind, value: Value | null, extra: Partial<Desired> = {}): string {
    const ref = `ref_want-${String(++this.#n).padStart(12, '0')}`;
    this.desiredDocs.set(ref, { ref, kind, state: value === null ? 'absent' : 'present', value, removes: [], recoveryRef: null, ...extra });
    return ref;
  }

  /** A request on a stored resource, with a fresh snapshot and its true owner. */
  async ask(action: ChangeRequest['action'], targetRef: string, value: Value | null, extra: Partial<Desired> = {}): Promise<ChangeRequest> {
    const r = this.cloud.resources.get(targetRef);
    if (!r) throw new Error('put the resource first');
    const owner = (await this.ownership.claims(targetRef)).claims[0];
    return { action, kind: r.kind, targetRef, desiredRef: this.want(r.kind, value, extra), snapshotRef: this.observeNow(targetRef), ownerRef: owner?.ref ?? 'ref_owner-none010000' };
  }

  /** A grant that is valid for this plan. */
  approve(plan: ChangePlan, change: Partial<Grant> = {}): string {
    const ref = change.ref ?? `ref_grant-${String(++this.#n).padStart(12, '0')}`;
    this.grants.set(ref, {
      ref, planRef: plan.ref, planDigest: plan.digest, projectRef: PROJECT, environment: plan.target.environment, scopeRef: plan.scopeRef, risk: plan.risk, policyRevision: plan.policyRevision, actorRef: ACTOR,
      approvals: ['ref_person-reviewer01', 'ref_person-reviewer02'].slice(0, Math.max(1, plan.approval.humans)).map((principalRef) => ({ principalRef, principalKind: 'human' as const, at: iso(this.clock.now()) })),
      expiresAt: plan.expiry, ...change,
    });
    return ref;
  }

  addEvidence(kind: Evidence['kind'], subjectRef: string, change: Partial<Evidence> = {}): string {
    const ref = change.ref ?? `ref_proof-${String(++this.#n).padStart(12, '0')}`;
    this.evidenceDocs.set(ref, { ref, kind, subjectRef, environment: 'development', verified: true, expiresAt: iso(this.clock.now() + 86_400_000), ...change });
    return ref;
  }

  /** The same request in the form of the tools. */
  tool(r: ChangeRequest, change: Record<string, unknown> = {}): Record<string, unknown> {
    return { v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: r.targetRef, action: r.action, kind: r.kind, desiredRef: r.desiredRef, snapshotRef: r.snapshotRef, ownerRef: r.ownerRef, ...change };
  }

  request(plan: ChangePlan, grantRef: string, change: Partial<EffectRequest> = {}): EffectRequest {
    return { requestId: '00000000-0000-4000-8000-000000000001', projectRef: PROJECT, actorRef: ACTOR, plan, grantRef, ...change };
  }
}
