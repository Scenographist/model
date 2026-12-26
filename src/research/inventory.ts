// One line for each catalogue entry with everything that is known about it, and
// what is still missing before the real reconciliation can run (#4). Private,
// like the report it is made from: only `inventorySummary` holds counts alone.
import { byText, digestOf } from "./canonical.ts";
import type { Manifest, SourceEntry } from "./manifest.ts";
import { requireThat } from "./ports.ts";
import type { Report } from "./reconcile.ts";

export interface InventoryRow {
  readonly canonicalId: string;
  /** The source of its first statement, by manifest ID. */
  readonly source: string;
  readonly wave: string;
  /** SHA-256 of the bytes it was read from. */
  readonly contentHash: string | null;
  readonly version: string | null;
  readonly aliases: readonly string[];
  readonly duplicates: readonly string[];
  readonly corrections: readonly string[];
  /** Fields in dispute, also when one original leaves a field empty that another fills in. */
  readonly conflicts: readonly string[];
  /** What the source says, and how many undisputed rows of evidence name it. */
  readonly evidence: { readonly stated: string | null; readonly rows: number };
  /** `claimed` only means that a license is written in the entry. Every purpose is denied until admission. */
  readonly rights: "disputed" | "claimed" | "unstated";
  /** Nothing here is verified by being read. */
  readonly verification: "unverified";
  /** Issues that a person linked. Null: nobody has looked. An empty list: somebody looked and found none. */
  readonly relevance: readonly number[] | null;
}

/** `relevance` is a person's judgement, by `population:id`. It is never guessed from the text of an entry. */
export function inventory(report: Report, relevance: ReadonlyMap<string, readonly number[]> = new Map()): InventoryRow[] {
  const sources = new Map(report.sources.map((s) => [s.id, s])), rows = new Map(report.rows.map((r) => [r.locator, r]));
  // Rows of another population can name the same ID, so a row counts only for the catalogue it points at.
  const by = new Map<string, { duplicates: string[]; corrections: string[] }>();
  for (const r of report.rows) {
    const s = sources.get(r.source);
    if (!s || r.resolvedId === null || (r.disposition !== "duplicate" && r.disposition !== "correction-applied")) continue;
    const key = `${r.disposition === "duplicate" ? s.population : s.refersTo}:${r.resolvedId}`, held = by.get(key) ?? { duplicates: [], corrections: [] };
    (r.disposition === "duplicate" ? held.duplicates : held.corrections).push(r.locator);
    by.set(key, held);
  }
  // One row that differs makes every original of an ID conflicting. Those that are the same are still copies.
  // Tables may order their columns differently, so the named values are compared, as the reconciler does.
  const first = new Map<string, string>(), named = (s: Report["sources"][number], r: Report["rows"][number]): string =>
    digestOf(Object.fromEntries(Object.entries(s.columns).map(([k, name]) => [k, r.cells[s.header.indexOf(name)] ?? ""])));
  for (const r of report.rows) {
    const s = sources.get(r.source);
    if (!s || r.resolvedId === null || r.disposition !== "conflicting") continue;
    const key = `${s.population}:${r.resolvedId}`, row = `${key}:${named(s, r)}`, held = by.get(key) ?? { duplicates: [], corrections: [] };
    if (first.has(row)) held.duplicates.push(r.locator); else first.set(row, r.locator);
    by.set(key, held);
  }
  const known = new Set(report.catalogue.map((e) => `${e.population}:${e.id}`));
  requireThat([...relevance].every(([key, issues]) => known.has(key) && issues.every((n) => Number.isSafeInteger(n) && n > 0)), "relevance-of-unknown-entry");
  return report.catalogue.map((e) => {
    const key = `${e.population}:${e.id}`, source = sources.get((rows.get(e.original) as { source: string }).source) as Report["sources"][number], own = by.get(key);
    return {
      canonicalId: key, source: source.id, wave: e.population, contentHash: source.contentSha256, version: e.current.version ?? null, aliases: e.aliases,
      duplicates: own?.duplicates ?? [], corrections: own?.corrections ?? [], conflicts: e.conflicts.map((c) => c.field),
      evidence: { stated: e.current.evidenceStatus ?? null, rows: e.evidence.length },
      rights: e.conflicts.some((c) => c.field === "license") ? "disputed" : e.current.license ? "claimed" : "unstated",
      verification: "unverified", relevance: relevance.get(key) ?? null,
    };
  });
}

/** A figure that someone reported, and where. It is compared with what is found, never added to another one. */
export interface Reported { readonly name: string; readonly population: string; readonly role: SourceEntry["role"]; readonly counts: "distinct-ids" | "rows"; readonly figure: number; readonly from: string }
/** File, archive member or tab that #4 asks for. */
export interface Wanted { readonly name: string; readonly path: string | null; readonly tab: string | null; readonly role?: SourceEntry["role"]; readonly why: string }

