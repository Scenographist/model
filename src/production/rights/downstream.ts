// What was made with an asset and handed on: handoffs, reports, scene packages (#32, #33, #34).
// Each one names the assets it rests on, with their exact bytes and use. Nothing is ever marked
// valid: every read asks the rights graph again, for the person who reads.
import { canonicalJson } from '../../research/canonical.ts';
import { requireThat } from '../../research/ports.ts';
import type { Decision, Reason, RightsGraph } from './graph.ts';
import { closedShape } from './shape.ts';
import { validUse, type Use } from './types.ts';

export const PAPERS = ['handoff', 'scene-package', 'report'] as const;
export type PaperKind = (typeof PAPERS)[number];

export interface Rests { readonly asset: string; readonly digest: string; readonly use: Use; readonly take: string | null }
export interface Paper<T> {
  readonly id: string;
  readonly kind: PaperKind;
  readonly project: string;
  readonly rests: readonly Rests[];
  /** Papers of the same project that it was made from. It falls with any of them. */
  readonly from: readonly string[];
  readonly value: T;
}
export type Fallen = Reason | 'bytes-changed' | 'source-paper-fell' | 'unknown-paper';
export interface Standing { readonly stands: boolean; /** Codes only. They never name an asset or a paper. */ readonly reasons: readonly Fallen[] }

const text = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 200;
const listOf = (test: (v: unknown) => boolean) => (v: unknown): boolean => Array.isArray(v) && v.length <= 256 && v.every(test);
const isRests = closedShape({ asset: text, digest: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), use: validUse, take: (v) => v === null || text(v) });
const isPaper = closedShape({ id: text, kind: (v) => PAPERS.includes(v as PaperKind), project: text, rests: listOf(isRests), from: (v) => listOf(text)(v) && new Set(v as string[]).size === (v as string[]).length, value: () => true });
/** For whom and for what, whatever the action. */
const audience = ({ intendedUse, commercial, recipient, venue, territory }: Use): string => JSON.stringify([intendedUse, commercial, recipient, venue, territory]);
interface Held<T> { readonly paper: Paper<T>; readonly audience: string }

export class Downstream<T> {
  readonly #graph: RightsGraph;
  readonly #papers = new Map<string, Held<T>>();

  /** `saved` may be older than the last revocation. That makes no difference, because it holds no decision. A damaged list is refused as a whole. */
  constructor(graph: RightsGraph, saved: readonly Paper<T>[] = []) {
    this.#graph = graph;
    requireThat(Array.isArray(saved), 'paper-malformed');
    for (const p of saved) { const held = this.#check(p, null); this.#papers.set(this.#key(p.project, p.id), held); }
  }
  #key(project: string, id: string): string { return JSON.stringify([project, id]); }

  /** With a principal, anything that person may not see reads the same as something that is not there. */
  #check(p: Paper<T>, principal: string | null): Held<T> {
    requireThat(isPaper(p) && p.rests.length + p.from.length > 0, 'paper-malformed');
    let paper: Paper<T>;
    try { paper = JSON.parse(canonicalJson(p)) as Paper<T>; } catch { return requireThat(false, 'paper-malformed') as never; }
    const sources = p.from.map((id) => this.#papers.get(this.#key(p.project, id)));
    requireThat(sources.every((s) => s !== undefined && (principal === null || !this.#standing(s.paper, principal).reasons.includes('unknown-paper'))), 'source-paper-unknown');
    if (principal !== null) { const [reason] = this.#own(paper, principal); requireThat(reason !== 'not-visible', 'paper-not-visible'); }
    // Only an export asks for a package that a reviewer accepted. A right to look, or to pass a copy on, is not enough,
    // and what leaves the house may not be made from what only stayed in it.
    if (p.kind !== 'report') requireThat(p.rests.every((r) => r.use.action === 'export') && sources.every((s) => s!.paper.kind !== 'report'), 'use-too-weak');
    requireThat(p.rests.every((r) => r.use.action !== 'train'), 'use-too-weak');
    const audiences = new Set([...p.rests.map((r) => audience(r.use)), ...sources.map((s) => s!.audience)]);
    requireThat(audiences.size === 1, 'other-audience');
    requireThat(!this.#papers.has(this.#key(p.project, p.id)), 'paper-exists');
    return { paper, audience: [...audiences][0] as string };
  }

  add(paper: Paper<T>, principal: string): void {
    const held = this.#check(paper, principal), { reasons } = this.#standing(held.paper, principal);
    requireThat(!reasons.length, `paper-${reasons[0]}`);
    this.#papers.set(this.#key(paper.project, paper.id), held);
  }

  /** What this paper rests on directly. */
  #own(p: Paper<T>, principal: string): readonly Fallen[] {
    const found = new Set<Fallen>();
    for (const r of p.rests) {
      const d = this.#graph.decide({ principal, project: p.project, asset: r.asset, use: r.use, ...(r.take === null ? {} : { take: r.take }) });
      for (const f of d.findings) found.add(f.reason);
      if (d.allow && !this.#graph.isDigest(r.asset, r.digest)) found.add('bytes-changed');
    }
    return found.has('not-visible') ? ['not-visible'] : [...found].sort();
  }
  #standing(paper: Paper<T>, principal: string): Standing {
    const sources = new Map<string, Paper<T>>(), open = [...paper.from];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      if (sources.has(id)) continue;
      const source = this.#papers.get(this.#key(paper.project, id))!.paper;
      sources.set(id, source); open.push(...source.from);
    }
    const own = this.#own(paper, principal), theirs = [...sources.values()].map((s) => this.#own(s, principal));
    // Somebody who may not see one of its sources learns nothing about the others.
    if ([own, ...theirs].some((r) => r.includes('not-visible'))) return { stands: false, reasons: ['unknown-paper'] };
    const reasons: Fallen[] = [...own, ...(theirs.some((r) => r.length) ? ['source-paper-fell' as const] : [])];
    return { stands: reasons.length === 0, reasons };
  }

  standing(project: string, id: string, principal: string): Standing {
    const held = this.#papers.get(this.#key(project, id));
    return held ? this.#standing(held.paper, principal) : { stands: false, reasons: ['unknown-paper'] };
  }
  /** The paper itself, for as long as everything under it stands. */
  read(project: string, id: string, principal: string): T | null { return this.standing(project, id, principal).stands ? structuredClone(this.#papers.get(this.#key(project, id))!.paper.value) : null; }
  save(): readonly Paper<T>[] { return structuredClone([...this.#papers.values()].map((h) => h.paper)); }
}

/**
 * The answer that a handoff (`HandoffInput.assets`) records for a file. Ask about the export of
 * the package that holds the file: no other permission speaks for a handoff.
 */
export function ruling(use: Use, d: Decision): { readonly allowed: boolean; readonly reasons: readonly string[] } {
  if (!validUse(use) || use.action !== 'export') return { allowed: false, reasons: ['use-too-weak'] };
  return { allowed: d.allow && d.acceptance === 'accepted', reasons: [...new Set(d.findings.map((f) => f.reason))].sort() };
}
