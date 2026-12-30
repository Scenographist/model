// Rows from every listed source to one private crosswalk (#4).
//
// The rules, in the order they are applied:
//   1. Policy decides, then the quarantine inspects, before a source is parsed. A source either refuses is never parsed.
//   2. Every row gets exactly one disposition and keeps its raw cells and locator.
//   3. Records join on explicit identifiers only. A shared URL is reported, never merged.
//   4. A changed value is a conflict unless a correction row explains that exact change.
//   5. Counts exist per population. No total is computed across populations.
//   6. Nothing here is admitted: every catalogue entry leaves with every purpose denied.
import { Refusal } from "../core/refusal.ts";
import { byText, digestOf, sha256 } from "./canonical.ts";
import { readArchive } from "./archive.ts";
import { checkManifest, type ColumnKey, type Manifest, type SourceEntry } from "./manifest.ts";
import { NO_RIGHTS, allowed, requireThat, type PolicyPort, type Rights } from "./ports.ts";
import { noInspection, type InspectionPort } from "./inspection.ts";
import { parseTable, type Table } from "./tables.ts";

export const REPORT_SCHEMA = "sceno.model.research-crosswalk/v1";

export const DISPOSITIONS = [
  "catalogued", "duplicate", "conflicting", "revision", "orphan-revision",
  "linked-evidence", "orphan-evidence", "conflicting-evidence",
  "correction-applied", "correction-unmatched",
  "alias-recorded", "alias-rejected",
  "unexecuted-specification", "document-text", "quarantined",
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export interface RowRecord {
  locator: string;
  source: string;
  line: number;
  rowDigest: string;
  cells: readonly string[];
  /** Exactly as written in the source, or null when the row has none. */
  originalId: string | null;
  /** The catalogue entry this row was joined to. */
  resolvedId: string | null;
  disposition: Disposition;
  reason: string | null;
}
export type SourceState = "ingested" | "refused-by-policy" | "refused-by-inspection" | "not-inspected" | "source-missing" | "digest-mismatch" | "member-missing" | "unreadable";
export interface SourceRecord extends Omit<SourceEntry, "expect"> {
  state: SourceState;
  code: string | null;
  contentSha256: string | null;
  header: readonly string[];
  rows: number;
}
export interface Difference { field: string; values: readonly { value: string; locators: readonly string[] }[] }
export interface CatalogueEntry {
  population: string;
  id: string;
  aliases: readonly string[];
  original: string;
  history: readonly string[];
  current: Readonly<Record<string, string>>;
  conflicts: readonly Difference[];
  evidence: readonly string[];
  status: "staged";
  rights: Rights;
}
export interface Expectation { name: string; expected: number; found: number; ok: boolean }
export interface PopulationCounts { sources: number; rows: number; distinctIds: number; dispositions: Readonly<Partial<Record<Disposition, number>>>; entriesWithConflicts: number }
export interface Report {
  schema: typeof REPORT_SCHEMA;
  fixture: boolean;
  project: string;
  manifestDigest: string;
  /** False when a source could not be used or an expectation failed. */
  complete: boolean;
  sources: readonly SourceRecord[];
  rows: readonly RowRecord[];
  catalogue: readonly CatalogueEntry[];
  populations: Readonly<Record<string, PopulationCounts>>;
  overlaps: readonly { populations: readonly [string, string]; ids: readonly string[] }[];
  sharedLocators: readonly { url: string; entries: readonly string[] }[];
  expectations: readonly Expectation[];
  admitted: 0;
  digest: string;
}

/** Identifiers keep their original spelling. A cell with surrounding space is malformed, not trimmed. */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const TRACKED: readonly ColumnKey[] = ["claim", "version", "date", "classification", "evidenceStatus", "confidence", "license", "url"];

interface Draft extends RowRecord { role: SourceEntry["role"]; sequence: number; population: string; refersTo: string; values: Partial<Record<ColumnKey, string>> }

export interface Inputs {
  policy: PolicyPort;
  principal: string;
  now: number;
  /** Opens a file in the sandbox before anything here does. Generated data needs none. Without one, real files stay closed. */
  inspection?: InspectionPort;
  /** Bytes of a listed file, or null when it no longer exists. */
  read(path: string): Buffer | null;
}

const codeOf = (error: unknown): string => { const code = (error as { code?: unknown } | null)?.code; return typeof code === "string" && /^[a-z0-9-]{1,40}$/.test(code) ? code : "inspection-failed"; };
function load(source: SourceEntry, manifest: Manifest, inputs: Inputs): { record: SourceRecord; table: Table | null } {
  const { expect: _expect, ...entry } = source;
  const stop = (state: SourceState, code: string | null = null) =>
    ({ record: { ...entry, state, code, contentSha256: null, header: [], rows: 0 }, table: null });
  if (!allowed(inputs.policy, { principal: inputs.principal, project: manifest.project, classification: source.classification,
    purpose: "reconciliation", operation: "parse", origin: source.ownerClass, subject: source.sha256, now: inputs.now })) return stop("refused-by-policy");
  try {
    const bytes = inputs.read(source.path);
    if (bytes === null) return stop("source-missing");
    if (sha256(bytes) !== source.sha256) return stop("digest-mismatch");
    if (!manifest.fixture || inputs.inspection) {
      let seen: ReturnType<InspectionPort["inspect"]>;
      // Any failure to look is a file that nobody looked at.
      try { seen = (inputs.inspection ?? noInspection).inspect(source, bytes, manifest.project); } catch (error) { seen = { outcome: "unavailable", code: codeOf(error), format: null }; }
      if (seen.outcome !== "clean") return stop(seen.outcome === "refused" ? "refused-by-inspection" : "not-inspected", seen.code);
      // The sandbox checks a file as what it is. Read as anything else, it would be a file that nobody checked.
      const name = source.member ?? source.path, asJson = name.toLowerCase().endsWith(".json");
      if (seen.format !== (source.member !== null ? "zip" : source.format === "json" ? "json" : "text") || asJson !== (source.format === "json")) return stop("refused-by-inspection", "read-as-another-format");
    }
    let content = bytes;
    if (source.member !== null) {
      const member = readArchive(bytes).get(source.member);
      if (!member) return stop("member-missing");
      content = member.read();
    }
    const table = parseTable(source.format, content);
    requireThat(Object.values(source.columns).every((name) => table.header.includes(name)), "column-missing");
    return { record: { ...entry, state: "ingested", code: null, contentSha256: sha256(content), header: table.header, rows: table.rows.length }, table };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return stop("unreadable", error.code);
  }
}

function draftsOf(source: SourceEntry, table: Table): Draft[] {
  const index = new Map(table.header.map((name, i) => [name, i]));
  return table.rows.map((row) => {
    const values: Partial<Record<ColumnKey, string>> = {};
    if (row.malformed === null) for (const [key, name] of Object.entries(source.columns)) values[key as ColumnKey] = row.cells[index.get(name) as number] ?? "";
    const id = source.role === "alias" ? values.alias : values.id;
    const badId = source.role !== "document" && (id === undefined || !IDENTIFIER.test(id));
    const reason = row.malformed ?? (badId ? "invalid-identifier" : null);
    return {
      locator: `${source.id}:${row.line}`, source: source.id, line: row.line, rowDigest: digestOf(row.cells), cells: row.cells,
      originalId: row.malformed === null && id ? id : null, resolvedId: null,
      disposition: reason ? "quarantined" : source.role === "document" ? "document-text" : source.role === "specification" ? "unexecuted-specification" : "quarantined",
      reason, role: source.role, sequence: source.sequence, population: source.population, refersTo: source.refersTo, values,
    } satisfies Draft;
  });
}

const settle = (row: Draft, disposition: Disposition, reason: string | null = null, resolvedId: string | null = null): void =>
  void Object.assign(row, { disposition, reason, resolvedId });
const group = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const item of items) { const k = key(item), held = out.get(k); if (held) held.push(item); else out.set(k, [item]); }
  return out;
};
const keyOf = (population: string, id: string): string => `${population}\n${id}`;

