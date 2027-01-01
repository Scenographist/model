// Chunks are one source symbol, one section of a document or settings file, or one
// research claim, never a window of text, so that a citation always points at
// something with a name and a revision.
import { byText, digestOf, sha256 } from "../research/canonical.ts";
import type { ColumnKey } from "../research/manifest.ts";
import { requireThat, type Classification } from "../research/ports.ts";
import type { Report, RowRecord } from "../research/reconcile.ts";

/** A `section` says something about the code and proves nothing about it, so a query gets one only by asking for that kind. */
export type ChunkKind = "symbol" | "claim" | "section";
export interface Locator {
  /** Path for code, catalogue and ID for research. */
  source: string;
  startLine: number | null;
  endLine: number | null;
  /** Git blob for code, row digest for research. */
  revision: string;
}
export interface Chunk {
  id: string;
  kind: ChunkKind;
  project: string;
  domain: string;
  /** Exact keys: symbol names, paths, catalogue IDs and their aliases. */
  keys: readonly string[];
  text: string;
  textDigest: string;
  locator: Locator;
  /** Product commit for code, source version for research. */
  version: string;
  commit: string | null;
  license: string | null;
  classification: readonly Classification[];
  /** Chunks that make opposing statements share a group. All of them are returned. */
  conflictGroup: string | null;
  /** Helps to find a declaration and is never returned: it is not on the cited lines. */
  context?: SymbolContext;
}
export interface SymbolContext { readonly kind: string; /** The comment above it. */ readonly note: string; /** The comment at the top of its file. */ readonly header: string }
/** What an admission decision is about: every field, so a change of text, place, license or version needs a new decision. */
export const subjectOf = (value: Chunk): string => digestOf(value);

export function chunk(fields: Omit<Chunk, "id" | "textDigest">): Chunk {
  requireThat(fields.text.trim() !== "" && fields.text.length <= 32 * 1024, "chunk-text");
  requireThat(fields.keys.length > 0 && fields.keys.every((key) => key.trim() !== ""), "chunk-keys");
  requireThat(fields.kind === "claim" || /^[0-9a-f]{40}$/.test(fields.commit ?? ""), "chunk-commit");
  const { startLine, endLine } = fields.locator;
  requireThat(startLine === null ? endLine === null : endLine !== null && startLine >= 1 && endLine >= startLine, "chunk-span");
  requireThat(!fields.context || fields.context.note.length + fields.context.header.length <= 32 * 1024, "chunk-context");
  const body = { ...fields, textDigest: sha256(fields.text) };
  return { ...body, id: `c_${digestOf(body).slice(0, 32)}` };
}
/** A chunk whose fields no longer give its ID has been altered. */
export const intact = (value: Chunk): boolean => {
  const { id, ...body } = value;
  return id === `c_${digestOf(body).slice(0, 32)}` && sha256(value.text) === value.textDigest;
};

/** What the index adapter (#9) supplies for one symbol. */
export interface SymbolRecord {
  symbol: string; kind: string; signature: string; path: string; startLine: number; endLine: number;
  blob: string; commit: string; text: string; stale: boolean; note?: string; header?: string;
}
/** The text is the source span itself, so a citation can be compared with the file. Stale symbols are left out: their lines no longer hold what the text says.
 * `context` adds what the `code` arm ranks by. It gives a chunk another ID, and so it needs an admission of its own. */
export function symbolChunks(records: readonly SymbolRecord[], { context = false, ...scope }: { project: string; license: string | null; classification: readonly Classification[]; context?: boolean }): Chunk[] {
  return records.filter((r) => !r.stale).map((r) => chunk({
    ...scope, kind: "symbol", domain: r.path.split("/")[0] as string, keys: [r.symbol, r.path, `${r.path}#${r.symbol}`], text: r.text,
    locator: { source: r.path, startLine: r.startLine, endLine: r.endLine, revision: r.blob }, version: r.commit, commit: r.commit, conflictGroup: null,
    ...(!context ? {} : { context: { kind: r.kind, note: r.note ?? "", header: r.header ?? "" } }),
  }));
}

