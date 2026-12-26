// What was made with an asset and handed on: handoffs, reports, scene packages (#32, #33, #34).
// Each one names the assets it rests on, with their exact bytes and use. Nothing is ever marked
// valid: every read asks the rights graph again, for the person who reads.
import { canonicalJson, digestOf } from '../../research/canonical.ts';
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
export type Fallen = Reason | 'bytes-changed' | 'source-paper-fell' | 'file-not-listed' | 'unknown-paper';
export interface Standing { readonly stands: boolean; /** Codes only. They never name an asset or a paper. */ readonly reasons: readonly Fallen[] }

const text = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 200;
const listOf = (test: (v: unknown) => boolean) => (v: unknown): boolean => Array.isArray(v) && v.length <= 256 && v.every(test);
const isRests = closedShape({ asset: text, digest: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), use: validUse, take: (v) => v === null || text(v) });
const isPaper = closedShape({ id: text, kind: (v) => PAPERS.includes(v as PaperKind), project: text, rests: listOf(isRests), from: (v) => listOf(text)(v) && new Set(v as string[]).size === (v as string[]).length, value: () => true });
/** For whom and for what, whatever the action. */
const audience = ({ intendedUse, commercial, recipient, venue, territory }: Use): string => JSON.stringify([intendedUse, commercial, recipient, venue, territory]);
/** What was kept, with the seal it had. Keep the seal apart from the list, with the newest denials: whoever can write both can change both. */
export interface About<T> {
  /** The digest of every file that a value speaks of, so that no paper can carry one it does not rest on. */
  readonly files: (value: T) => readonly string[];
  /** Whether this person may still see all that the value shows. The rights graph knows about files, not about what else is in a value. */
  readonly visible: (value: T, principal: string) => boolean;
}
export interface Saved<T> { readonly papers: readonly Paper<T>[]; readonly seal: string }
interface Held<T> { readonly paper: Paper<T>; readonly audience: string }

const sealOf = (papers: readonly unknown[]): string | null => { try { return digestOf(papers); } catch { return null; } };

export class Downstream<T> {
  readonly #graph: RightsGraph;
  readonly #papers = new Map<string, Held<T>>();

  readonly #about: About<T>;

  /**
   * `saved` may be older than the last revocation. That makes no difference, because it holds no decision. A list that
   * is damaged, or that is not the one its seal was made for, is refused as a whole.
   */
  constructor(graph: RightsGraph, about: About<T>, saved: Saved<T> | null = null) {
    this.#graph = graph; this.#about = about;
    requireThat(saved === null || (typeof saved === 'object' && Array.isArray(saved.papers) && saved.papers.every(isPaper)), 'paper-malformed');
    requireThat(saved === null || sealOf(saved.papers) === saved.seal, 'seal-mismatch');
    for (const p of saved?.papers ?? []) { const held = this.#check(p, null); this.#papers.set(this.#key(p.project, p.id), held); }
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
    // Rights restored from an older backup may not know the files of a newer paper. Then that paper falls when it is read, and the list still loads.
    requireThat(principal === null || this.#listed(paper), 'file-not-listed');
    requireThat(!this.#papers.has(this.#key(p.project, p.id)), 'paper-exists');
    return { paper, audience: [...audiences][0] as string };
  }

  add(paper: Paper<T>, principal: string): void {
    const held = this.#check(paper, principal), { reasons } = this.#standing(held.paper, principal);
    requireThat(!reasons.length, `paper-${reasons[0]}`);
    this.#papers.set(this.#key(paper.project, paper.id), held);
  }

  #listed(paper: Paper<T>): boolean {
    const named = this.#about.files(paper.value);
    if (!named.length) return true;
    const rests = [paper, ...this.#under(paper)].flatMap((p) => p.rests);
    return named.every((digest) => rests.some((r) => this.#graph.holds(r.asset, digest)));
  }
  /** What this paper rests on directly. */
  #own(p: Paper<T>, principal: string): readonly Fallen[] {
    if (this.#about.visible(p.value, principal) !== true) return ['not-visible'];
    const found = new Set<Fallen>();
    for (const r of p.rests) {
      const d = this.#graph.decide({ principal, project: p.project, asset: r.asset, use: r.use, ...(r.take === null ? {} : { take: r.take }) });
      for (const f of d.findings) found.add(f.reason);
      if (d.allow && !this.#graph.isDigest(r.asset, r.digest)) found.add('bytes-changed');
    }
    if (!found.size && !this.#listed(p)) found.add('file-not-listed');
    return found.has('not-visible') ? ['not-visible'] : [...found].sort();
  }
  /** Every paper it was made from, however far back, once each. */
  #under(paper: Paper<T>): readonly Paper<T>[] {
    const sources = new Map<string, Paper<T>>(), open = [...paper.from];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      if (sources.has(id)) continue;
      const source = this.#papers.get(this.#key(paper.project, id))!.paper;
      sources.set(id, source); open.push(...source.from);
    }
    return [...sources.values()];
  }
  #standing(paper: Paper<T>, principal: string): Standing {
    const own = this.#own(paper, principal), theirs = this.#under(paper).map((s) => this.#own(s, principal));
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
  save(): Saved<T> { const papers = structuredClone([...this.#papers.values()].map((h) => h.paper)); return { papers, seal: digestOf(papers) }; }
}

/**
 * The answer that a handoff (`HandoffInput.assets`) records for a file. Ask about the export of
 * the package that holds the file: no other permission speaks for a handoff. It is true at the
 * `epoch` it was made in. Compare that with the graph, or ask `Downstream`, before relying on it later.
 */
export function ruling(use: Use, d: Decision): { readonly allowed: boolean; readonly reasons: readonly string[]; readonly epoch: number } {
  if (!validUse(use) || use.action !== 'export') return { allowed: false, reasons: ['use-too-weak'], epoch: d.epoch };
  return { allowed: d.allow && d.acceptance === 'accepted', reasons: [...new Set(d.findings.map((f) => f.reason))].sort(), epoch: d.epoch };
}
