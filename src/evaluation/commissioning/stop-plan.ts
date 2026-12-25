// What to do when something is wrong. Every row ends disabled or on a generation
// that was allowed before, never on the candidate.
export const TRIGGERS = ['missing-approval', 'digest-mismatch', 'memory-pressure', 'unsafe-output', 'revoked-rights', 'degraded-accuracy', 'containment-failure', 'runtime-failure'] as const;
export type Trigger = (typeof TRIGGERS)[number];

export interface StopRule {
  readonly detectedBy: string;
  readonly stop: string;
  readonly rollback: string;
  readonly evidence: string;
  /** Who may allow another attempt. */
  readonly restartNeeds: string;
  /** Whether the candidate can never be tried again without new approvals. */
  readonly quarantine: boolean;
}

const rule = (detectedBy: string, stop: string, rollback: string, evidence: string, restartNeeds: string, quarantine: boolean): StopRule => Object.freeze({ detectedBy, stop, rollback, evidence, restartNeeds, quarantine });

export const STOP_PLAN: Readonly<Record<Trigger, StopRule>> = Object.freeze({
  'missing-approval': rule('Preflight, before anything loads', 'Do not load', 'Nothing to undo', 'The list of missing items', 'Each missing decision, with its verifier', false),
  'digest-mismatch': rule('Handshake, before any prompt', 'End the session', 'Previous allowed generation, or disabled', 'Expected digests and which one differed', 'New files, digests and installation approval', true),
  'memory-pressure': rule('Memory check before loading, or a failed request', 'Do not load, or end the session', 'Previous allowed generation, or disabled', 'The memory reading and the profile limit', 'A new measurement on that machine', false),
  'unsafe-output': rule('Independent output check', 'Drop the output and end the session', 'Previous allowed generation, or disabled', 'Digest of the output and the refusal code', 'Review of the case by someone other than the operator', true),
  'revoked-rights': rule('Epoch check before every request', 'End the session and send nothing more', 'Previous allowed generation, if its own rights still hold', 'The old and new epoch', 'New approvals under the new epoch', true),
  'degraded-accuracy': rule('Smoke answers compared with known ones', 'End the session', 'Previous allowed generation, or disabled', 'Which case failed, and the output digest', 'A new evaluation', true),
  'runtime-failure': rule('Handshake, or a timeout', 'End the session', 'Previous allowed generation, or disabled', 'The refusal code and the runtime log', 'The cause, found by the operator', false),
  'containment-failure': rule('Network guard', 'Kill the runtime and isolate the machine', 'Disabled. Do not fall back to another generation', 'The refused target count and the time', 'A security review of the machine', true),
});
