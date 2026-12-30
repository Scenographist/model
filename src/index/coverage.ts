/**
 * How many declarations the index lists, measured against a reference set that
 * other tools enumerated. The index never contributes to the denominator.
 */
import { compare, digestOf, Refusal } from "../product/index.ts";
import type { SymbolIndex } from "./index.ts";

export const REFERENCE_CONTRACT = "scenographist-model.symbol-reference/v1";
export interface ReferenceSet {
  readonly contract: typeof REFERENCE_CONTRACT;
  readonly commit: string;
  /** Name and version of each enumerating tool. */
  readonly tools: readonly string[];
  /** Who confirmed the set. Null until somebody other than the index's author has. */
  readonly reviewedBy: string | null;
  readonly files: readonly { readonly path: string; readonly blob: string; readonly language: "ts" | "tsx" | "js" | "python" | "sql"; readonly symbols: readonly (readonly [name: string, line: number])[] }[];
  readonly excluded: readonly { readonly reason: string; readonly files: number }[];
}
interface Stratum { readonly reference: number; readonly found: number; readonly recall: number }
export interface CoverageReport {
  readonly commit: string;
  readonly referenceDigest: string;
  readonly tools: readonly string[];
  readonly reviewedBy: string | null;
  readonly overall: Stratum;
  readonly byLanguage: Readonly<Record<string, Stratum>>;
  readonly byPackage: Readonly<Record<string, Stratum>>;
  readonly missing: readonly { readonly path: string; readonly name: string; readonly line: number }[];
  /** Listed by the index and not by the reference: extra rows, or gaps in the reference. */
  readonly unmatched: number;
  readonly excluded: ReferenceSet["excluded"];
}

const LANGUAGE_SUFFIX: Readonly<Record<ReferenceSet["files"][number]["language"], RegExp>> = {
  ts: /\.[mc]?ts$/, tsx: /\.tsx$/, js: /\.(?:[mc]?js|jsx)$/, python: /\.py$/, sql: /\.sql$/,
};

export function measureCoverage(index: SymbolIndex, reference: ReferenceSet): CoverageReport {
  if (reference.contract !== REFERENCE_CONTRACT) throw new Refusal("invalid-reference", `expected ${REFERENCE_CONTRACT}`);
  if (reference.commit !== index.commit) throw new Refusal("stale-coverage", `the reference is for ${reference.commit}, the index is at ${index.commit}`);
  const files = new Map(index.inventory.files.map((f) => [f.path, f]));
  const seen = new Set<string>();
  const languages = new Map<string, [number, number]>(), packages = new Map<string, [number, number]>();
  const missing: { path: string; name: string; line: number }[] = [];
  let unmatched = 0;
  const count = (map: Map<string, [number, number]>, key: string, found: number, total: number) => { const [f, t] = map.get(key) ?? [0, 0]; map.set(key, [f + found, t + total]); };
  for (const f of reference.files) {
    if (seen.has(f.path)) throw new Refusal("duplicate-path", `${f.path} is in the reference twice`, { path: f.path });
    seen.add(f.path);
    const mine = files.get(f.path);
    if (mine?.blob !== f.blob) throw new Refusal("blob-mismatch", `the reference read another version of ${f.path}`, { path: f.path });
    if (!Object.hasOwn(LANGUAGE_SUFFIX, f.language) || !LANGUAGE_SUFFIX[f.language].test(f.path)) {
      throw new Refusal("invalid-reference", `the reference language does not match ${f.path}`, { path: f.path });
    }
    // Name and line together, each index row used once. Members of a class are not part of the denominator.
    const left = new Map<string, number>();
    for (const d of mine.interfaces) if (d.kind !== "method") left.set(`${d.name}\0${d.line}`, (left.get(`${d.name}\0${d.line}`) ?? 0) + 1);
    let found = 0;
    for (const [name, line] of f.symbols) {
      const key = `${name}\0${line}`, n = left.get(key) ?? 0;
      if (n) { left.set(key, n - 1); found++; } else missing.push({ path: f.path, name, line });
    }
    for (const n of left.values()) unmatched += n;
    count(languages, f.language, found, f.symbols.length);
    count(packages, mine.subsystem, found, f.symbols.length);
  }
  const stratum = ([found, reference]: [number, number]): Stratum => ({ reference, found, recall: reference ? found / reference : 0 });
  const table = (m: Map<string, [number, number]>) => Object.fromEntries([...m].filter(([, v]) => v[1]).sort(([a], [b]) => compare(a, b)).map(([k, v]) => [k, stratum(v)]));
  const sum = [...languages.values()].reduce<[number, number]>(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  return {
    commit: index.commit, referenceDigest: digestOf(reference), tools: reference.tools, reviewedBy: reference.reviewedBy, overall: stratum(sum),
    byLanguage: table(languages), byPackage: table(packages), missing, unmatched, excluded: reference.excluded,
  };
}

export interface CoverageGate { readonly level: "L1"; readonly open: boolean; readonly reasons: readonly string[] }
/** L1 opens at 90% in every language, for this commit, against a reference that somebody else reviewed. */
export function gateCoverage(index: SymbolIndex, report: CoverageReport, floor = 0.9): CoverageGate {
  if (!Number.isFinite(floor) || floor < 0.9 || floor > 1) throw new Refusal("invalid-limit", "the floor must be between 0.9 and 1");
  const reasons: string[] = [];
  if (report.commit !== index.commit) reasons.push(`the measurement is for ${report.commit}`);
  if (!report.reviewedBy) reasons.push("the reference set has no independent reviewer");
  if (!report.overall.reference) reasons.push("the reference set is empty");
  for (const [language, s] of Object.entries(report.byLanguage)) if (s.recall < floor) reasons.push(`${language} recall is ${(s.recall * 100).toFixed(1)}%`);
  return { level: "L1", open: !reasons.length, reasons };
}
