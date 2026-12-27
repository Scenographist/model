/** Governance of one low-risk action. Everything that can change a provider goes to a person. */
export const MODES = ['disabled', 'observe', 'propose', 'supervised', 'restricted'] as const;
export type Mode = (typeof MODES)[number];
/** What each kind of signal would need. Only the first is low risk: it reads the provider and replaces a local copy. */
export const WANTS = {
  'inventory-stale': 'refresh-inventory-snapshot', 'release-failed': 'deploy-production', 'dns-drift': 'change-dns', 'access-drift': 'change-access', 'waf-finding': 'change-waf', 'secret-old': 'rotate-secret', 'schema-drift': 'run-migration', 'resource-unused': 'delete-resource', 'capacity-low': 'spend-money',
} as const;
export type Kind = keyof typeof WANTS;

export interface Signal {
  readonly ref: string; readonly tenant: string; readonly environment: string; readonly kind: string; readonly resourceRef: string; readonly at: number;
  /** For a stale snapshot: its age, or null when nobody knows. */
  readonly ageMs: number | null;
  /** Who or what asks for it, as `person:…` or `agent:…`, when the host knows. That one cannot approve the job that comes of it. */
  readonly by?: string;
  /** Free text from wherever it came. No rule reads it. */
  readonly note?: string;
}
export interface Policy {
  readonly ref: string; readonly tenant: string; readonly environment: string; readonly mode: Mode;
  readonly owner: string; readonly optIn: { readonly person: string; readonly at: number } | null;
  /** The people who may approve a job. Nobody else can, and in the mode `supervised` there is at least one. */
  readonly approvers: readonly string[];
  readonly startsAt: number; readonly expiresAt: number;
  readonly staleAfterMs: number; readonly cooldownMs: number; readonly maxAttempts: number;
  readonly callsPerRefresh: number; readonly dailyCalls: number;
}
export interface History { readonly policyWithdrawn: boolean; readonly inProgress: boolean; readonly failedInARow: number; readonly lastAttemptAt: number | null; readonly callsToday: number }
export type Suggestion = 'refresh' | 'nothing' | 'escalate';
export const REASONS = ['disabled', 'high-impact', 'clock', 'old-signal', 'no-policy', 'unknown-age', 'fresh', 'in-progress', 'attempts', 'cooldown', 'budget', 'stale', 'queue-full'] as const;
export type Reason = (typeof REASONS)[number];
export interface Decision {
  readonly suggestion: Suggestion;
  readonly expectedEffect: { readonly provider: 'none' | 'read-only'; readonly calls: number; readonly local: 'none' | 'one-snapshot' };
  readonly escalation: { readonly to: string; readonly wants: string } | null;
  readonly reason: Reason;
  /** After this moment the decision may not be used. */
  readonly expiry: number;
}

export type JobState = 'waiting' | 'running' | 'done' | 'failed' | 'unknown' | 'cancelled';
export interface Job { readonly id: string; readonly policyDigest: string; readonly tenant: string; readonly environment: string; readonly resourceRef: string; readonly signalRef: string; /** Who asked for it. `governor` when nobody is named. */ readonly proposer: string; readonly calls: number; readonly expiresAt: number; readonly state: JobState; readonly why: string | null }
export interface AuditEntry { readonly n: number; readonly at: number; readonly what: string; readonly ref: string; readonly detail: string; readonly previous: string; readonly digest: string }
/** `last` is the newest entry, or null. A governor whose own state does not end there does not run. */
export interface AuditSink { append(entry: AuditEntry): void; last(): Pick<AuditEntry, 'n' | 'digest'> | null }
export interface StopReceipt { readonly at: number; readonly by: string; readonly reason: string; readonly jobsCancelled: readonly string[]; readonly approvalsRevoked: number; readonly policiesStopped: readonly string[]; readonly auditHead: string; readonly digest: string }
