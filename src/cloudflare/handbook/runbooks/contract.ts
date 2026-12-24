/** Runbooks as data: they can be checked, walked through on a simulator, and printed. */
export const ENDS = {
  done: 'Finished and checked.',
  pending: 'Nobody knows yet, or it is still running. This is not a failure. Look again later, and send nothing again.',
  stopped: 'Ended on purpose before the change, or because a check failed. Nothing more is sent.',
  escalated: 'A named role has to decide.',
} as const;
export type End = keyof typeof ENDS;
export interface Step {
  readonly id: string;
  /** What to do, in one or two sentences. */
  readonly say: string;
  /** `person`: only an authorized operator can take it. `effect`: it changes something. */
  readonly kind: 'read' | 'local' | 'person' | 'effect';
  /** A probe, for every kind but `person`. */
  readonly run?: string;
  /** For `person`: the effect step that a yes allows. */
  readonly approves?: string;
  /** For `person`: what the operator does outside the connector. */
  readonly act?: string;
  /** Every possible outcome, to a step or `end:<name>`. */
  readonly next: Readonly<Record<string, string>>;
}
export interface Runbook {
  readonly id: string; readonly version: string; readonly title: string;
  readonly trigger: string; readonly actor: string; readonly owner: string;
  readonly impact: 'low' | 'high';
  /** Nothing here has been done on a real account. */
  readonly status: 'simulated';
  /** Parts that even the simulator had to guess. */
  readonly unverified: readonly string[];
  readonly waitsFor: readonly string[];
  readonly needs: readonly string[]; readonly evidence: readonly string[]; readonly expected: string;
  readonly stop: readonly string[]; readonly recovery: string;
  readonly escalation: { readonly to: string; readonly when: string };
  readonly steps: readonly Step[];
}
export interface Handbook { readonly schema: 'sceno.model.cf-runbooks/v1'; readonly reviewedAt: string; readonly expiresAt: string; readonly versions: Readonly<Record<string, { readonly value: string; readonly state: 'observed' | 'unverified'; readonly note: string }>>; readonly runbooks: readonly Runbook[] }
export interface Walk { readonly runbook: string; readonly name: 'happy' | 'failed recovery'; readonly set: Scenario; readonly trace: readonly string[]; readonly end: End; /** Changes at the simulated provider. */ readonly changes: number }
export interface Scenario {
  /** Answers of the operator. Everything else is a yes. */
  readonly no?: readonly string[];
  /** Scripted trouble, by probe. */
  readonly faults?: readonly { readonly probe: string; readonly fault: 'denied' | 'throttled' | 'unavailable' | 'lost-before' | 'lost-after' | 'slow-view'; readonly times?: number; readonly retryAfterSeconds?: number }[];
  /** Facts that the simulator does not hold. */
  readonly facts?: Readonly<Record<string, string | number>>;
}
