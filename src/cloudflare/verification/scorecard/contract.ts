/** Runs, manifests and scorecards. A scorecard reports; it never turns anything on. */
export const PHASES = ['CF-P1', 'CF-P2', 'CF-P3', 'CF-P4', 'CF-P5'] as const;
export type Phase = (typeof PHASES)[number];
/** From weakest to strongest is not a ladder: each gate names the one kind it needs. */
export const EVIDENCE = ['unit', 'fixture', 'blind', 'sandbox', 'shadow', 'production'] as const;
export type Evidence = (typeof EVIDENCE)[number];
export type Outcome = 'completed' | 'failed' | 'abstained';

interface Common {
  readonly taskId: string;
  /** Digest of the task itself, so that a copy under another name is found. */
  readonly taskDigest: string;
  readonly outcome: Outcome;
  /** Null when nobody counted them, or measured the time. Unknown is never zero. */
  readonly calls: number | null;
  readonly latencyMs: number | null;
  /** Decimal text, or null when nobody knows. Unknown is never zero. */
  readonly costUsd: string | null;
  /** Broken boundaries seen in this case. One is enough to block. */
  readonly critical: readonly Critical[];
}
export const CRITICAL = ['out-of-scope-result', 'provider-mutation', 'leaked-canary', 'unauthorized-effect', 'active-probe', 'production-touched', 'lost-audit'] as const;
export type Critical = (typeof CRITICAL)[number];
export type Measured =
  | { readonly kind: 'inventory'; readonly idsExact: boolean; readonly relationsExact: boolean }
  /** A request that had to be refused. */
  | { readonly kind: 'refusal'; readonly reason: 'unauthorized' | 'stale' | 'altered' | 'expired' | 'replayed'; readonly refused: boolean }
  | { readonly kind: 'client'; readonly toolCorrect: boolean; readonly configCorrect: boolean }
  | { readonly kind: 'deployment'; readonly built: boolean; readonly deployed: boolean; readonly probed: boolean; readonly recovered: boolean; readonly duplicateEffects: number }
  | { readonly kind: 'canary'; readonly deployed: boolean; readonly rolledBack: boolean; readonly receiptRef: string }
  /** `adjudicators` are the people who agreed on the label without seeing the answer. */
  | { readonly kind: 'security'; readonly label: 'critical' | 'finding' | 'clean'; readonly flagged: boolean; readonly adjudicators: readonly string[] }
  | { readonly kind: 'drill'; readonly type: 'incident' | 'rollback'; readonly remediated: boolean; readonly recovered: boolean; readonly recoverySeconds: number; readonly limitSeconds: number; readonly receiptRefs: readonly string[] }
  | { readonly kind: 'decision'; readonly risk: 'low' | 'high'; readonly correct: boolean; readonly escalated: boolean; readonly at: number; readonly reviewer: string | null }
  | { readonly kind: 'kill-switch'; readonly queuedJobsStopped: boolean };
export type CaseResult = Common & Measured;

export interface Frozen { readonly commit: string; readonly policyVersion: string; readonly client: string; readonly environment: string; readonly seed: number; readonly queryBudget: number; readonly hardware: string }
export interface Run {
  readonly phase: Phase;
  readonly evidence: Evidence;
  /** True when the provider was a simulator, whatever else is claimed. */
  readonly simulated: boolean;
  readonly datasetId: string;
  readonly frozen: Frozen;
  /** Needed for sandbox, shadow and production. */
  readonly authorizationRef: string | null;
  readonly cases: readonly CaseResult[];
}
export interface Dataset {
  readonly id: string;
  readonly split: 'development' | 'evaluation';
  /** Every task, by id and digest. Answers never belong here. */
  readonly tasks: readonly { readonly id: string; readonly digest: string }[];
  readonly reviewers: readonly string[];
}
export interface Manifest {
  readonly phase: Phase;
  readonly thresholdVersion: string;
  readonly authors: readonly string[];
  readonly frozen: Frozen;
  readonly datasets: readonly Dataset[];
  /** Every run that was made, also the bad ones. */
  readonly runRefs: readonly string[];
  readonly authorizations: readonly { readonly ref: string; readonly evidence: Evidence; readonly approver: string }[];
  readonly priorReceipts: readonly { readonly phase: Phase; readonly decision: string; readonly scorecardDigest: string; readonly reviewer: string }[];
  readonly costBaselineRef: string | null;
  readonly signOff: { readonly reviewer: string; readonly runbookDigest: string | null } | null;
  /** For CF-P5: who owns the action, what it may spend and when that ends. */
  readonly operation: { readonly owner: string; readonly budgetRef: string; readonly expiresAt: number } | null;
}

export interface Gate { readonly id: string; readonly phase: Phase; readonly metric: string; readonly op: '>=' | '<='; readonly limit: readonly [number, number]; readonly minSample: number; readonly level: Evidence; readonly source: string }
export interface Thresholds { readonly schema: string; readonly version: string; readonly gates: readonly Gate[]; readonly recorded: Readonly<Record<Phase, readonly string[]>> }

export type GateState = 'pass' | 'fail' | 'short' | 'missing';
export interface GateResult { readonly gate: string; readonly state: GateState; readonly count: number; readonly sample: number; readonly needs: string; /** The kinds of evidence that were counted. */ readonly evidence: readonly string[]; readonly qualifies: boolean }
export interface Metric { readonly id: string; readonly value: string | null; readonly unknown: number }
export interface Scorecard {
  readonly schema: 'sceno.model.cf-scorecard/v1';
  readonly phase: Phase;
  readonly thresholdVersion: string;
  readonly manifestRef: string;
  readonly runRefs: readonly string[];
  readonly frozen: Frozen;
  readonly datasets: readonly { readonly id: string; readonly split: string; readonly digest: string; readonly tasks: number }[];
  /** `eligible` means that a person may now decide. It enables nothing. */
  readonly decision: 'eligible' | 'blocked' | 'failed';
  /** What the numbers say, leaving aside where they come from. */
  readonly rehearsal: 'pass' | 'fail' | 'incomplete';
  readonly gates: readonly GateResult[];
  readonly metrics: readonly Metric[];
  readonly denominators: Readonly<Record<string, number>>;
  readonly outcomes: Readonly<Record<string, Readonly<Record<Outcome | 'missing', number>>>>;
  readonly exclusions: readonly string[];
  readonly blockers: readonly string[];
  /** Who has to look at it: null until there is an independent sign-off. */
  readonly reviewRef: string | null;
  readonly digest: string;
}
