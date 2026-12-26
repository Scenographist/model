// What was made with an asset and handed on: handoffs, reports, scene packages (#32, #33, #34).
// Each one names the assets it rests on, with their exact bytes and use. Nothing is ever marked
// valid: every read asks the rights graph again, for the person who reads.
import { requireThat } from '../../research/ports.ts';
import type { Decision, Reason, RightsGraph } from './graph.ts';
import { ACTIONS, type Action, type Use } from './types.ts';

export const PAPERS = ['handoff', 'scene-package', 'report'] as const;
export type PaperKind = (typeof PAPERS)[number];
/** Something that leaves the house needs the right to leave it. A right to look is not enough. */
const LEAVES: readonly Action[] = ['export', 'redistribute'];
const ENOUGH: Readonly<Record<PaperKind, readonly Action[]>> = { handoff: LEAVES, 'scene-package': LEAVES, report: ACTIONS.filter((a) => a !== 'train') };

export interface Rests { readonly asset: string; readonly digest: string; readonly use: Use; readonly take?: string }
export interface Paper<T> {
  readonly id: string;
  readonly kind: PaperKind;
  readonly project: string;
  readonly rests: readonly Rests[];
  /** Other papers it was made from. It falls with any of them. */
  readonly from: readonly string[];
  readonly value: T;
}
export type Fallen = Reason | 'bytes-changed' | 'source-paper-fell' | 'unknown-paper';
export interface Standing { readonly stands: boolean; /** Codes only: a reader may not be allowed to know which source it was. */ readonly reasons: readonly Fallen[] }

export class Downstream<T> {
  readonly #graph: RightsGraph;
  readonly #papers = new Map<string, Paper<T>>();

  /** `saved` may be older than the last revocation. That makes no difference, because it holds no decision. */
  constructor(graph: RightsGraph, saved: readonly Paper<T>[] = []) {
    this.#graph = graph;
    for (const p of saved) this.#record(p);
  }
  #record(p: Paper<T>): void {
    requireThat(PAPERS.includes(p.kind) && typeof p.id === 'string' && p.id !== '' && !this.#papers.has(p.id) && p.rests.length + p.from.length > 0, 'paper-malformed');
    requireThat(p.from.every((id) => this.#papers.get(id)?.project === p.project), 'source-paper-unknown');
    requireThat(p.rests.every((r) => ENOUGH[p.kind].includes(r.use.action)), 'use-too-weak');
    // What leaves the house may not be made from what only stayed in it.
    requireThat(p.kind === 'report' || p.from.every((id) => this.#papers.get(id)!.kind !== 'report'), 'use-too-weak');
    this.#papers.set(p.id, structuredClone(p));
  }

  add(paper: Paper<T>, principal: string): void {
    this.#record(paper);
    const { reasons } = this.standing(paper.id, principal);
    if (reasons.length) { this.#papers.delete(paper.id); requireThat(false, `paper-${reasons[0]}`); }
  }

  standing(id: string, principal: string): Standing {
    const p = this.#papers.get(id);
    if (!p) return { stands: false, reasons: ['unknown-paper'] };
    const found = new Set<Fallen>();
    for (const r of p.rests) {
      const d = this.#graph.decide({ principal, project: p.project, asset: r.asset, use: r.use, ...(r.take === undefined ? {} : { take: r.take }) });
      for (const f of d.findings) found.add(f.reason);
      if (d.allow && !this.#graph.isDigest(r.asset, r.digest)) found.add('bytes-changed');
    }
    for (const f of p.from) {
      const source = this.standing(f, principal);
      if (!source.stands) found.add(source.reasons.includes('unknown-paper') ? 'not-visible' : 'source-paper-fell');
    }
    // Somebody who may not see one of its sources learns nothing about the others.
    const reasons: Fallen[] = found.has('not-visible') ? ['unknown-paper'] : [...found].sort();
    return { stands: reasons.length === 0, reasons };
  }

  /** The paper itself, for as long as everything under it stands. */
  read(id: string, principal: string): T | null { return this.standing(id, principal).stands ? structuredClone(this.#papers.get(id)!.value) : null; }
  save(): readonly Paper<T>[] { return structuredClone([...this.#papers.values()]); }
}

/** The answer that a handoff (`HandoffInput.assets`) records for one file. */
export function ruling(d: Decision): { readonly allowed: boolean; readonly reasons: readonly string[] } {
  return { allowed: d.allow, reasons: [...new Set(d.findings.map((f) => f.reason))].sort() };
}
