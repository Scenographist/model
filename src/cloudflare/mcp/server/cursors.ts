/** Opaque continuations. The real position stays here; the client holds a random handle. */
import type { Clock } from '../../../core/clock.ts';

export interface CursorScope { readonly subject: string; readonly epoch: string; readonly query: string }
const MAX = 256, TTL_MS = 5 * 60_000;

export class CursorStore {
  readonly #clock: Clock;
  readonly #id: (kind: string) => string;
  readonly #held = new Map<string, CursorScope & { value: string; expiresAt: number }>();
  constructor(clock: Clock, id: (kind: string) => string) { this.#clock = clock; this.#id = id; }

  issue(scope: CursorScope, value: string): string {
    const now = this.#clock.now();
    for (const [k, v] of this.#held) if (v.expiresAt <= now) this.#held.delete(k);
    if (this.#held.size >= MAX) this.#held.delete(this.#held.keys().next().value!);
    const handle = this.#id('cur');
    this.#held.set(handle, { ...scope, value, expiresAt: now + TTL_MS });
    return handle;
  }
  /** null for anything but a live cursor of the same subject, policy and query. The reason is not given. */
  redeem(scope: CursorScope, handle: string): string | null {
    const c = this.#held.get(handle);
    if (!c || c.expiresAt <= this.#clock.now() || c.subject !== scope.subject || c.epoch !== scope.epoch || c.query !== scope.query) return null;
    return c.value;
  }
  get size(): number { return this.#held.size; }
}
