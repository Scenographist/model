/**
 * Read-only symbol index over one pinned product revision.
 *
 * It adapts the product's own `scenographist.repo-graph/v1` and
 * `scenographist.engineering-graph/v1`; it does not produce a graph. Every
 * record carries a commit, path, blob and line span that can be read back.
 * Static links are never reported as executed tests.
 */
import {
  canonical, compare, deepFreeze, EVIDENCE_PACKAGES, productGraph, productModules, Refusal, sha256,
  type Coverage, type Declaration, type FileRecord, type GitObjectReader, type Inventory, type Language, type RepoGraph,
} from "../product/index.ts";
import { ReferenceFinder, type RawUnresolved, type ReferenceKind } from "./references.ts";

export type { ReferenceKind } from "./references.ts";
export { MAX_RECORD_TEXT, retrievalSymbols, type RetrievalSymbol } from "./retrieval-records.ts";
export { missingReferences, type DocumentReference, type SectionFormat, sectionRecords, type SectionRecord, sectionsOf, formatOf } from "./documents.ts";
export { gateCoverage, measureCoverage, type CoverageGate, type CoverageReport, type ReferenceSet } from "./coverage.ts";

export const INDEX_CONTRACT = "scenographist-model.symbol-index/v1";
/** The locator every session shares. Lines are 1-based and inclusive. */
export interface SourceSpan { readonly commit: string; readonly path: string; readonly blob: string; readonly startLine: number; readonly endLine: number }
export interface SymbolDeclaration {
  /** The id engineering-graph/v1 gives this declaration, or null when the product graph does not list it. */
  readonly productId: string | null;
  readonly kind: string;
  readonly exported: boolean;
  readonly signature: string;
  readonly digest: string;
  readonly span: SourceSpan;
}
export interface SymbolRecord {
  /** `path#name`. One name in one file is one symbol, whatever it declares: overloads, or a schema and its type. */
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly language: Language;
  readonly root: string;
  readonly runtimeClass: string;
  readonly exported: boolean;
  /** Several function declarations of one name. */
  readonly overloads: number;
  readonly declarations: readonly SymbolDeclaration[];
  readonly coverage: Coverage;
}
export interface Query { readonly name: string; readonly path?: string; readonly kind?: string; readonly language?: Language; readonly root?: string }
export type Lookup =
  | { readonly status: "found"; readonly symbol: SymbolRecord }
  | { readonly status: "ambiguous"; readonly candidates: readonly SymbolRecord[]; readonly total: number }
  | { readonly status: "missing"; readonly reason: string };
export interface Unresolved { readonly reason: string; readonly detail: string; readonly span: SourceSpan | null }
export interface Reference { readonly span: SourceSpan; readonly kind: ReferenceKind; /** The declaration that holds it; null at module level. */ readonly within: string | null }
export interface References {
  readonly symbol: string;
  readonly references: readonly Reference[];
  readonly unresolved: readonly Unresolved[];
  /** False when an unresolved item or a limit could hide a reference. */
  readonly complete: boolean;
}
export interface Limits { readonly depth: number; readonly nodes: number }
export interface Traversal { readonly from: string; readonly nodes: readonly { readonly path: string; readonly depth: number }[]; readonly truncated: boolean; readonly unresolved: readonly Unresolved[] }
export interface TestLinks {
  readonly symbol: string;
  /** Reached through static imports of the file. No claim that the symbol ran. */
  readonly linked: readonly { readonly file: string; readonly command: string; readonly inCi: boolean; readonly namesSymbol: boolean }[];
  /** Lines executed in a verified engineering-graph report for this commit. */
  readonly observed: readonly { readonly testFile: string; readonly exitCode: number | null }[];
  readonly execution: "not-observed" | "observed";
  readonly coverage: Coverage;
}
export interface Impact {
  readonly symbol: string;
  readonly symbols: readonly { readonly key: string; readonly depth: number }[];
  readonly files: readonly string[];
  readonly components: readonly string[];
  readonly routes: readonly { readonly method: string; readonly path: string; readonly span: SourceSpan }[];
  readonly tests: readonly string[];
  readonly unresolved: readonly Unresolved[];
  readonly truncated: boolean;
  readonly complete: boolean;
}
interface EngineeringReport { readonly graph: { commit: string }; readonly digest: string; readonly execution: readonly { testFile: string; exitCode: number | null; file: string; symbolId: string | null }[] }

