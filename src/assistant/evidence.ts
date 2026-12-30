/** From a question to verified excerpts. Every excerpt comes through retrieval, so nothing unauthorised can enter the prompt. */
import { Refusal } from "../product/index.ts";
import type { SourceSpan, SymbolIndex, SymbolRecord } from "../index/index.ts";
import type { Hit, RetrievalPort } from "./ports.ts";

export interface Excerpt { readonly id: string; readonly span: SourceSpan; readonly text: string; /** Why it was read. */ readonly via: "named" | "search" | "neighbour"; readonly disputed: boolean }
export interface Scope { readonly principal: string; readonly project: string }
export interface EvidenceBudget { /** Retrieval queries. */ readonly steps: number; /** UTF-8 bytes of source. */ readonly excerptBytes: number }
export interface Gathered {
  readonly excerpts: readonly Excerpt[];
  readonly steps: number;
  /** Hits whose text is not what the pinned commit holds there. */
  readonly rejectedHits: number;
  /** True when a limit kept something out. */
  readonly truncated: boolean;
  /** Whether the question names a readable declaration, or a search found enough of what it asks. */
  readonly sufficient: boolean;
}

/** `path#name`, anything in backticks, and words with an inner capital or a dot between names. */
export function namesIn(question: string): { name: string; explicit: boolean }[] {
  const out = new Map<string, boolean>();
  for (const [, quoted] of question.matchAll(/`([^`\s]{1,200})`/g)) out.set(quoted!, true);
  for (const [word] of question.replace(/`[^`]*`/g, " ").matchAll(/[\w$./-]+#[\w$.]+|\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\b/g)) {
    if (word.includes("#")) out.set(word, true);
    else if (/[a-z][A-Z]|_|\.[A-Za-z]/.test(word) && !out.has(word)) out.set(word, false);
  }
  return [...out].map(([name, explicit]) => ({ name, explicit }));
}

/** Hits read for a question. An answer spread over several files is often behind the fifth; the byte budget still holds. */
const SEARCHED = 10;
/** Hits that the verdict of retrieval is about. */
const JUDGED = 5;
interface Found { readonly span: SourceSpan; readonly text: string; readonly disputed: boolean }
const spanOf = (commit: string, hit: Hit, at = hit.locator): SourceSpan => ({ commit, path: at.source, blob: at.revision, startLine: at.startLine ?? 0, endLine: at.endLine ?? 0 });
const spanKey = (s: SourceSpan) => `${s.path}:${s.startLine}-${s.endLine}`;

