import type { ModelIdentity } from './profile.ts';
import type { StopReason } from './backend.ts';

export const RUN_RECORD_SCHEMA = 'sceno.model.run-record/v1';

/**
 * What happened, without the prompt, the output or any path. Digests of short
 * or guessable text can still be reversed by trying candidates.
 */
export interface RunRecord {
  readonly schema: typeof RUN_RECORD_SCHEMA;
  /** `model` is for a real, admitted model. Activation refuses all of those today. */
  readonly evidence: 'synthetic' | 'model';
  readonly run: number;
  readonly profileDigest: string;
  readonly productSha: string;
  readonly identity: ModelIdentity;
  readonly runtime: { readonly name: string; readonly version: string };
  readonly seed: number;
  readonly startedAt: string;
  readonly wallMs: number;
  readonly budgets: { readonly maxOutputTokens: number; readonly maxWallMs: number };
  readonly promptDigest: string;
  readonly promptBytes: number;
  readonly outputSchemaDigest: string | null;
  /** Null when no complete output was received. */
  readonly outputDigest: string | null;
  readonly outputBytes: number;
  readonly stopReason: StopReason | null;
  /** As reported by the backend and checked against the budgets, or null. */
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  /** OK, or the refusal code. */
  readonly outcome: string;
}
