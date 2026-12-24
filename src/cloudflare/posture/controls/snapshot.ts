// What controls.inspect found, in the form that posture.assess (#95) reads.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { AssignedScope, CoverageReason, CoverageState } from '../../inventory/graph/index.ts';

export const VIEWS = ['dns', 'tls', 'waf', 'access', 'apiShield', 'gateway'] as const;
export type View = (typeof VIEWS)[number];
export const isView = (v: string): v is View => (VIEWS as readonly string[]).includes(v);

/** `unknown` is not a weaker `observed`: nothing may be concluded from it, in either direction. */
export const CONTROL_STATES = ['observed', 'absent', 'unknown'] as const;
export type ControlState = (typeof CONTROL_STATES)[number];

/** One control. Each type adds its own facts, listed in operations.ts. */
export interface Control extends JsonObject {
  readonly type: string;
  /** This control. */
  readonly ref: string;
  /** The assigned resource it belongs to. */
  readonly target: string;
  readonly state: ControlState;
  readonly reasons: readonly string[];
}

/** How much of one source was seen. */
export interface Part extends JsonObject { readonly source: string; readonly coverage: 'complete' | 'partial' | 'denied' | 'unavailable' | 'not-read'; readonly reasons: readonly string[]; readonly observedAt: string }

const PARTS: Readonly<Record<CoverageState, Part['coverage']>> = { complete: 'complete', partial: 'partial', inaccessible: 'denied', unavailable: 'unavailable', disabled: 'denied' };
export const coverageWord = (state: CoverageState, reasons: readonly CoverageReason[]): Part['coverage'] =>
  // The provider's own "no" is a missing answer, not a decision made here.
  (reasons.includes('PROVIDER_DENIED') || reasons.includes('NOT_FOUND') ? 'unavailable' : PARTS[state]);

export interface ControlSnapshot {
  readonly ref: string;
  readonly view: View;
  /** The zone or account that was looked at. */
  readonly target: string;
  readonly project: string;
  readonly environment: AssignedScope['environment'];
  readonly policyRevision: string;
  /** The oldest reading in it. */
  readonly observedAt: string;
  /** The same as long as nothing that is shown changed. Leaves the times out. */
  readonly contentDigest: string;
  readonly parts: readonly Part[];
  readonly controls: readonly Control[];
}

const boundTo = (scope: AssignedScope): string => digestJson(scope);

/** Remembers snapshots for one trusted session. A snapshot ends with the authority it was read under. */
export class Snapshots {
  readonly #kept = new Map<string, { readonly authority: string; readonly expires: number; readonly snapshot: ControlSnapshot }>();
  readonly #clock: Clock;
  readonly #ttlMs: number;
  readonly #max: number;
  constructor(clock: Clock, { ttlMs = 60 * 60_000, max = 200 }: { readonly ttlMs?: number; readonly max?: number } = {}) {
    this.#clock = clock;
    this.#ttlMs = ttlMs;
    this.#max = max;
  }

  put(scope: AssignedScope, snapshot: ControlSnapshot): void {
    this.#kept.delete(snapshot.ref);
    for (const old of this.#kept.keys()) { if (this.#kept.size < this.#max) break; this.#kept.delete(old); }
    this.#kept.set(snapshot.ref, { authority: boundTo(scope), expires: this.#clock.now() + this.#ttlMs, snapshot });
  }

  /** Unknown, expired and foreign refs give the same refusal. */
  get(scope: AssignedScope, ref: string): ControlSnapshot {
    const kept = this.#kept.get(ref);
    if (!kept || kept.authority !== boundTo(scope) || !(this.#clock.now() < kept.expires)) throw new Refusal('STALE', 'the snapshot is not available; inspect again');
    return kept.snapshot;
  }
}
