// What the planner and the executors need from other issues. `catalogue.ts` reads
// the published catalogue of #73. The rest is this queue's request: #83
// approvals, #84 ledger and #85 snapshots own the real contracts.
import type { ChangePlan } from './plan.ts';
import type { ClaimSet } from './ownership.ts';
import type { Action, Environment, Risk, Value } from './primitives.ts';
import type { Kind } from './kinds.ts';

/** From #73. Null means the catalogue does not know the operation, which blocks it. */
export interface Catalogue {
  operation(id: string, environment: Environment): { readonly active: boolean; readonly permission: string; readonly riskFloor: Risk; readonly digest: string } | null;
}

/** From #85. `isolated` is an attested fact about the resource, never a guess from its name. */
export interface Snapshot {
  readonly ref: string;
  readonly targetRef: string;
  readonly kind: Kind;
  readonly environment: Environment;
  readonly scopeRef: string;
  readonly alias: string;
  readonly state: 'present' | 'absent' | 'inaccessible';
  /** Another resource of this kind already has the alias. */
  readonly aliasTaken: boolean;
  readonly complete: boolean;
  readonly value: Value | null;
  readonly digest: string;
  readonly observedAt: string;
  readonly isolated: boolean;
  /** Fields the provider returned that the kind's schema does not know. */
  readonly unknownFields: readonly string[];
  readonly dependents: readonly string[];
}
/** Local, already collected observations. Reading them costs no provider call. */
export interface SnapshotStore {
  get(snapshotRef: string): Promise<Snapshot | null>;
  latest(resourceRef: string): Promise<Snapshot | null>;
}

export interface Desired {
  readonly ref: string;
  readonly kind: Kind;
  readonly state: 'present' | 'absent';
  readonly value: Value | null;
  /** Pointers whose removal is intended. Anything else that disappears is refused. */
  readonly removes: readonly string[];
  /** Backup, restore test or known-good release that recovery would use. */
  readonly recoveryRef: string | null;
}
export interface DesiredStore { get(desiredRef: string): Promise<unknown> }
export interface OwnershipSource { claims(resourceRef: string): Promise<ClaimSet> }

export interface ChangePolicy {
  readonly revision: string;
  readonly planTtlMs: number;
  readonly maxSnapshotAgeMs: number;
  readonly maxOwnerAgeMs: number;
  /** Kinds that need a budget decision, so an unknown cost stops them. */
  readonly budgeted: readonly Kind[];
  readonly currency: string;
  /** Monthly cost, in minor units, above which a person decides. */
  readonly approvalAboveMinor: number;
  readonly capMinor: number;
  /** The destructive identity is off unless a person turned it on. */
  readonly destructive: boolean;
}
export interface PolicySource { current(): Promise<ChangePolicy> }

export interface PriceBook {
  readonly revision: string;
  readonly entries: readonly { readonly kind: Kind; readonly action: Action; readonly monthlyMinor: number }[];
  /** Monthly cost of changes that were approved in this environment and still count, without the named plan itself. */
  committedMinor(environment: Environment, exceptPlanRef: string | null): number;
}
export interface PriceSource { current(): Promise<PriceBook> }

/** From #83: one human decision on one exact plan. */
export interface Grant {
  readonly ref: string;
  readonly planRef: string;
  readonly planDigest: string;
  readonly projectRef: string;
  readonly environment: Environment;
  readonly scopeRef: string;
  readonly risk: Risk;
  readonly policyRevision: string;
  readonly actorRef: string;
  readonly approvals: readonly { readonly principalRef: string; readonly principalKind: 'human' | 'service' | 'model'; readonly at: string }[];
  readonly expiresAt: string;
}
/** Answers only for grants the approval service issued and has not revoked. */
export interface ApprovalSource { get(grantRef: string): Promise<Grant | null> }

/** Keeps plans by handle. A plan is immutable: the handle comes from its digest. */
export interface PlanStore { put(plan: ChangePlan): Promise<void>; get(planRef: string): Promise<ChangePlan | null> }

export type EntryState = 'reserved' | 'pending' | 'succeeded' | 'failed' | 'unknown' | 'reconciled';
export const OPEN_STATES: readonly EntryState[] = ['reserved', 'pending', 'unknown'];

