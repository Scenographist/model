import { Refusal } from '../../../core/refusal.ts';

export interface Snapshot { readonly resourceRef: string; readonly takenAt: number; readonly revision: number }
export interface Read { readonly takenAt: number; readonly calls: number; readonly effects: readonly string[] }
/** What the next read does. `lost` is a read without an answer. */
export type Step = 'ok' | 'fail' | 'lost' | { readonly calls?: number; readonly effects?: readonly string[]; readonly before?: () => void };
const made = new WeakSet<object>();

/** The one thing that a governor may work on: snapshots in memory. Reading and storing are separate, so a stop between them keeps the old copy. */
export class SimulatedInventory {
  readonly simulated = true;
  readonly stored: string[] = [];
  #snapshots = new Map<string, Snapshot>(); #now: () => number; #script: Step[] = [];
  constructor(refs: readonly string[], now: () => number) { this.#now = now; for (const r of refs) this.#snapshots.set(r, { resourceRef: r, takenAt: now(), revision: 1 }); if (new.target === SimulatedInventory) made.add(this); }
  static is(x: unknown): x is SimulatedInventory { return typeof x === 'object' && x !== null && made.has(x); }
  script(...next: Step[]): void { this.#script.push(...next); }
  snapshot(ref: string): Snapshot { const s = this.#snapshots.get(ref); if (!s) throw new Refusal('NOT_FOUND', 'no such snapshot'); return s; }
  get refs(): readonly string[] { return [...this.#snapshots.keys()]; }
  async read(ref: string, calls: number, signal: AbortSignal): Promise<Read> {
    const step = this.#script.shift() ?? 'ok', takenAt = this.#now(); this.snapshot(ref);
    if (typeof step === 'object') step.before?.();
    await Promise.resolve();
    if (signal.aborted) throw new Error('stopped');
    if (step === 'fail') throw new Refusal('PROVIDER', 'the read failed'); if (step === 'lost') throw new Error('no answer');
    return { takenAt, calls: typeof step === 'object' ? step.calls ?? calls : calls, effects: typeof step === 'object' ? step.effects ?? [] : [] };
  }
  store(ref: string, read: Read, revision: number): void {
    const s = this.snapshot(ref); if (s.revision !== revision) throw new Refusal('STALE', 'the snapshot was changed by somebody else');
    this.#snapshots.set(ref, { resourceRef: ref, takenAt: read.takenAt, revision: s.revision + 1 }); this.stored.push(ref);
  }
}