export class Gatherer {
  readonly #index: SymbolIndex; readonly #retrieval: RetrievalPort; readonly #scope: Scope; readonly #budget: EvidenceBudget;
  readonly #excerpts: Excerpt[] = [];
  readonly #seen = new Set<string>();
  #steps = 0; #bytes = 0; #rejected = 0; #truncated = false; #weak = false;
  constructor(index: SymbolIndex, retrieval: RetrievalPort, scope: Scope, budget: EvidenceBudget) { this.#index = index; this.#retrieval = retrieval; this.#scope = scope; this.#budget = budget; }

  /** Verified hits for one query. */
  #ask(text: string, limit: number): Found[] {
    const answer = this.#retrieval.query({ ...this.#scope, purpose: "retrieval", text: text.slice(0, 4_000), commit: this.#index.commit, filter: { kind: "symbol" }, limit });
    this.#weak = answer.status === "found" && answer.support !== "sufficient";
    return answer.hits.flatMap((hit) => {
      if (hit.kind !== "symbol") return [];
      // Equal text in several files is one hit; each place is a source of its own.
      return [hit.locator, ...hit.alsoAt].flatMap((at) => {
        const span = spanOf(this.#index.commit, hit, at);
        try {
          if (hit.version !== this.#index.commit || this.#index.resolveSpan(span) !== hit.text) throw new Refusal("quote-mismatch", "the hit is not the text at its place");
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          this.#rejected++;
          return [];
        }
        return [{ span, text: hit.text, disputed: hit.disputed }];
      });
    });
  }

  /**
   * The declarations of one symbol that this caller may read. One that they may not
   * read costs nothing and changes nothing: a step count would tell that it exists.
   */
  #visible(symbol: SymbolRecord): Found[] {
    const own = new Set(symbol.declarations.map((d) => spanKey(d.span))), rejected = this.#rejected;
    const found = this.#ask(symbol.key, 5).filter((h) => own.has(spanKey(h.span)));
    if (!found.length) { this.#rejected = rejected; return []; }
    return this.#step() ? found : [];
  }
  #step(): boolean {
    if (this.#steps >= this.#budget.steps) { this.#truncated = true; return false; }
    this.#steps++;
    return true;
  }

  #add(found: readonly Found[], via: Excerpt["via"]): void {
    for (const f of found) {
      const key = spanKey(f.span);
      if (this.#seen.has(key)) continue;
      // A method and its class hold the same lines: the first one in is enough.
      if (this.#excerpts.some((e) => e.span.path === f.span.path && e.span.startLine <= f.span.startLine && e.span.endLine >= f.span.endLine)) continue;
      const size = Buffer.byteLength(f.text);
      if (this.#bytes + size > this.#budget.excerptBytes) { this.#truncated = true; continue; }
      this.#seen.add(key);
      this.#bytes += size;
      this.#excerpts.push({ id: `E${this.#excerpts.length + 1}`, span: f.span, text: f.text, via, disputed: f.disputed });
    }
  }

  gather(question: string): Gathered {
    const named: SymbolRecord[] = [];
    for (const { name, explicit } of namesIn(question)) {
      const [path, own] = name.includes("#") ? name.split("#") as [string, string] : [undefined, name];
      const looked = this.#index.lookup({ name: own, ...(path === undefined ? {} : { path }) });
      const candidates = looked.status === "found" ? [looked.symbol] : looked.status === "ambiguous" ? looked.candidates : [];
      const readable = candidates.map((s) => ({ s, found: this.#visible(s) })).filter((c) => c.found.length > 0);
      // A name that does not exist and one this caller may not read get the same answer.
      if (!readable.length) { if (explicit) throw new Refusal("no-authorised-source", `nothing readable is called ${name}`); continue; }
      if (readable.length > 1) throw new Refusal("ambiguous-symbol", `${readable.length} readable files declare ${name}; name one`, { candidates: readable.map((c) => c.s.key) });
      const [only] = readable as [typeof readable[number]];
      this.#add(only.found, "named");
      named.push(only.s);
    }
    const found = this.#step() ? this.#ask(question, SEARCHED) : [], weak = this.#weak;
    this.#add(found, "search");
    // The verdict was about the first hits. If the budget kept one of those out, it no longer holds.
    const kept = found.slice(0, JUDGED).every((f) => this.#excerpts.some((e) => e.span.path === f.span.path && e.span.startLine <= f.span.startLine && e.span.endLine >= f.span.endLine));
    const sufficient = named.length > 0 || (!weak && kept);
    for (const symbol of named) {
      const near = new Set([...this.#index.callers(symbol.key).references.map((r) => r.within).filter((k) => k !== null), ...this.#index.uses(symbol.key).uses.map((u) => u.key)]);
      near.delete(symbol.key);
      for (const key of near) {
        if (this.#truncated && this.#steps >= this.#budget.steps) break;
        this.#add(this.#visible(this.#index.get(key)), "neighbour");
      }
    }
    return { excerpts: this.#excerpts, steps: this.#steps, rejectedHits: this.#rejected, truncated: this.#truncated, sufficient };
  }

  /** Reads cited excerpts once more, so a right withdrawn while the answer was written still counts. */
  stillReadable(excerpt: Excerpt): boolean {
    const symbol = [...this.#index.symbols()].find((s) => s.path === excerpt.span.path && s.declarations.some((d) => spanKey(d.span) === spanKey(excerpt.span)));
    if (!symbol) return false;
    const answer = this.#retrieval.query({ ...this.#scope, purpose: "retrieval", text: symbol.key, commit: this.#index.commit, filter: { kind: "symbol" }, limit: 5 });
    return answer.status === "found" && answer.hits.some((hit) => hit.kind === "symbol" && hit.version === excerpt.span.commit && hit.text === excerpt.text
      && [hit.locator, ...hit.alsoAt].some((at) => {
        const span = spanOf(excerpt.span.commit, hit, at);
        return span.blob === excerpt.span.blob && spanKey(span) === spanKey(excerpt.span);
      }));
  }
}
