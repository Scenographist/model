// Who holds how much memory of one machine: loaded models and running jobs in
// one account, so that together they never get more than there is. Devices that
// share memory, as on Apple silicon, name the same store.

export interface MemoryPlan {
  /** Bytes that may be used in each store. What the system needs is already taken off. */
  readonly stores: Readonly<Record<string, number>>;
  /** The store behind each device name. */
  readonly storeOf: Readonly<Record<string, string>>;
}
/** Free gives it back. Later calls do nothing. */
export interface MemoryHold { readonly bytes: number; readonly free: () => void }

const whole = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

export class MemoryLedger {
  readonly #plan: MemoryPlan;
  readonly #held = new Map<string, Map<string, number>>();
  readonly #peak = new Map<string, number>();
  readonly #listeners = new Set<() => void>();

  constructor(plan: MemoryPlan) {
    if (!Object.values(plan.stores).every(whole) || !Object.values(plan.storeOf).every((s) => Object.hasOwn(plan.stores, s))) throw new RangeError('a store needs whole bytes, and a device needs a store');
    this.#plan = structuredClone(plan);
  }

  /** Null for a device that nobody measured. */
  store(device: string): string | null { return Object.hasOwn(this.#plan.storeOf, device) ? this.#plan.storeOf[device]! : null; }
  total(store: string): number { return this.#plan.stores[store] ?? 0; }
  used(store: string): number { return [...(this.#held.get(store)?.values() ?? [])].reduce((a, b) => a + b, 0); }
  heldBy(store: string, owner: string): number { return this.#held.get(store)?.get(owner) ?? 0; }
  peak(store: string): number { return this.#peak.get(store) ?? 0; }

  /** Takes all of it or nothing. */
  take(owner: string, device: string, bytes: number): MemoryHold | null {
    if (!whole(bytes)) throw new RangeError('memory is counted in whole bytes');
    const store = this.store(device);
    if (store === null || this.used(store) + bytes > this.total(store)) return null;
    const of = this.#held.get(store) ?? new Map<string, number>();
    this.#held.set(store, of.set(owner, (of.get(owner) ?? 0) + bytes));
    this.#peak.set(store, Math.max(this.peak(store), this.used(store)));
    let open = true;
    return { bytes, free: () => {
      if (!open) return;
      open = false;
      const left = of.get(owner)! - bytes;
      if (left) of.set(owner, left); else of.delete(owner);
      for (const tell of this.#listeners) tell();
    } };
  }
  /** Tells when memory comes back. */
  onFree(tell: () => void): () => void { this.#listeners.add(tell); return () => { this.#listeners.delete(tell); }; }
}