/** What the index supplies for one section of a file that declares nothing (`sectionRecords`, #9). */
export interface SectionRecord { title: string; path: string; startLine: number; endLine: number; blob: string; commit: string; text: string }
export function sectionChunks(records: readonly SectionRecord[], scope: { project: string; license: string | null; classification: readonly Classification[] }): Chunk[] {
  return records.map((r) => chunk({
    ...scope, kind: "section", domain: r.path.includes("/") ? r.path.split("/")[0] as string : "root", keys: [...new Set([r.title || r.path, r.path, `${r.path}#${r.title}`])], text: r.text,
    locator: { source: r.path, startLine: r.startLine, endLine: r.endLine, revision: r.blob }, version: r.commit, commit: r.commit, conflictGroup: null,
  }));
}

/** One chunk per stated claim of a crosswalk. A disputed claim gives one chunk per version, in one conflict group. */
export function claimChunks(report: Report, scope: { domain: string; classification: readonly Classification[] }): Chunk[] {
  const rows = new Map(report.rows.map((row) => [row.locator, row])), sources = new Map(report.sources.map((s) => [s.id, s]));
  const cell = (row: RowRecord, field: ColumnKey): string | undefined => {
    const source = sources.get(row.source), column = source?.columns[field];
    return column === undefined ? undefined : row.cells[source!.header.indexOf(column)];
  };
  // Use only corrections the reconciler applied, in its original ordering.
  const applied = report.rows.filter((row) => row.disposition === "correction-applied" && cell(row, "field") === "claim")
    .sort((a, b) => sources.get(a.source)!.sequence - sources.get(b.source)!.sequence || byText(a.locator, b.locator));
  const corrections = new Map<string, { text: string; locator: string; superseded: Set<string> }>();
  for (const row of applied) {
    const key = `${sources.get(row.source)!.refersTo}:${row.resolvedId}`, from = cell(row, "from"), to = cell(row, "to");
    requireThat(row.resolvedId !== null && from !== undefined && to !== undefined && to !== "", "report-inconsistent");
    const superseded = corrections.get(key)?.superseded ?? new Set<string>();
    superseded.add(from);
    corrections.set(key, { text: to, locator: row.locator, superseded });
  }
  return report.catalogue.flatMap((entry) => {
    const key = `${entry.population}:${entry.id}`, dispute = entry.conflicts.find((c) => c.field === "claim"), fix = corrections.get(key);
    const stated: { text: string; locator: string }[] = [];
    if (fix) stated.push(fix);
    if (dispute) {
      for (const v of dispute.values) if (v.value.trim() !== "" && v.value !== fix?.text && !fix?.superseded.has(v.value))
        stated.push({ text: v.value, locator: v.locators[0] as string });
    } else if (entry.current.claim?.trim()) {
      if (fix) requireThat(fix.text === entry.current.claim, "report-inconsistent");
      else {
        const locator = entry.history.find((id) => { const row = rows.get(id); return row !== undefined && cell(row, "claim") === entry.current.claim; });
        requireThat(locator !== undefined, "report-inconsistent");
        stated.push({ text: entry.current.claim, locator });
      }
    }
    const licenseDisputed = entry.conflicts.some((c) => c.field === "license");
    return stated.map(({ text, locator }) => {
      const row = rows.get(locator);
      requireThat(row, "report-inconsistent");
      return chunk({
        kind: "claim", project: report.project, domain: scope.domain, keys: [entry.id, ...entry.aliases], text, classification: scope.classification,
        locator: { source: key, startLine: row.line, endLine: row.line, revision: row.rowDigest },
        version: entry.current.version ?? "unstated", commit: null, license: licenseDisputed ? null : entry.current.license ?? null,
        conflictGroup: dispute ? `${entry.population}:${entry.id}` : null,
      });
    });
  });
}
