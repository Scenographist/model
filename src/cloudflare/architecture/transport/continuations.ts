// The broker's side of a cursor. The caller holds a random handle; the
// provider's cursor, what was already read and who may go on stay here.
import type { Clock } from '../../../core/clock.ts';

export interface Position {
  /** Provider page to read next, and its cursor. */
  readonly number: number;
  readonly cursor: string | null;
  /** Provider pages that this job has read. A continuation does not start again at zero. */
  readonly pagesRead: number;
  /** Digests of the ids that were given out, and of the cursors that were used. */
  readonly seen: ReadonlySet<string>;
  readonly cursors: ReadonlySet<string>;
}
interface Entry { readonly owner: string; readonly binding: string; readonly expires: number; readonly position: Position }

export class Continuations {
  readonly #entries = new Map<string, Entry>();
  readonly #clock: Clock;
  readonly #newId: () => string;
  readonly #ttl: number;
  readonly #most: number;
  constructor(clock: Clock, newId: () => string, { ttlMs = 600_000, most = 1000 }: { ttlMs?: number; most?: number } = {}) { this.#clock = clock; this.#newId = newId; this.#ttl = ttlMs; this.#most = most; }

  get size(): number { return this.#entries.size; }

  /** `binding` is a digest of who asked for what under which policy. Each owner has room of its own. */
  save(owner: string, binding: string, position: Position): string {
    const now = this.#clock.now();
    for (const [k, e] of this.#entries) if (e.expires <= now) this.#entries.delete(k);
    // The oldest gives way. Its holder has to start again, which is safe for a read.
    const own = [...this.#entries].filter(([, e]) => e.owner === owner);
    for (const [k] of own.slice(0, Math.max(0, own.length - this.#most + 1))) this.#entries.delete(k);
    const id = this.#newId();
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(id) || this.#entries.has(`cur_${id}`)) throw new Error('newId must give fresh random text');
    this.#entries.set(`cur_${id}`, { owner, binding, expires: now + this.#ttl, position });
    return `cur_${id}`;
  }

  /** Null for a handle that is unknown, expired or somebody else's. The caller cannot tell which. */
  open(handle: string, binding: string): Position | null {
    const e = this.#entries.get(handle);
    return e && e.binding === binding && e.expires > this.#clock.now() ? e.position : null;
  }
}
