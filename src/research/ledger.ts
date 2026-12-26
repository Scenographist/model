// One private line for every row that was read, and a second count of the raw
// files by another route (#4). The ledger holds locators and digests, no cells.
import { Refusal } from "../core/refusal.ts";
import { readArchive } from "./archive.ts";
import { byText, canonicalJson, digestOf, sha256 } from "./canonical.ts";
import type { Manifest, SourceEntry } from "./manifest.ts";
import { requireThat } from "./ports.ts";
import type { Disposition, Report } from "./reconcile.ts";

export const LEDGER_SCHEMA = "sceno.model.research-ledger/v1";
export interface LedgerRow {
  /** Where it came from: file, revision, tab, archive member and line. */
  readonly locator: { readonly row: string; readonly fileId: string; readonly revision: string; readonly tab: string | null; readonly member: string | null; readonly line: number; readonly retrievedAt: string };
  /** Of the file as exported, of the table inside it, and of the cells of this row. */
  readonly digests: { readonly file: string; readonly content: string; readonly row: string };
  /** What the catalogue says about the entry now, corrections included. Null when it is no entry, or its versions disagree. */
  readonly version: string | null;
  readonly canonicalId: string | null;
  readonly disposition: Disposition;
  readonly reason: string | null;
  readonly rights: { readonly claimed: SourceEntry["rightsClaims"]; readonly license: "claimed" | "disputed" | "unstated"; /** No purpose, until somebody admits it. */ readonly granted: readonly [] };
  readonly evidence: { readonly stated: string | null; readonly rows: number };
  readonly verification: "unverified";
  readonly access: { readonly owner: string; readonly classification: SourceEntry["classification"] };
}

export function ledger(report: Report): LedgerRow[] {
  const sources = new Map(report.sources.map((s) => [s.id, s])), entries = new Map(report.catalogue.map((e) => [`${e.population}:${e.id}`, e]));
  return report.rows.map((r) => {
    const s = sources.get(r.source) as Report["sources"][number];
    // Rows that speak about an entry belong to the catalogue they point at, the others to their own.
    const about = s.role === "evidence" || s.role === "correction" || s.role === "alias" ? s.refersTo : s.population;
    const canonicalId = r.resolvedId === null ? null : `${about}:${r.resolvedId}`, entry = canonicalId === null ? undefined : entries.get(canonicalId);
    return {
      locator: { row: r.locator, fileId: s.fileId, revision: s.nativeRevision, tab: s.tab, member: s.member, line: r.line, retrievedAt: s.retrievedAt },
      digests: { file: s.sha256, content: s.contentSha256 as string, row: r.rowDigest }, version: label(entry?.current.version), canonicalId, disposition: r.disposition, reason: r.reason,
      rights: { claimed: s.rightsClaims, license: entry?.conflicts.some((c) => c.field === "license") ? "disputed" : entry?.current.license ? "claimed" : "unstated", granted: [] },
      evidence: { stated: label(entry?.current.evidenceStatus), rows: entry?.evidence.length ?? 0 }, verification: "unverified", access: { owner: s.ownerClass, classification: s.classification },
    };
  });
}

/** A version or status is a short word. Anything longer is somebody's sentence, and stays in the report. */
const label = (cell: string | undefined): string | null => (cell === undefined ? null : /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(cell) ? cell : "withheld");

/** One JSON object per line. The first line says which report it belongs to and what the rest must hash to. */
export function encodeLedger(report: Report): Buffer {
  const rows = ledger(report);
  return Buffer.from([{ schema: LEDGER_SCHEMA, fixture: report.fixture, report: report.digest, rows: rows.length, rowsDigest: digestOf(rows) }, ...rows].map((r) => `${canonicalJson(r)}\n`).join(""));
}

