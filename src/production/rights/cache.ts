import type { Decision, RightsGraph } from './graph.ts';
import type { Use } from './types.ts';

export interface Request { readonly principal: string; readonly project: string; readonly asset: string; readonly use: Use; readonly take?: string }
interface Entry<T> { readonly project: string; readonly asset: string; readonly use: Use; readonly value: T }

/**
 * Previews, conversions and embeddings that were computed under some permission.
 * An entry is a saved result, never a saved decision: every read asks the graph
 * again, so a cache that is reloaded after a revocation returns nothing.
 */
export class RightsCache<T> {
  readonly #graph: RightsGraph;
  readonly #entries = new Map<string, Entry<T>>();

  constructor(graph: RightsGraph, saved: readonly (readonly [string, Entry<T>])[] = []) {
    this.#graph = graph;
    for (const [k, e] of saved) this.#entries.set(k, structuredClone(e));
  }
  /** Each kind of use has its own entry: what was stored for a preview is not found by an export. */
  static #key(r: Request): string { const u = r.use; return JSON.stringify([r.project, r.asset, u.action, u.intendedUse, u.commercial, u.recipient, u.venue, u.territory, r.take ?? null]); }

  put(r: Request, value: T): Decision {
    const decision = this.#graph.decide(r);
    if (decision.allow) this.#entries.set(RightsCache.#key(r), { project: r.project, asset: r.asset, use: structuredClone(r.use), value });
    return decision;
  }
  get(r: Request): T | null {
    const decision = this.#graph.decide(r), k = RightsCache.#key(r);
    if (decision.allow) return this.#entries.get(k)?.value ?? null;
    // A caller who may not look must not be able to clear the entry of someone who may.
    if (decision.permission === 'denied') this.#entries.delete(k);
    return null;
  }
  save(): readonly (readonly [string, Entry<T>])[] { return structuredClone([...this.#entries]); }
  get size(): number { return this.#entries.size; }
}
