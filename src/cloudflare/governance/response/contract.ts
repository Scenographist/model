/**
 * From an alert to a reviewed repair, with no authority of its own. The
 * pipeline reads evidence, writes packets and judges proof. It cannot publish,
 * approve, deploy or change anything. Those need a person and another port.
 */
export type Environment = 'development' | 'preview' | 'production';
export const SYMPTOMS = ['error-rate', 'latency', 'queue-backlog', 'stale-version', 'health-check'] as const;
export type Symptom = (typeof SYMPTOMS)[number];

export interface Alert { readonly ref: string; readonly environment: Environment; readonly symptom: Symptom; readonly resourceRef: string; readonly releaseRef: string | null; readonly at: number; readonly threshold: number }
/** One measured value. `baseline` is the usual value, or null when nobody knows. */
export const METRICS = [...SYMPTOMS, 'requests', 'cost', 'provider-status'] as const;
export const CHANGES = ['release', 'rollback', 'configuration', 'migration'] as const;
export interface Observation { readonly ref: string; readonly environment: Environment; readonly resourceRef: string; readonly metric: (typeof METRICS)[number]; readonly at: number; readonly value: number; readonly baseline: number | null }
/** `text` is whatever somebody could make a program log. It is classified and dropped. */
export interface LogLine { readonly ref: string; readonly environment: Environment; readonly resourceRef: string; readonly at: number; readonly text: string }
export interface Change {
  readonly ref: string; readonly environment: Environment; readonly resourceRef: string; readonly at: number;
  readonly kind: (typeof CHANGES)[number];
  readonly releaseRef: string | null;
  /** What to go back to, or null when there is nothing. */
  readonly previousRef: string | null;
  readonly beforeDigest: string; readonly afterDigest: string;
}
export interface Service { readonly ref: string; readonly environment: Environment; readonly kind: string; /** Resources it uses. */ readonly dependsOn: readonly string[]; /** Digest of the state right now. */ readonly stateDigest: string }

/** What #92, #93, #95 and #99 will deliver, already limited to one project. A source that cannot answer is named in `unavailable`. */
export interface EvidencePort {
  alert(ref: string): Alert | null;
  window(ref: string): { readonly from: number; readonly to: number } | null;
  services(environment: Environment): readonly Service[];
  evidence(environment: Environment, from: number, to: number): { readonly observations: readonly Observation[]; readonly logs: readonly LogLine[]; readonly changes: readonly Change[]; readonly unavailable: readonly ('metrics' | 'logs' | 'changes')[] };
}

export const CAUSES = ['bad-release', 'schema-mismatch', 'configuration-change', 'stale-publication', 'failed-rollback', 'provider-outage', 'traffic-surge', 'false-alarm', 'unknown-cause'] as const;
export type Cause = (typeof CAUSES)[number];
export interface Hypothesis { readonly cause: Cause; readonly confidence: 'high' | 'medium' | 'low'; readonly supporting: readonly string[]; readonly contrary: readonly string[]; readonly changeRef: string | null }

export const STATES = ['open', 'proposed', 'escalated', 'false-alarm', 'published', 'executed', 'unresolved', 'resolved'] as const;
export type State = (typeof STATES)[number];
export interface TimelineEntry { readonly at: number; readonly what: string; readonly ref: string }
export interface LeftOut { readonly observations: number; readonly logs: number; readonly changes: number }
export interface Incident {
  readonly id: string;
  readonly environment: Environment; readonly releaseRef: string | null; readonly symptom: Symptom; readonly resourceRef: string;
  readonly state: State;
  readonly startedAt: number;
  readonly alertRefs: readonly string[];
  readonly recurrences: number;
  readonly timeline: readonly TimelineEntry[];
  /** Codes read from logs, with how often. Never their text. */
  readonly logCodes: Readonly<Record<string, number>>;
  readonly impacted: readonly string[];
  /** At least three bad values. A single one can be noise. */
  readonly sustained: boolean;
  /** Largest change against the usual value, by metric. A source without a usual value is not here. */
  readonly deltas: Readonly<Record<string, { readonly value: number; readonly baseline: number; readonly ref: string }>>;
  readonly hypotheses: readonly Hypothesis[];
  readonly missing: readonly string[];
  readonly risk: 'low' | 'high';
  readonly owner: string | null;
  /** How many entries were about resources that are neither this one nor declared neighbours. They count for nothing. */
  readonly leftOut: LeftOut;
  readonly evidenceDigest: string;
}

export type Action = 'return-to-previous-release' | 'restore-configuration' | 'publish-current-version' | 'none';
export interface Plan {
  readonly ref: string; readonly incidentId: string;
  readonly action: Action;
  readonly targetRef: string | null;
  readonly toRef: string | null;
  readonly evidenceRefs: readonly string[];
  /** What must still be true when somebody carries this out. */
  readonly stateDigest: string | null;
  /** The state that the step has to leave behind. */
  readonly toDigest: string | null;
  /** The change that the step answers. Nothing may have changed the resource after it. */
  readonly changeRef: string | null;
  readonly reversible: boolean;
  readonly escalation: { readonly to: 'service-owner' | 'database-owner' | 'provider-support' | 'budget-owner'; readonly reason: string } | null;
  readonly risk: 'low' | 'high';
  readonly needs: 'person';
  readonly verification: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number;
}
export interface Reproduction { readonly schema: 'sceno.model.cf-reproduction/v1'; readonly alert: Alert; readonly from: number; readonly to: number; readonly observations: readonly Observation[]; readonly logCodes: readonly { readonly ref: string; readonly resourceRef: string; readonly at: number; readonly code: string }[]; readonly changes: readonly Change[]; readonly services: readonly Service[]; readonly expectedCause: Cause }
export interface Packet {
  readonly incidentId: string; readonly planRef: string;
  /** Found in every issue and pull request made from this incident. An incident that comes back gets another one. */
  readonly marker: string;
  readonly search: { readonly query: string };
  readonly issue: { readonly title: string; readonly body: string; readonly labels: readonly string[] };
  readonly draftPr: { readonly title: string; readonly body: string; readonly branch: string; readonly draft: true } | null;
  readonly reproduction: Reproduction;
  readonly regressionTest: { readonly name: string; readonly given: string; readonly then: string };
  readonly digest: string;
}
/** What somebody says was done. It counts only when the state that is read back agrees. `targetRef` is for a decision after an escalation, when it was not the resource of the alert. */
export interface Receipt { readonly planRef: string; readonly by: string; readonly at: number; readonly outcome: 'done' | 'failed'; readonly beforeDigest: string; readonly afterDigest: string; readonly targetRef?: string }