export interface SecondCount {
  readonly source: string;
  /** `null` for prose and Markdown, which this route does not read. */
  readonly rows: number | null;
  readonly distinctIds: number | null;
  readonly agrees: boolean | null;
}
interface Counted { readonly row: string[]; readonly stray: boolean }
const LONGEST = 64 * 1024;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/** Cells of a delimited file by one regular expression, where the importer walks character by character. */
function records(text: string, separator: "\t" | ","): Counted[] {
  const cell = new RegExp(`(?:"((?:[^"]|"")*)"([^${separator}\\r\\n]*)|([^${separator}\\r\\n"][^${separator}\\r\\n]*|))(${separator}|\\r\\n|\\n|\\r|$)`, "y"), out: Counted[] = [];
  let row: string[] = [], stray = false;
  while (cell.lastIndex < text.length) {
    const m = cell.exec(text);
    if (!m) throw new Refusal("second-count-lost", "the file cannot be read by the second route");
    const [, quoted, after = "", plain = "", end] = m;
    stray ||= after !== "" || plain.includes('"');
    row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"') + after);
    if (end !== separator) { if (row.length > 1 || plain !== "" || quoted !== undefined) out.push({ row, stray }); row = []; stray = false; }
  }
  // A last line that ends in a separator still has its last, empty cell.
  if (row.length) out.push({ row: [...row, ""], stray });
  return out;
}

/**
 * Counts rows and distinct usable identifiers from the bytes again and compares
 * them with the report. It shares the unzip step with the importer and nothing
 * else. One author wrote both, so agreement excludes slips, not a shared error
 * of understanding.
 */
export function secondCount(manifest: Manifest, report: Report, read: (path: string) => Buffer | null): SecondCount[] {
  requireThat(report.manifestDigest === digestOf(manifest), "report-of-another-manifest");
  const state = new Map(report.sources.map((s) => [s.id, s.state]));
  return [...manifest.sources].filter((s) => state.get(s.id) === "ingested").sort((a, b) => byText(a.id, b.id)).map((s) => {
    const none = { source: s.id, rows: null, distinctIds: null, agrees: null };
    if (s.format === "markdown" || s.format === "text") return none;
    const file = read(s.path);
    // The file may have been exchanged since the first count.
    requireThat(file && sha256(file) === s.sha256, "source-changed");
    const text = (s.member === null ? file : (readArchive(file).get(s.member) as { read(): Buffer }).read()).toString("utf8").replace(/^\ufeff/, "");
    const named = s.role === "alias" ? s.columns.alias : s.columns.id, mine = report.rows.filter((r) => r.source === s.id);
    let rows: number, ids: string[];
    if (s.format === "json") {
      const list = JSON.parse(text) as unknown[], keys = new Set(list.flatMap((v) => (v !== null && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : [])));
      rows = list.length;
      ids = list.filter((v): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && [...keys].every((k) => Object.hasOwn(v, k) && !(v[k as keyof typeof v] !== null && typeof v[k as keyof typeof v] === "object") && !String(v[k as keyof typeof v]).startsWith("=")))
        .map((v) => (typeof v[named as string] === "string" ? v[named as string] as string : JSON.stringify(v[named as string])));
    } else {
      const [header, ...rest] = records(text, s.format === "tsv" ? "\t" : ",") as [Counted, ...Counted[]], at = header.row.indexOf(named as string);
      rows = rest.length;
      ids = rest.filter(({ row, stray }) => !stray && row.length === header.row.length && !row.some((c) => c.startsWith("=") || c.length > LONGEST)).map(({ row }) => row[at] as string);
    }
    const usable = named === undefined ? null : new Set(ids.filter((id) => IDENTIFIER.test(id)));
    const held = new Set(mine.filter((r) => r.reason === null || r.disposition !== "quarantined").map((r) => r.originalId).filter((id) => id !== null));
    // The identifiers themselves have to be the same, not only how many there are.
    return { source: s.id, rows, distinctIds: usable?.size ?? null, agrees: rows === mine.length && (usable === null || (usable.size === held.size && [...usable].every((id) => held.has(id)))) };
  });
}