export const WANTED: readonly Wanted[] = Object.freeze([
  { name: "missing 29", path: "Scenographist_ChatGPT2_missing_29.tsv", tab: null, why: "29 of the 162 Wave 07 identifiers" },
  { name: "Wave 07 bundle", path: "SCENO-CHATGPT2-LOCAL-INTEL-Wave07-Bundle.zip", tab: null, why: "the other tables of Wave 07. The figure of 162 shows whether all of them are there" },
  { name: "Master Register, resources", path: null, tab: "resources", role: "original", why: "324 candidate resources" },
  { name: "Master Register, evidence", path: null, tab: "evidence", role: "evidence", why: "377 rows of evidence" },
  { name: "Master Register, evaluation specifications", path: null, tab: "evaluations", role: "specification", why: "770 specifications, none executed" },
  { name: "correction log", path: null, tab: "corrections", role: "correction", why: "which value replaced which" },
]);
export const REPORTED: readonly Reported[] = Object.freeze([
  { name: "Wave 07 resources", population: "wave-07", role: "original", counts: "distinct-ids", figure: 162, from: "issue #4" },
  { name: "Master Register resources", population: "register-resources", role: "original", counts: "distinct-ids", figure: 324, from: "reported earlier, not read again" },
  { name: "Master Register evidence", population: "register-evidence", role: "evidence", counts: "rows", figure: 377, from: "reported earlier, not read again" },
  { name: "Master Register specifications", population: "register-specifications", role: "specification", counts: "rows", figure: 770, from: "reported earlier, not read again" },
]);

export interface Readiness {
  readonly missing: readonly { readonly name: string; readonly why: string }[];
  /** `null` when the catalogue was not read. No total: the catalogues overlap. */
  readonly figures: readonly { readonly name: string; readonly reported: number; readonly from: string; readonly found: number | null; readonly agrees: boolean | null }[];
  /** Identifiers that two catalogues share, by name. Not part of any sum. */
  readonly overlaps: readonly { readonly populations: Report["overlaps"][number]["populations"]; readonly identifiers: number }[] | null;
  readonly ready: boolean;
}

const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/** What the real run still needs. Tabs are matched by the name the manifest gives them. Without a report everything is missing. */
export function readiness(manifest: Manifest | null, report: Report | null, wanted: readonly Wanted[] = WANTED, reported: readonly Reported[] = REPORTED): Readiness {
  // Two files that do not belong together say nothing about each other.
  requireThat(!manifest || !report || report.manifestDigest === digestOf(manifest), "report-of-another-manifest");
  const legible = new Set(report?.rows.filter((r) => r.disposition !== "quarantined").map((r) => r.source)), read = new Set(report?.sources.filter((s) => s.state === "ingested" && legible.has(s.id)).map((s) => s.id));
  // Generated data has the right shape and is not the thing itself.
  const sources = manifest && report && !manifest.fixture && !report.fixture ? manifest.sources.filter((s) => read.has(s.id)) : [];
  // What nobody could read is not found. Evidence that shares a catalogue with resources names them, and is none.
  const roles = new Map(manifest?.sources.map((s) => [s.id, s]));
  const good = (population: string, role: SourceEntry["role"]) => (report?.rows ?? []).filter((r) => r.disposition !== "quarantined" && roles.get(r.source)?.population === population && roles.get(r.source)?.role === role);
  const missing = wanted.filter((w) => !sources.some((s) => (w.path === null || base(s.path) === w.path) && (w.role === undefined || s.role === w.role) && (w.tab === null || s.tab?.toLowerCase() === w.tab)));
  const figures = reported.map(({ name, population, role, counts, figure, from }) => {
    const held = sources.some((s) => s.population === population && s.role === role) ? good(population, role) : null, found = held && (counts === "rows" ? held.length : new Set(held.map((r) => r.originalId)).size);
    return { name, reported: figure, from, found, agrees: found === null ? null : found === figure };
  });
  return { missing: missing.map(({ name, why }) => ({ name, why })), figures, overlaps: sources.length ? (report as Report).overlaps.map((o) => ({ populations: o.populations, identifiers: o.ids.length })) : null, ready: !missing.length && figures.every((f) => f.agrees === true) && report?.complete === true };
}

/** Counts only, for a public place. The name of a catalogue can say whose it is, so only names passed in as `open` are shown. */
export function inventorySummary(rows: readonly InventoryRow[], open: ReadonlySet<string> = new Set(REPORTED.map((r) => r.population))) {
  const count = (keep: (r: InventoryRow) => boolean): number => rows.filter(keep).length;
  const waves = [...new Set(rows.map((r) => r.wave))].sort(byText);
  return {
    waves: Object.fromEntries(waves.map((w, i) => [open.has(w) ? w : `catalogue ${i + 1}`, count((r) => r.wave === w)])), withDuplicates: count((r) => r.duplicates.length > 0), corrected: count((r) => r.corrections.length > 0),
    inConflict: count((r) => r.conflicts.length > 0), withoutEvidence: count((r) => r.evidence.rows === 0), rights: { claimed: count((r) => r.rights === "claimed"), disputed: count((r) => r.rights === "disputed"), unstated: count((r) => r.rights === "unstated") },
    verified: 0 as const, relevanceNotAssessed: count((r) => r.relevance === null),
  };
}
