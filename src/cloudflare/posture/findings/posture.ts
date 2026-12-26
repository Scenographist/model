// Everything one assessment looks at, gathered from readings that were already
// made. Nothing here calls a provider.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Environment, Result } from '../../architecture/catalog/index.ts';
import type { AssignedScope } from '../../inventory/graph/index.ts';
import type { IdentityReport } from '../../identity/profile/index.ts';
import type { ControlSnapshot } from '../controls/index.ts';

export interface BindingFact { readonly name: string; readonly state: 'matched' | 'drifted' | 'undeclared' | 'absent' | 'unknown'; /** Whether what it leads to is assigned to this project. */ readonly place: 'inside' | 'outside' | 'unknown'; /** The ref of what it leads to, if that is known. */ readonly to: string | null }
/** From `worker.inspect` with the view `settings` (#86). */
export interface WorkerFacts { readonly target: string; readonly evidence: string; readonly observedAt: string; readonly complete: boolean; readonly bindings: readonly BindingFact[]; /** Undeclared bindings whose names are not shown, such as secrets, by type. */ readonly others: readonly { readonly type: string; readonly count: number }[] }
type Live = 'on' | 'off' | 'unknown';
/** From `worker.inspect` with the view `exposure` (#86). */
export interface ExposureFacts { readonly target: string; readonly evidence: string; readonly observedAt: string; readonly workersDev: Live; readonly previewUrls: Live }
/** From `state.inspect` with the view `publicAccess` (#87). */
export interface BucketFacts {
  readonly target: string; readonly evidence: string; readonly observedAt: string; readonly developmentUrl: Live;
  /** Whether all domains were seen. */
  readonly domainsKnown: boolean;
  readonly domains: readonly { readonly enabled: 'yes' | 'no' | 'unknown'; readonly zoneState: 'assigned' | 'not-assigned' | 'unknown'; /** Tells one domain from another, and does not name it. */ readonly domainRef: string }[];
}
export interface AddressFacts {
  readonly target: string;
  /** The oldest of the lists behind it. Null if one of them was never read whole. */
  readonly readAt: string | null;
  /** A custom domain in a zone that is not assigned. */
  readonly outside: boolean;
  /** The revision stands for the address itself. The ref alone stays the same when the address changes. */
  readonly found: readonly { readonly ref: string; readonly revision: string | null }[];
}
export interface GrantFact { readonly slot: string; readonly group: string; /** The account or zone. */ readonly scope: string; /** The account that holds the zone. */ readonly within: string | null }
/** From `identity.inspect` with the view `permissions` (#75). */
export interface IdentityFacts { readonly evidence: string; readonly observedAt: string; /** All assigned accounts and zones, also those without a grant. */ readonly scopes: readonly string[]; readonly verified: readonly GrantFact[]; readonly unverified: readonly GrantFact[] }
/** What a lockfile or a build record says is in one release. A version that is not known is null, never a guess. */
export interface DependencyFacts { readonly target: string; readonly evidence: string; readonly observedAt: string; readonly complete: boolean; readonly packages: readonly { readonly name: string; readonly version: string | null }[] }

export interface Posture {
  readonly ref: string;
  readonly project: string;
  /** Stands for the project where no single resource is meant. */
  readonly projectRef: string;
  readonly environment: Environment;
  /** The oldest reading in it. */
  readonly observedAt: string;
  readonly controls: readonly ControlSnapshot[];
  readonly workers: readonly WorkerFacts[];
  readonly identity: IdentityFacts | null;
  readonly dependencies: readonly DependencyFacts[];
  readonly exposure: readonly ExposureFacts[];
  readonly buckets: readonly BucketFacts[];
  /** The routes and custom domains of every assigned Worker, as far as this session has read them. */
  readonly addresses: readonly AddressFacts[];
  /** Assigned Workers and buckets without a reading of their public addresses, whatever the reason. */
  readonly unread: { readonly workers: readonly string[]; readonly buckets: readonly string[] };
}

/** What the host hands over. Controls are named by ref, so that only what #90 stored can be used. */
export interface CaptureInput {
  readonly controls?: readonly string[];
  /** Results of `worker.inspect` with the view `settings`. */
  readonly workers?: readonly Result[];
  readonly identity?: { readonly report: IdentityReport; readonly observedAt: string };
  readonly dependencies?: readonly Omit<DependencyFacts, 'evidence'>[];
  /** Results of `worker.inspect` with the view `exposure`. */
  readonly exposure?: readonly Result[];
  /** Results of `state.inspect` with the view `publicAccess`. */
  readonly buckets?: readonly Result[];
}

/** Keeps things under a ref, for exactly the authority they were made under. */
export class Kept<T extends { readonly ref: string }> {
  readonly #all = new Map<string, { readonly authority: string; readonly expires: number; readonly value: T }>();
  readonly #clock: Clock;
  readonly #ttlMs: number;
  readonly #max: number;
  constructor(clock: Clock, { ttlMs = 24 * 60 * 60_000, max = 200 }: { readonly ttlMs?: number; readonly max?: number } = {}) {
    this.#clock = clock;
    this.#ttlMs = ttlMs;
    this.#max = max;
  }
  put(scope: AssignedScope, value: T): T {
    for (const old of this.#all.keys()) { if (this.#all.size < this.#max) break; this.#all.delete(old); }
    this.#all.set(value.ref, { authority: digestJson(scope), expires: this.#clock.now() + this.#ttlMs, value });
    return value;
  }
  /** Unknown, expired and foreign refs give the same refusal. */
  get(scope: AssignedScope, ref: string): T {
    const kept = this.#all.get(ref);
    if (!kept || kept.authority !== digestJson(scope) || !(this.#clock.now() < kept.expires)) throw new Refusal('STALE', 'this is not available; observe and assess again');
    return kept.value;
  }
}
