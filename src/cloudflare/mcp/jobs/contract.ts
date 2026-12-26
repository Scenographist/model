/** Jobs for operations that change something and may outlive a connection. */
import type { Action, Envelope, TrustedSession } from '../server/contract.ts';

/**
 * queued → reserved → sent → verifying → done | failed | unknown
 *    └────────┴→ cancelled-before-send
 * `sent` is the line: before it nothing has left, after it nothing is taken back.
 */
export const STATES = ['queued', 'reserved', 'sent', 'verifying', 'done', 'failed', 'unknown', 'cancelled-before-send'] as const;
export type State = (typeof STATES)[number];
const NEXT: Readonly<Record<State, readonly State[]>> = {
  queued: ['reserved', 'cancelled-before-send'],
  // Back to the queue only when a lease ends before anything was sent.
  reserved: ['queued', 'sent', 'cancelled-before-send'],
  sent: ['verifying', 'failed', 'unknown'],
  // Failed only on proof that it did not happen, never because it was not seen.
  verifying: ['done', 'failed', 'unknown'],
  // Only new evidence settles an unknown outcome. It is never sent again.
  unknown: ['verifying'],
  done: [], failed: [], 'cancelled-before-send': [],
};
export const canMove = (from: State, to: State): boolean => NEXT[from].includes(to);
export const isSettled = (s: State): boolean => s === 'done' || s === 'failed' || s === 'cancelled-before-send';

/** What is kept for recovery. Opaque handles and digests only, never the input. */
export interface JobRecord {
  readonly jobRef: string;
  /** Digest of project, environment and subject. A new credential of the same agent is the same owner. */
  readonly owner: string;
  readonly project: string;
  readonly environment: string;
  /** Digest of owner, operation and request id. Two equal keys are one job. */
  readonly key: string;
  /** Digest of the request id alone, by which the audit ledger finds an earlier write for the same request. */
  readonly requestDigest: string;
  readonly action: Action;
  /** What the target handle stands for. A handle can end with its session, this does not. */
  readonly resource: string;
  /** The plan that this job carries out, or null. */
  readonly planRef: string | null;
  readonly submitAuditId: string;
  readonly createdAt: number;
}
/** `dispatchAuditId` is the one given to `start`, or null. */
export interface OpenRecord extends JobRecord { readonly dispatchAuditId: string | null }
export type Reserved = { readonly isNew: true } | { readonly isNew: false; readonly key: string; readonly jobRef: string; readonly inputDigest: string };
/**
 * The part of the ledger of #84 that jobs need. Each call returns only after
 * its fact is durable, and throws when it is not.
 */
export interface LedgerPort {
  /**
   * Atomic. An equal key, or an equal plan in the same project and environment,
   * returns the job that holds it. Only a job that ended before sending frees its plan.
   */
  reserve(record: JobRecord): Reserved | Promise<Reserved>;
  /** The intent. Nothing is sent before this returns. A second start of one job throws. */
  start(jobRef: string, dispatchAuditId: string): void | Promise<void>;
  /** Returns the reference of the receipt. An unknown outcome can be settled again later. The same end twice gives the same receipt, because the first answer can get lost. `auditId` is the record in the audit ledger that the end rests on. */
  settle(jobRef: string, state: 'done' | 'failed' | 'unknown' | 'cancelled-before-send', reason: string, auditId: string): string | Promise<string>;
  /** Everything not settled, and everything settled as unknown. */
  open(): readonly OpenRecord[];
}

/** Handles of #75 belong to one session, so two sessions have different ones for the same resource. */
export interface TargetPort {
  /** The lasting name of what a handle stands for, or null if this session may not use the handle. */
  name(session: TrustedSession, handle: string): string | null;
  /** The handle of this session for that name, or null if it may not have one. */
  handle(session: TrustedSession, name: string): string | null;
}

export interface SendContext { readonly jobRef: string; /** What policy allowed. */ readonly action: Action; readonly session: TrustedSession; readonly signal: AbortSignal }
/** The provider side. #82, #96 and #97 supply it. */
export interface EffectAdapter {
  /** `rejected` only if the provider definitely did nothing, `not-sent` only if it was never asked. Anything unclear throws. */
  send(envelope: Envelope, context: SendContext): Promise<'accepted' | 'rejected' | 'not-sent'>;
  /** Reads the target. `absent` is not proof: a change can show up late. `never` is: the audit ledger says it did not and cannot happen. */
  readback(record: OpenRecord, signal: AbortSignal): Promise<'applied' | 'absent' | 'never' | 'unclear'>;
  /**
   * Asked after a restart about a job that the queue has as not started. Returns the record
   * of its change in the audit ledger, or null. The queue can be older than that ledger.
   */
  started?(record: JobRecord): string | null;
}

export interface JobLimits {
  readonly queued: number;
  readonly queuedPerOwner: number;
  /** Jobs of one agent that are not settled, unknown ones included. */
  readonly openPerOwner: number;
  /** Settled jobs of one agent that can still be read. The oldest is forgotten first. */
  readonly keptPerOwner: number;
  /** All jobs in memory. */
  readonly held: number;
  readonly attempts: number;
  readonly leaseMs: number;
  /** From submission to sending. */
  readonly queueMs: number;
  readonly sendMs: number;
  readonly readMs: number;
  /** For each call to policy, audit and ledger. */
  readonly portMs: number;
  /** How long an outcome is looked for before it is called unknown. */
  readonly verifyMs: number;
  readonly keepMs: number;
}
export const JOB_LIMITS: JobLimits = { queued: 32, queuedPerOwner: 8, openPerOwner: 32, keptPerOwner: 32, held: 1_024, attempts: 3, leaseMs: 90_000, queueMs: 600_000, sendMs: 30_000, readMs: 10_000, portMs: 5_000, verifyMs: 60_000, keepMs: 3_600_000 };

/** `reconcile` may only read. It is what a worker gets for a job that was already sent. */
export interface Lease { readonly jobRef: string; readonly fence: number; readonly mode: 'send' | 'reconcile'; readonly expiresAt: number }