/** From #84. Allowlisted attributes only: never a payload. */
export interface Entry {
  readonly ref: string;
  readonly projectRef: string;
  readonly environment: Environment;
  readonly actorRef: string;
  readonly operation: string;
  readonly idempotencyDigest: string;
  readonly planRef: string;
  readonly planDigest: string;
  readonly targetRef: string;
  readonly grantRef: string;
  readonly state: EntryState;
  readonly code: string;
  readonly startedAt: string | null;
  readonly receiptDigest: string | null;
}
export interface Decision {
  readonly requestId: string; readonly projectRef: string; readonly actorRef: string; readonly operation: string; readonly environment: Environment | null;
  readonly targetRef: string | null; readonly planRef: string | null; readonly risk: Risk | null; readonly policyRevision: string | null;
  readonly outcome: 'allowed' | 'denied'; readonly code: string; readonly at: string;
}
export type Reservation =
  | { readonly status: 'reserved'; readonly entry: Entry }
  | { readonly status: 'duplicate'; readonly entry: Entry }
  /** Another entry on the same target is still open. */
  | { readonly status: 'busy'; readonly entry: Entry }
  | { readonly status: 'grant-used' }
  /** A rule of the ledger forbids it for now. Nothing was reserved or used up. `entry` is what stands in the way, if that is known. */
  | { readonly status: 'refused'; readonly code: string; readonly entry: Entry | null };
/** Every method either commits before it resolves or throws. A throw means "do not act". */
export interface Ledger {
  recordDecision(decision: Decision): Promise<string>;
  /**
   * Consumes the grant and reserves the target in one step, or does neither.
   * A plan is reserved once, ever: `planRef` alone decides what is a duplicate,
   * whoever asks and for whichever project.
   */
  reserve(entry: Omit<Entry, 'ref' | 'state' | 'code' | 'startedAt' | 'receiptDigest'>): Promise<Reservation>;
  start(entryRef: string, at: string): Promise<Entry>;
  /** Closes as failed an entry that was never started. Refuses, in the same step, one that was. */
  abandon(entryRef: string, code: string): Promise<Entry>;
  /** Only from `pending`. */
  finalize(entryRef: string, state: Exclude<EntryState, 'reserved' | 'reconciled'>, code: string, receiptDigest: string | null): Promise<Entry>;
  /** Closes an unknown or pending entry from a readback. */
  reconcile(entryRef: string, outcome: 'succeeded' | 'failed', code: string, receiptDigest: string | null): Promise<Entry>;
  get(entryRef: string): Promise<Entry | null>;
  /** The one entry of a plan, or null when the plan was never reserved. It tells a restarted process what happened. */
  find(planRef: string): Promise<Entry | null>;
  /**
   * The newest closed entry on this target that was started and closed as
   * `APPLIED_WITHOUT_ACK` or `NOT_APPLIED`: nobody knows whether its write is still on its way.
   */
  unanswered(targetRef: string): Promise<Entry | null>;
}

/** Reads one resource from the provider. This is the only read an executor makes. */
export interface Observer {
  read(targetRef: string, kind: Kind): Promise<Snapshot>;
  /**
   * Whether what is there now carries the mark of this very write. Only for kinds where the
   * provider keeps one. One request lands once, so such a write is no longer on its way.
   */
  landed?(targetRef: string, kind: Kind, idempotencyDigest: string): Promise<boolean>;
}

export interface DispatchRequest {
  readonly operationId: string;
  readonly targetRef: string;
  readonly environment: Environment;
  readonly value: Value | null;
  readonly afterDigest: string;
  readonly idempotencyDigest: string;
  readonly deadlineMs: number;
  /** The adapter sends nothing after this moment and answers `not-sent`. */
  readonly notAfter: string;
}
export type DispatchResult =
  | { readonly kind: 'accepted'; readonly receiptRef: string }
  /** The provider answered that it did nothing. */
  | { readonly kind: 'rejected'; readonly code: string }
  /** The adapter knows that no byte left. */
  | { readonly kind: 'not-sent'; readonly code: string };
/** The one write. It may throw or never answer; both mean the outcome is unknown. */
export interface Provider { dispatch(request: DispatchRequest): Promise<DispatchResult> }

/** A backup, a tested restore or an earlier release that recovery may rely on. */
export interface Evidence {
  readonly ref: string;
  readonly kind: 'backup' | 'restore-test' | 'release';
  readonly subjectRef: string;
  readonly environment: Environment;
  readonly verified: boolean;
  readonly expiresAt: string;
}
export interface EvidenceSource { get(evidenceRef: string): Promise<Evidence | null> }