/** Explicit alias rows only. An alias that is an original ID, names two targets or points at nothing is rejected, and so is a chain. */
function aliasesOf(rows: readonly Draft[], originals: ReadonlyMap<string, Draft[]>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, same] of group(rows, (row) => keyOf(row.refersTo, row.values.alias as string))) {
    const targets = new Set(same.map((row) => row.values.canonical as string));
    const target = [...targets][0] as string, population = (same[0] as Draft).refersTo;
    const reason = targets.size > 1 ? "ambiguous-alias" : originals.has(key) ? "alias-is-an-original"
      : !originals.has(keyOf(population, target)) ? "unknown-target" : null;
    for (const row of same) settle(row, reason ? "alias-rejected" : "alias-recorded", reason, reason ? null : target);
    if (!reason) out.set(key, target);
  }
  return out;
}

export function reconcile(value: unknown, inputs: Inputs): Report {
  const manifest = checkManifest(value);
  requireThat(Number.isSafeInteger(inputs.now), "invalid-clock");
  const ordered = [...manifest.sources].sort((a, b) => byText(a.population, b.population) || a.sequence - b.sequence || byText(a.id, b.id));
  const loaded = ordered.map((source) => ({ source, ...load(source, manifest, inputs) }));
  const rows = loaded.flatMap(({ source, table }) => (table ? draftsOf(source, table) : []));
  const live = rows.filter((row) => row.reason === null);
  const byRole = (role: SourceEntry["role"]) => live.filter((row) => row.role === role);

  // Originals. Two different originals under one ID are both kept, and neither wins.
  const originals = group(byRole("original"), (row) => keyOf(row.population, row.originalId as string));
  for (const same of originals.values()) {
    const [first, ...others] = same as [Draft, ...Draft[]];
    // Tables of one population may order columns differently, so named values are compared, not cells.
    const differs = others.some((row) => digestOf(row.values) !== digestOf(first.values));
    settle(first, differs ? "conflicting" : "catalogued", differs ? "different-originals" : null, first.originalId);
    for (const row of others) settle(row, differs ? "conflicting" : "duplicate", differs ? "different-originals" : null, row.originalId);
  }

  const aliases = aliasesOf(byRole("alias"), originals);
  const resolve = (population: string, id: string): string | null =>
    originals.has(keyOf(population, id)) ? id : aliases.get(keyOf(population, id)) ?? null;

  for (const row of byRole("revision")) {
    const id = resolve(row.population, row.originalId as string);
    settle(row, id ? "revision" : "orphan-revision", id ? null : "no-original", id);
  }

  // Evidence. The same evidence ID naming two resources is a conflict on every row that says so.
  for (const same of group(byRole("evidence"), (row) => keyOf(row.population, row.originalId as string)).values()) {
    const targets = new Set<string>();
    for (const row of same) {
      const named = row.values.resourceId;
      if (named) targets.add(keyOf(row.refersTo, resolve(row.refersTo, named) ?? `?${named}`));
    }
    for (const row of same) {
      const named = row.values.resourceId as string;
      const id = named === "" ? null : resolve(row.refersTo, named);
      if (targets.size > 1) settle(row, "conflicting-evidence", "different-resources");
      else if (id) settle(row, "linked-evidence", null, id);
      else settle(row, "orphan-evidence", named === "" ? "no-resource-named" : "unknown-resource");
    }
  }

  const holders = group(live.filter((row) => row.resolvedId !== null && (row.role === "original" || row.role === "revision")), (row) => keyOf(row.population, row.resolvedId as string));
  const corrections = group(byRole("correction"), (row) => keyOf(row.refersTo, resolve(row.refersTo, row.originalId as string) ?? `?${row.originalId}`));
  const catalogue: CatalogueEntry[] = [];
  const evidence = group(live.filter((row) => row.disposition === "linked-evidence"), (row) => keyOf(row.refersTo, row.resolvedId as string));
  const aliasNames = group([...aliases], ([key, target]) => keyOf(key.split("\n")[0] as string, target));

  for (const [key, held] of holders) {
    const [population, id] = key.split("\n") as [string, string];
    const history = [...held].sort((a, b) => a.sequence - b.sequence || byText(a.locator, b.locator));
    const fixes = corrections.get(key) ?? [];
    const current: Record<string, string> = {};
    const conflicts: Difference[] = [];
    for (const field of TRACKED) {
      const stated = history.filter((row) => row.values[field] !== undefined && row.values[field] !== "");
      const own = fixes.filter((row) => row.values.field === field).sort((a, b) => a.sequence - b.sequence || byText(a.locator, b.locator));
      // Follow explicit corrections from the first statement. A stated value outside that chain is unexplained.
      let value = stated[0]?.values[field];
      const reached = new Set(value === undefined ? [] : [value]);
      for (const row of own) {
        const applies = value !== undefined && row.values.from === value && row.values.to !== "";
        settle(row, applies ? "correction-applied" : "correction-unmatched", applies ? null : "value-not-current", applies ? id : null);
        if (applies) reached.add(value = row.values.to as string);
      }
      // An original that leaves a field empty differs from one that fills it in, unless a correction settled the field.
      // A table without a license column says nothing about the license either, and that is not consent.
      const empty = history.filter((row) => row.role === "original" && (row.values[field] === "" || (field === "license" && row.values[field] === undefined))), split = reached.size === 1 && empty.length > 0 && stated.some((row) => row.role === "original");
      if (split || stated.some((row) => !reached.has(row.values[field] as string)))
        conflicts.push({ field, values: [...group(split ? [...stated, ...empty] : stated, (row) => row.values[field] ?? "")].map(([v, r]) => ({ value: v, locators: r.map((x) => x.locator) })) });
      else if (value !== undefined) current[field] = value;
    }
    for (const row of fixes) if (row.disposition === "quarantined") settle(row, "correction-unmatched", "unknown-field");
    catalogue.push({
      population, id, aliases: (aliasNames.get(key) ?? []).map(([name]) => name.split("\n")[1] as string).sort(byText),
      original: (history.find((row) => row.role === "original") as Draft).locator, history: history.map((row) => row.locator), current, conflicts,
      evidence: (evidence.get(key) ?? []).map((row) => row.locator).sort(byText), status: "staged", rights: NO_RIGHTS,
    });
  }
  for (const [key, list] of corrections) if (!holders.has(key)) for (const row of list) settle(row, "correction-unmatched", "unknown-resource");
  catalogue.sort((a, b) => byText(a.population, b.population) || byText(a.id, b.id));

  const populations: Record<string, PopulationCounts> = {};
  const idsOf = new Map<string, Set<string>>();
  for (const population of [...new Set(ordered.map((s) => s.population))]) {
    const own = rows.filter((row) => row.population === population);
    const dispositions: Partial<Record<Disposition, number>> = {};
    for (const name of DISPOSITIONS) { const n = own.filter((row) => row.disposition === name).length; if (n) dispositions[name] = n; }
    const ids = new Set(own.filter((row) => row.reason !== "invalid-identifier" && row.originalId !== null && row.role !== "alias" && row.role !== "correction").map((row) => row.originalId as string));
    idsOf.set(population, ids);
    populations[population] = { sources: ordered.filter((s) => s.population === population).length, rows: own.length, distinctIds: ids.size, dispositions,
      entriesWithConflicts: catalogue.filter((entry) => entry.population === population && entry.conflicts.length > 0).length };
  }
  const names = [...idsOf.keys()];
  const overlaps = names.flatMap((a, i) => names.slice(i + 1).flatMap((b) => {
    const ids = [...(idsOf.get(a) as Set<string>)].filter((id) => (idsOf.get(b) as Set<string>).has(id)).sort(byText);
    return ids.length ? [{ populations: [a, b] as const, ids }] : [];
  }));
  const sharedLocators = [...group(catalogue.filter((e) => e.current.url), (e) => e.current.url as string)]
    .filter(([, list]) => list.length > 1).map(([url, list]) => ({ url, entries: list.map((e) => `${e.population}:${e.id}`) }));

  const expectations: Expectation[] = [];
  const expectThat = (name: string, expected: number, found: number) => void expectations.push({ name, expected, found, ok: expected === found });
  for (const { source, record } of loaded) if (source.expect) {
    expectThat(`${source.id} rows`, source.expect.rows, record.rows);
    expectThat(`${source.id} columns`, source.expect.columns, record.header.length);
    // Rows alone would hide a repeated or quarantined identifier.
    if (source.role === "original") expectThat(`${source.id} distinct identifiers`, source.expect.rows, new Set(live.filter((r) => r.source === source.id).map((r) => r.originalId)).size);
  }
  for (const union of manifest.unions) {
    const sets = union.sources.map((id) => new Set(live.filter((row) => row.source === id).map((row) => row.originalId as string)));
    expectThat(`${union.name} distinct identifiers`, union.distinctIds, new Set(sets.flatMap((set) => [...set])).size);
    expectThat(`${union.name} identifiers in more than one source`, 0, [...group(sets.flatMap((set) => [...set]), (id) => id).values()].filter((l) => l.length > 1).length);
  }

  const body = {
    schema: REPORT_SCHEMA, fixture: manifest.fixture, project: manifest.project, manifestDigest: digestOf(manifest),
    complete: loaded.every(({ record }) => record.state === "ingested") && expectations.every((e) => e.ok),
    sources: loaded.map(({ record }) => record),
    rows: rows.map(({ role: _r, sequence: _s, population: _p, refersTo: _t, values: _v, ...row }) => row),
    catalogue, populations, overlaps, sharedLocators, expectations, admitted: 0,
  } as const;
  return { ...body, digest: digestOf(body) };
}
