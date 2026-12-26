/**
 * What the ports deliver, and the check of every item. A port reads from a
 * provider, so an odd value is left out and named. It never stops the answer.
 */
import { isPlainObject } from '../../../core/json-schema.ts';
import type { EvidenceEvent } from './events.ts';

export interface Window { readonly from: number; readonly to: number }
export const COMPONENTS = ['frontend', 'worker', 'database', 'queue'] as const;
export type Component = (typeof COMPONENTS)[number];
/** `through`: everything before this time has arrived. Later data may still come. */
export type Read<T> = { readonly state: 'read'; readonly through: number; readonly more: boolean; readonly items: readonly T[] } | { readonly state: 'not-permitted' | 'unavailable' };

/** `uses`: databases of a Worker. Log rows name only the Worker, so this is how a database error finds its database. */
export interface Resource { readonly ref: string; readonly component: Component; readonly uses?: readonly string[] }
/**
 * Counts for one resource in one short period. null is "not measured", which is
 * not zero. `errors` are requests that the platform counts as failed: an
 * exception, a limit, an internal fault. A Worker that ends normally and answers
 * 500 is not among them, so few errors do not show that visitors saw none.
 */
export interface Bucket { readonly resourceRef: string; readonly from: number; readonly to: number; readonly requests: number | null; readonly errors: number | null; readonly backlog: number | null; /** Of a queue. Without it nobody can say whether a message is stuck. */ readonly oldestAgeSeconds?: number | null; /** Set when the counts are for one version only. */ readonly versionRef: string | null }
export interface Change {
  readonly ref: string; readonly kind: 'deployment' | 'configuration'; readonly resourceRef: string; readonly at: number;
  /** How far the clock of this source may be off, or null when nobody knows. */
  readonly offByMs: number | null;
  readonly versionRef: string | null; readonly buildRef: string | null;
}
/** Every reason that #86 can give (`inventory/worker-map/release.ts`), and `pair-not-observed` from here. Any other word becomes `other`. */
export const PAIR_REASONS = ['contracts-match', 'attribution-unknown', 'api-contract-mismatch', 'capability-contract-mismatch', 'revisions-differ', 'mixed-traffic', 'stale-frontend', 'frontend-not-observed', 'api-not-observed', 'service-binding-absent', 'service-binding-other-worker', 'service-binding-unknown', 'build-history-unknown', 'build-does-not-prove-deployment', 'frontend-evidence-contradicted', 'api-evidence-contradicted', 'pair-not-observed', 'other'] as const;
/** The answer of #86: whether the frontend and the API that are live belong together. */
export interface ReleasePair { readonly state: 'compatible' | 'incompatible' | 'unknown'; readonly reasons: readonly string[]; readonly frontendRef: string | null; readonly apiRef: string | null }
/** A person's conclusion about one cause of one effect. It is stored elsewhere and only repeated here. */
export interface Review { readonly causeRef: string; readonly reviewRef: string }
/** Every handle in here is made by the host, not by the provider. */
export interface Facts {
  readonly releaseRef: string;
  readonly resources: readonly Resource[];
  readonly pair: Read<ReleasePair>;
  readonly buckets: Read<Bucket>;
  readonly changes: Read<Change>;
  /** Typed events from `logs.query`, or why there are none. */
  readonly events: Read<EvidenceEvent>;
  readonly reviews: readonly Review[];
  /** What a reader must know about how the numbers came to be, for example that they are sampled. */
  readonly notes?: readonly string[];
}

const NOTE = /^[a-z][a-z0-9-]{0,62}$/;
export const isNote = (v: unknown): v is string => typeof v === 'string' && NOTE.test(v);
const REF = /^ref_[A-Za-z0-9_-]{16,64}$/, MOST = 100_000_000_000;
export const isRef = (v: unknown): v is string => typeof v === 'string' && REF.test(v);
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const refOrNull = (v: unknown): v is string | null => v === null || isRef(v);
/** Small enough that ten thousand of them still add up exactly. */
const count = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MOST);
type Parse<T> = (v: unknown) => T | null;

export const parseBucket: Parse<Bucket> = (v) => {
  if (!isPlainObject(v)) return null;
  const { resourceRef, from, to, requests, errors, backlog, versionRef, oldestAgeSeconds = null } = v;
  if (!isRef(resourceRef) || !time(from) || !time(to) || from >= to || !count(requests) || !count(errors) || !count(backlog) || !count(oldestAgeSeconds) || !refOrNull(versionRef)) return null;
  return requests !== null && errors !== null && errors > requests ? null : { resourceRef, from, to, requests, errors, backlog, oldestAgeSeconds, versionRef };
};
export const parseChange: Parse<Change> = (v) => {
  if (!isPlainObject(v)) return null;
  const { ref, kind, resourceRef, at, offByMs, versionRef, buildRef } = v;
  if (!isRef(ref) || (kind !== 'deployment' && kind !== 'configuration') || !isRef(resourceRef) || !time(at) || !(offByMs === null || (typeof offByMs === 'number' && Number.isSafeInteger(offByMs) && offByMs >= 0)) || !refOrNull(versionRef) || !refOrNull(buildRef)) return null;
  return { ref, kind, resourceRef, at, offByMs, versionRef, buildRef };
};
export const parsePair: Parse<ReleasePair> = (v) => {
  if (!isPlainObject(v) || !(v['state'] === 'compatible' || v['state'] === 'incompatible' || v['state'] === 'unknown') || !Array.isArray(v['reasons'])) return null;
  const reasons = [...new Set(v['reasons'].slice(0, 20).map((r) => ((PAIR_REASONS as readonly unknown[]).includes(r) ? (r as string) : 'other')))].sort();
  return { state: v['state'], reasons, frontendRef: isRef(v['frontendRef']) ? v['frontendRef'] : null, apiRef: isRef(v['apiRef']) ? v['apiRef'] : null };
};
export const parseReview: Parse<Review> = (v) => (isPlainObject(v) && isRef(v['causeRef']) && isRef(v['reviewRef']) ? { causeRef: v['causeRef'], reviewRef: v['reviewRef'] } : null);
export const parseResource: Parse<Resource> = (v) => (isPlainObject(v) && isRef(v['ref']) && (COMPONENTS as readonly unknown[]).includes(v['component']) ? { ref: v['ref'], component: v['component'] as Component, uses: Array.isArray(v['uses']) ? v['uses'].filter(isRef).slice(0, 50) : [] } : null);
export const parseEvent: Parse<EvidenceEvent> = (v) => (isPlainObject(v) && isRef(v['ref']) && isRef(v['resourceRef']) && time(v['at']) && refOrNull(v['versionRef']) && refOrNull(v['correlationRef']) ? (v as unknown as EvidenceEvent) : null);
