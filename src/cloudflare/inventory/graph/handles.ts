// Opaque names for resources, and opaque places in a list.
import { createHmac } from 'node:crypto';
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { AssignedScope } from './ports.ts';

/**
 * A resource keeps its ref for as long as the broker keeps its key. The ref
 * reveals nothing and grants nothing: every use looks it up in the caller's own
 * graph, where a ref from another project does not exist.
 */
export function refMaker(key: Uint8Array): (nodeKey: string) => string {
  if (key.length < 32) throw new Error('a ref key needs at least 32 bytes');
  return (nodeKey) => `ref_${createHmac('sha256', key).update(nodeKey).digest('hex').slice(0, 40)}`;
}

export interface CursorBinding { readonly subject: string; readonly scope: AssignedScope; readonly graph: string; readonly query: unknown; readonly limit: number }

const bind = ({ subject, scope, graph, query, limit }: CursorBinding): string =>
  digestJson([subject, scope.project, scope.environment, scope.policyRevision, scope.credentialGeneration, graph, query, limit]);

/**
 * Remembers places in lists. The handle is random, and the place stays here.
 * It works only for the same person, authority, data, query and page size.
 */
export class Cursors {
  readonly #records = new Map<string, { bound: string; after: string; expires: number }>();
  readonly #clock: Clock;
  readonly #random: () => string;
  readonly #ttlMs: number;
  readonly #max: number;

  /** `random` returns at least 128 random bits as 16 to 64 characters of A-Z, a-z, 0-9, _ or -. */
  constructor(clock: Clock, random: () => string, { ttlMs = 5 * 60_000, max = 1_000 } = {}) {
    this.#clock = clock;
    this.#random = random;
    this.#ttlMs = ttlMs;
    this.#max = max;
  }

  issue(binding: CursorBinding, after: string): string {
    const handle = `cur_${this.#random()}`;
    if (!/^cur_[A-Za-z0-9_-]{16,64}$/.test(handle) || this.#records.has(handle)) throw new Error('the cursor source did not give a new handle');
    // The oldest goes first. Its owner starts the list again.
    for (const old of this.#records.keys()) { if (this.#records.size < this.#max) break; this.#records.delete(old); }
    this.#records.set(handle, { bound: bind(binding), after, expires: this.#clock.now() + this.#ttlMs });
    return handle;
  }

  /** Where to continue. Unknown, expired and foreign handles all give the same refusal. */
  open(handle: string, binding: CursorBinding): string {
    const record = this.#records.get(handle);
    if (!record || record.bound !== bind(binding) || !(this.#clock.now() < record.expires)) throw new Refusal('STALE', 'the list cannot be continued; start again');
    return record.after;
  }
}
