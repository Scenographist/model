import type { Invalidation, PolicyDecision, PolicyEngine } from './engine.ts';
import { PolicyError } from './engine.ts';

interface Entry<T> {
  readonly project: string;
  readonly purpose: string;
  readonly sources: ReadonlySet<string>;
  readonly parents: ReadonlySet<string>;
  readonly value: T;
}

/**
 * Values derived from governed assets: embeddings, indexes, summaries. Every
 * read needs a live decision that covers every source, and an entry goes away
 * with its sources, its project or its parents. Holding a key is not a right.
 */
export class DerivedCache<T> {
  readonly #engine: PolicyEngine;
  readonly #entries = new Map<string, Entry<T>>();

  constructor(engine: PolicyEngine) {
    this.#engine = engine;
    engine.onInvalidate((event) => this.#purge(event));
  }

  /** `parents` are keys this value was computed from; it inherits their sources. */
  put(decision: PolicyDecision, key: string, value: T, parents: readonly string[] = []): void {
    const live = this.#engine.recheck(decision);
    if (!live.ok) throw new PolicyError(live.reason);
    const { project, purpose, assets } = live.decision;
    const sources = new Set(assets);
    const scoped = (k: string): string => JSON.stringify([project, purpose, k]);
    for (const p of parents) {
      const parent = this.#entries.get(scoped(p));
      if (!parent) throw new PolicyError('unknown-parent');
      for (const s of parent.sources) if (!assets.includes(s)) throw new PolicyError('parent-source-not-covered');
    }
    // Whatever was built on the previous value of this key is stale.
    this.#drop(new Set([scoped(key)]));
    this.#entries.set(scoped(key), { project, purpose, sources, parents: new Set(parents.map(scoped)), value });
  }

  get(decision: PolicyDecision, key: string): T | null {
    const live = this.#engine.recheck(decision);
    if (!live.ok) return null;
    const entry = this.#entries.get(JSON.stringify([live.decision.project, live.decision.purpose, key]));
    if (!entry) return null;
    for (const s of entry.sources) if (!live.decision.assets.includes(s)) return null;
    return entry.value;
  }

  get size(): number {
    return this.#entries.size;
  }

  #purge(event: Invalidation): void {
    const gone = new Set<string>();
    for (const [key, e] of this.#entries) {
      if (event.kind === 'all' || (e.project === event.project && (event.kind === 'project' || e.sources.has(event.digest)))) gone.add(key);
    }
    this.#drop(gone);
  }

  /** Removes these keys and everything computed from them. */
  #drop(gone: Set<string>): void {
    for (let grew = true; grew; ) {
      grew = false;
      for (const [key, e] of this.#entries) {
        if (!gone.has(key) && [...e.parents].some((p) => gone.has(p))) {
          gone.add(key);
          grew = true;
        }
      }
    }
    for (const key of gone) this.#entries.delete(key);
  }
}
