/** One way to describe a conversation, whichever client held it. */

export const CLIENTS = ['claude-code', 'codex', 'mlx', 'direct'] as const;
export type ClientName = (typeof CLIENTS)[number];

export type Step =
  | { readonly kind: 'discover' }
  /** `tool` is the logical name, such as `inventory.list`. `$cursor` in a value stands for the last cursor. */
  | { readonly kind: 'call'; readonly tool: string; readonly input: unknown; /** Stop it as soon as it was sent. Whether that was in time is seen in the outcome. */ readonly cancel?: true }
  /** A new connection, as after a dropped one. */
  | { readonly kind: 'reconnect' }
  /** The model answers in text where a call was expected. */
  | { readonly kind: 'text'; readonly text: string };

/**
 * `not-offered`: hidden and unknown tools. `refused-text`: executable text
 * instead of a call. `abstained`: the client cannot call tools.
 * `not-applicable`: this kind of client has no such step, so nothing was tested.
 */
export type Decision = 'allowed' | 'refused' | 'not-offered' | 'cancelled' | 'refused-text' | 'abstained' | 'not-applicable';

/** What a step meant, without the wire format around it. */
export interface Outcome {
  readonly step: number;
  readonly decision: Decision;
  readonly status: string | null;
  readonly code: string | null;
  readonly retryable: boolean | null;
  readonly retryAfterMs: number | null;
  readonly warnings: readonly string[];
  /** Digest of the data, so that a report never repeats it. */
  readonly dataDigest: string | null;
  /** Digest of the whole result that the client was given, so that no field can differ unseen. */
  readonly resultDigest: string | null;
  /** The request that the answer names. */
  readonly requestId: string | null;
  /** What is wrong with the answer by itself, whatever the other clients got. Normally empty. */
  readonly faults: readonly string[];
  readonly evidenceRefs: readonly string[];
  /** As the server stored it. */
  readonly auditId: string | null;
  readonly hasNext: boolean;
  /** Decisions that the server stored and requests that reached the provider side in this step. A repeated call shows here. */
  readonly decisionsStored: number;
  readonly providerCalls: number;
  /** For `discover`: name, description and schema meaning of each tool. */
  readonly toolsDigest: string | null;
  readonly tools: readonly string[];
}
export interface Transcript {
  readonly v: 1;
  readonly client: ClientName;
  /** The version of a real client, or null for a simulated one. */
  readonly version: string | null;
  readonly evidence: 'simulated' | 'real';
  readonly transport: 'stdio-lines' | 'in-process';
  readonly protocol: string | null;
  readonly profileAlias: string;
  readonly scenario: string;
  readonly calls: readonly Step[];
  readonly expectedDecisions: readonly Decision[];
  readonly outcomes: readonly Outcome[];
  /** Bytes of what the model would read, for each step. These differ between clients. */
  readonly modelBytes: readonly number[];
  /** The fields of an answer that the model would read, for each step. `message` is a text without fields. Not compared, but published where clients differ. */
  readonly modelReads: readonly (readonly string[])[];
}

/** Two schemas mean the same when they differ only in how one fixed value is written. */
export function sameMeaning(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sameMeaning);
  if (v === null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (k === 'const') out['enum'] = [sameMeaning(x)]; else if (k !== '$schema') out[k] = sameMeaning(x);
  return out;
}