const DEFAULT: Limits = { depth: 3, nodes: 200 };
const MAX: Limits = { depth: 20, nodes: 5_000 };
function bounded(limits: Partial<Limits> | undefined): Limits {
  const l = { ...DEFAULT, ...limits };
  for (const k of ["depth", "nodes"] as const)
    if (!Number.isSafeInteger(l[k]) || l[k] < 1 || l[k] > MAX[k]) throw new Refusal("invalid-limit", `${k} must be 1–${MAX[k]}`);
  return l;
}

export class SymbolIndex {
  readonly commit: string;
  readonly inventory: Inventory;
  readonly #reader: GitObjectReader;
  readonly #files = new Map<string, FileRecord>();
  readonly #byKey = new Map<string, SymbolRecord>();
  readonly #byName = new Map<string, SymbolRecord[]>();
  readonly #importers = new Map<string, string[]>();
  #finder: ReferenceFinder | undefined;
  #observed: EngineeringReport | undefined;

  /** `inventory` and `graph` must both describe the reader's commit. Use `openIndex` to build them. */
  constructor(reader: GitObjectReader, inventory: Inventory, graph: RepoGraph) {
    for (const [what, commit, tree] of [["inventory", inventory.commit, inventory.tree], ["repo-graph", graph.commit, graph.tree]])
      if (commit !== reader.commit || tree !== reader.tree) throw new Refusal("revision-mismatch", `the ${what} describes ${commit}, the reader is at ${reader.commit}`);
    if (inventory.graphDigest !== graph.digest) throw new Refusal("revision-mismatch", "the inventory was built from another repo-graph");
    this.#reader = reader;
    this.commit = reader.commit;
    this.inventory = inventory;
    const blobs = new Map(graph.files.map((f) => [f.path, f.blob]));
    const productIds = new Map(graph.symbols.map(({ file, name, line, kind }) => [`${file}\0${name}\0${line}`, `sym_${sha256(canonical([blobs.get(file)!, file, name, line, kind]))}`]));
    for (const f of inventory.files) {
      if (this.#files.has(f.path)) throw new Refusal("duplicate-path", `${f.path} is listed twice`, { path: f.path });
      if (reader.entry(f.path)?.blob !== f.blob) throw new Refusal("blob-mismatch", `${f.path} has another blob at ${reader.commit}`, { path: f.path });
      this.#files.set(f.path, f);
      const names = new Map<string, Declaration[]>();
      for (const d of f.interfaces) names.set(d.name, [...(names.get(d.name) ?? []), d]);
      for (const [name, ds] of names) {
        const functions = ds.filter((d) => d.kind === "function").length;
        const record: SymbolRecord = deepFreeze({
          key: `${f.path}#${name}`, name, path: f.path, language: f.language, root: f.subsystem, runtimeClass: f.runtimeClass,
          exported: ds.some((d) => d.exported), overloads: functions > 1 ? functions : 0,
          declarations: ds.map((d) => ({
            productId: productIds.get(`${f.path}\0${name}\0${d.line}`) ?? null, kind: d.kind, exported: d.exported, signature: d.signature, digest: d.digest,
            span: { commit: this.commit, path: f.path, blob: f.blob, startLine: d.line, endLine: d.endLine },
          })),
          coverage: f.coverage,
        });
        this.#byKey.set(record.key, record);
        this.#byName.set(name, [...(this.#byName.get(name) ?? []), record]);
      }
    }
    for (const f of inventory.files) for (const to of f.dependencies) if (to !== f.path) this.#importers.set(to, [...(this.#importers.get(to) ?? []), f.path]);
  }

  symbols(): IterableIterator<SymbolRecord> { return this.#byKey.values(); }
  get(key: string): SymbolRecord {
    const symbol = this.#byKey.get(key);
    if (!symbol) throw new Refusal("missing-symbol", `${key} is not declared at ${this.commit}`, { key });
    return symbol;
  }

  /** An exact, case-sensitive name. Never picks one of several files. */
  lookup(query: Query): Lookup {
    const found = (this.#byName.get(query.name) ?? []).filter((s) =>
      (!query.path || s.path === query.path) && (!query.root || s.root === query.root) && (!query.language || s.language === query.language) && (!query.kind || s.declarations.some((d) => d.kind === query.kind)));
    if (found.length === 1) return { status: "found", symbol: found[0]! };
    if (found.length) return { status: "ambiguous", candidates: found.slice(0, 20), total: found.length };
    if (query.path && !this.#files.has(query.path)) return { status: "missing", reason: `${query.path} is not tracked at this commit` };
    const file = query.path ? this.#files.get(query.path)! : null;
    if (file && file.content !== "indexed") return { status: "missing", reason: `${file.path} is tracked, but its content is not indexed` };
    return { status: "missing", reason: "no indexed declaration has this name; nested and generated names are not indexed" };
  }

  #span(path: string, startLine: number, endLine = startLine): SourceSpan {
    return { commit: this.commit, path, blob: this.#files.get(path)!.blob, startLine, endLine };
  }
  #lift(items: readonly RawUnresolved[]): Unresolved[] {
    return items.map(({ path, line, reason, detail }) => ({ reason, detail, span: this.#span(path, line) }));
  }
  #within(path: string, line: number): string | null {
    const holders = this.#files.get(path)!.interfaces.filter((d) => d.line <= line && line <= d.endLine);
    const smallest = holders.sort((a, b) => (a.endLine - a.line) - (b.endLine - b.line) || b.name.length - a.name.length)[0];
    return smallest ? `${path}#${smallest.name}` : null;
  }
  #find(): ReferenceFinder {
    return (this.#finder ??= new ReferenceFinder(this.#reader, this.inventory.files.filter((f) => f.content === "indexed" && !f.unknowns.some((u) => u.reason === "not-utf8")).map((f) => f.path)));
  }
  /** Imports the product graph could not follow: any of them could reach any module. */
  #dynamic(): Unresolved[] {
    return this.inventory.unknowns.filter((u) => u.reason === "dynamic-import").map((u) => ({ reason: "computed-import", detail: u.detail, span: /line (\d+)/.test(u.detail) ? this.#span(u.path, Number(/line (\d+)/.exec(u.detail)![1])) : this.#span(u.path, 1) }));
  }

  /** Every bound reference, in any file. `calls` keeps invocations only. */
  references(key: string): References {
    const symbol = this.get(key);
    if (symbol.language !== "ts")
      return { symbol: key, references: [], unresolved: [{ reason: "unsupported-language", detail: `references are not resolved for ${symbol.language}`, span: symbol.declarations[0]!.span }], complete: false };
    const { references, unresolved } = this.#find().references({ path: symbol.path, name: symbol.name, lines: symbol.declarations.map((d) => d.span.startLine) });
    const all = [...this.#lift(unresolved), ...(symbol.exported ? this.#dynamic() : [])];
    return { symbol: key, references: references.map((r) => ({ span: this.#span(r.path, r.line), kind: r.kind, within: this.#within(r.path, r.line) })), unresolved: all, complete: !all.length };
  }
  callers(key: string): References {
    const all = this.references(key);
    return { ...all, references: all.references.filter((r) => r.kind === "call" || r.kind === "construct" || r.kind === "render") };
  }
  /** Product declarations that this one names. */
  uses(key: string): { readonly symbol: string; readonly uses: readonly SymbolRecord[]; readonly unresolved: readonly Unresolved[] } {
    const symbol = this.get(key);
    if (symbol.language !== "ts") return { symbol: key, uses: [], unresolved: [{ reason: "unsupported-language", detail: `uses are not resolved for ${symbol.language}`, span: symbol.declarations[0]!.span }] };
    const found = this.#find().uses({ path: symbol.path, name: symbol.name, lines: symbol.declarations.map((d) => d.span.startLine) });
    const uses = new Map<string, SymbolRecord>();
    const unresolved: Unresolved[] = [];
    for (const u of found) {
      const record = this.#byKey.get(`${u.path}#${u.name}`);
      if (record) uses.set(record.key, record);
      else unresolved.push({ reason: "declaration-not-indexed", detail: u.name.replace(/\s+/g, " ").slice(0, 120), span: this.#span(u.path, u.line) });
    }
    uses.delete(key);
    return { symbol: key, uses: [...uses.values()].sort((a, b) => compare(a.key, b.key)), unresolved };
  }

  /** Files reached through static imports, nearest first. A cycle is visited once. */
  traverse(path: string, direction: "dependencies" | "dependents", limits?: Partial<Limits>): Traversal {
    if (!this.#files.has(path)) throw new Refusal("missing-path", `${path} is not tracked at ${this.commit}`, { path });
    const { depth, nodes } = bounded(limits);
    const next = (p: string) => (direction === "dependencies" ? this.#files.get(p)?.dependencies ?? [] : this.#importers.get(p) ?? []);
    const seen = new Set([path]);
    const queue = [{ path, depth: 0 }];
    let truncated = false;
    for (const at of queue)
      for (const to of next(at.path)) {
        if (seen.has(to)) continue;
        if (at.depth === depth || queue.length > nodes) { truncated = true; continue; }
        seen.add(to);
        queue.push({ path: to, depth: at.depth + 1 });
      }
    const unresolved = direction === "dependents" ? this.#dynamic()
      : queue.flatMap(({ path: p }) => (this.#files.get(p)?.unknowns ?? []).filter((u) => !["coverage-unknown", "no-test-lane", "outside-graph-roots"].includes(u.reason)).map((u) => ({ reason: u.reason, detail: u.detail, span: this.#span(p, 1) })));
    return { from: path, nodes: queue.slice(1), truncated, unresolved };
  }

  tests(key: string): TestLinks {
    const symbol = this.get(key);
    const file = this.#files.get(symbol.path)!;
    const naming = new Set(symbol.language === "ts" ? this.references(key).references.map((r) => r.span.path) : []);
    const ids = new Set(symbol.declarations.map((d) => d.productId));
    const observed = (this.#observed?.execution ?? []).filter((e) => e.symbolId !== null && ids.has(e.symbolId)).map(({ testFile, exitCode }) => ({ testFile, exitCode }));
    const byFile = new Map(this.inventory.tests.map((t) => [t.file, t]));
    return {
      symbol: key, linked: file.tests.map((t) => { const { command, inCi } = byFile.get(t)!; return { file: t, command, inCi, namesSymbol: naming.has(t) }; }),
      observed, execution: observed.length ? "observed" : "not-observed", coverage: file.coverage,
    };
  }

  /** What a change to this declaration could reach: referring declarations, then theirs, within limits. */
  impact(key: string, limits?: Partial<Limits>): Impact {
    this.get(key);
    const { depth, nodes } = bounded(limits);
    const seen = new Map([[key, 0]]);
    const files = new Set([this.get(key).path]);
    const unresolved = new Map<string, Unresolved>();
    let truncated = false;
    for (const [at, level] of seen) {
      const found = this.references(at);
      for (const u of found.unresolved) unresolved.set(canonical(u), u);
      for (const r of found.references) {
        files.add(r.span.path);
        if (!r.within || seen.has(r.within)) continue;
        if (level === depth || seen.size > nodes) { truncated = true; continue; }
        seen.set(r.within, level + 1);
      }
    }
    seen.delete(key);
    const list = [...files].sort(compare);
    const records = list.map((p) => this.#files.get(p)!);
    return {
      symbol: key, symbols: [...seen].map(([k, d]) => ({ key: k, depth: d })), files: list,
      components: [...new Set(records.map((f) => f.subsystem))].sort(compare),
      routes: records.flatMap((f) => f.routes.map((r) => ({ method: r.method, path: r.path, span: this.#span(f.path, r.line) }))),
      tests: [...new Set(records.flatMap((f) => (f.role === "test" ? [f.path] : f.tests)))].sort(compare),
      unresolved: [...unresolved.values()], truncated, complete: !truncated && !unresolved.size,
    };
  }

  /** Read a span back from Git. Refuses another commit, a changed blob or lines that do not exist. */
  resolveSpan(span: SourceSpan): string {
    if (span.commit !== this.commit) throw new Refusal("stale-revision", `the span is for ${span.commit}, the index is at ${this.commit}`);
    const file = this.#files.get(span.path);
    if (!file) throw new Refusal("missing-path", `${span.path} is not tracked at ${this.commit}`, { path: span.path });
    if (file.blob !== span.blob) throw new Refusal("blob-mismatch", `${span.path} is ${file.blob}, the span names ${span.blob}`, { path: span.path });
    const lines = this.linesOf(span.path);
    if (!Number.isSafeInteger(span.startLine) || !Number.isSafeInteger(span.endLine) || span.startLine < 1 || span.endLine < span.startLine || span.endLine > lines.length)
      throw new Refusal("invalid-span", `lines ${span.startLine}–${span.endLine} do not exist in ${span.path} (${lines.length} lines)`, { path: span.path });
    return lines.slice(span.startLine - 1, span.endLine).join("\n");
  }
  linesOf(path: string): readonly string[] {
    const lines = this.#reader.text(path).split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return lines;
  }
  /** A citation holds only when the quoted text is on the cited lines. */
  verifyQuote(span: SourceSpan, quote: string): void {
    if (!quote.trim() || !this.resolveSpan(span).includes(quote)) throw new Refusal("quote-mismatch", `the quote is not on ${span.path}:${span.startLine}–${span.endLine}`, { path: span.path });
  }

  /**
   * Attach executed-test evidence. The product's own verifier rebuilds the
   * report from Git and must agree. It proves structure and revision, not who
   * ran the tests.
   */
  async attachExecution(report: unknown, toolchain: GitObjectReader = this.#reader): Promise<void> {
    const commit = (report as EngineeringReport | null)?.graph?.commit;
    if (commit !== this.commit) throw new Refusal("stale-coverage", `the report is for ${commit ?? "no commit"}, the index is at ${this.commit}`);
    const { verifyEngineeringGraph } = await productModules(toolchain, EVIDENCE_PACKAGES, "scripts/intelligence").load<{ verifyEngineeringGraph(repo: string, value: unknown): EngineeringReport }>("scripts/intelligence/engineering-graph.ts");
    try {
      this.#observed = verifyEngineeringGraph(this.#reader.repo, report);
    } catch (error) {
      throw new Refusal("invalid-coverage", error instanceof Error ? error.message : "the product verifier refused the report");
    }
  }
}

export async function openIndex(reader: GitObjectReader, inventory: Inventory, toolchain?: GitObjectReader): Promise<SymbolIndex> {
  if (inventory.commit !== reader.commit) throw new Refusal("revision-mismatch", `the inventory describes ${inventory.commit}, the reader is at ${reader.commit}`);
  return new SymbolIndex(reader, inventory, (await productGraph(reader, toolchain)).graph);
}

export type Recheck =
  | { readonly status: "current" | "moved" | "changed" | "renamed"; readonly symbol: SymbolRecord; readonly reason: string }
  | { readonly status: "ambiguous"; readonly candidates: readonly SymbolRecord[]; readonly reason: string }
  | { readonly status: "removed"; readonly reason: string };
/** Find a symbol of one revision in another. A move or rename is claimed only when exactly one declaration has the same text. */
export function recheck(before: SymbolIndex, after: SymbolIndex, key: string): Recheck {
  const old = before.get(key);
  const digests = (s: SymbolRecord) => canonical(s.declarations.map((d) => d.digest));
  const same = [...after.symbols()].find((s) => s.key === key);
  if (same) return digests(same) === digests(old) ? { status: "current", symbol: same, reason: "same path, name and text" } : { status: "changed", symbol: same, reason: "the declaration's text changed" };
  const settle = (status: "moved" | "renamed", found: SymbolRecord[], reason: string): Recheck | null =>
    found.length === 1 ? { status, symbol: found[0]!, reason } : found.length ? { status: "ambiguous", candidates: found, reason: "several declarations have the same text" } : null;
  const moved = settle("moved", [...after.symbols()].filter((s) => s.name === old.name && digests(s) === digests(old)), `same name and text, moved from ${old.path}`);
  if (moved) return moved;
  // Compare the text with the symbol's own name taken out, among declarations that did not exist before.
  const bare = (index: SymbolIndex, s: SymbolRecord) => { const own = s.name.split(".").at(-1)!; return s.declarations.map((d) => index.resolveSpan(d.span).split(/\b/).map((w) => (w === own ? "\0" : w)).join("")).join("\n"); };
  const wanted = bare(before, old);
  const known = new Set([...before.symbols()].map((s) => s.key));
  const renamed = settle("renamed", [...after.symbols()].filter((s) => !known.has(s.key) && s.language === old.language && s.declarations.length === old.declarations.length && bare(after, s) === wanted), `same text under another name, was ${old.name}`);
  return renamed ?? { status: "removed", reason: "no declaration has this name or text" };
}
