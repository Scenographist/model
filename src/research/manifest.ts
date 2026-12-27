// The private manifest that names every source of one reconciliation. It is the
// only way in: a file that is not listed, or whose bytes differ from the listed
// digest, is not read as research.
import { CLASSIFICATIONS, PURPOSES, requireThat, type Classification, type Purpose } from "./ports.ts";
import { FORMATS, type Format } from "./tables.ts";
import { safeMemberPath } from "./archive.ts";

export const MANIFEST_SCHEMA = "sceno.model.research-manifest/v1";
export const ROLES = ["original", "revision", "evidence", "correction", "alias", "specification", "document"] as const;
export type Role = (typeof ROLES)[number];

/** Which header names carry which meaning. The importer never guesses a column from its name. */
export const COLUMN_KEYS = ["id", "resourceId", "claim", "version", "date", "classification", "evidenceStatus", "confidence", "license", "url", "alias", "canonical", "field", "from", "to"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export type Columns = Readonly<Partial<Record<ColumnKey, string>>>;

export const REQUIRED: Readonly<Record<Role, readonly ColumnKey[]>> = {
  original: ["id"], revision: ["id"], evidence: ["id", "resourceId"], correction: ["id", "field", "from", "to"],
  alias: ["alias", "canonical"], specification: ["id"], document: [],
};

export interface SourceEntry {
  id: string;
  /** Catalogue this source belongs to. Counts are never added across populations. */
  population: string;
  /** Population its foreign keys point at. */
  refersTo: string;
  /** Order in which sources of one population were issued. Later values supersede only with an explicit correction. */
  sequence: number;
  role: Role;
  format: Format;
  path: string;
  member: string | null;
  tab: string | null;
  sha256: string;
  fileId: string;
  nativeRevision: string;
  modifiedAt: string;
  retrievedAt: string;
  ownerClass: string;
  classification: readonly Classification[];
  /** What the source says about its rights. A claim, never a grant. */
  rightsClaims: Readonly<Record<Purpose, "claimed" | "denied" | "unstated">>;
  columns: Columns;
  expect: { rows: number; columns: number } | null;
}
export interface UnionExpectation { name: string; sources: readonly string[]; distinctIds: number }
export interface Manifest {
  schema: typeof MANIFEST_SCHEMA;
  /** True only for generated data. It is copied into every output. */
  fixture: boolean;
  project: string;
  sources: readonly SourceEntry[];
  unions: readonly UnionExpectation[];
}

const NAME = /^[a-z0-9][a-z0-9._/-]{0,127}$/;
const HEX = /^[0-9a-f]{64}$/;
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 512): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const time = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
const closed = (v: unknown, keys: readonly string[], at: string): Record<string, unknown> => {
  requireThat(record(v), "manifest-shape", at);
  requireThat(Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key)), "manifest-fields", at);
  return v;
};
const oneOf = (v: unknown, options: readonly string[]): boolean => typeof v === "string" && options.includes(v);

const SOURCE_KEYS = ["id", "population", "refersTo", "sequence", "role", "format", "path", "member", "tab", "sha256", "fileId", "nativeRevision",
  "modifiedAt", "retrievedAt", "ownerClass", "classification", "rightsClaims", "columns", "expect"] as const;

function checkSource(value: unknown, at: string): SourceEntry {
  const s = closed(value, SOURCE_KEYS, at);
  requireThat([s.id, s.population, s.refersTo].every((v) => typeof v === "string" && NAME.test(v)), "manifest-name", at);
  requireThat(count(s.sequence) && oneOf(s.role, ROLES) && oneOf(s.format, FORMATS), "manifest-kind", at);
  requireThat(typeof s.path === "string" && safeMemberPath(s.path) && (s.member === null || (typeof s.member === "string" && safeMemberPath(s.member))), "manifest-path", at);
  requireThat(typeof s.sha256 === "string" && HEX.test(s.sha256), "manifest-digest", at);
  requireThat(text(s.fileId) && text(s.nativeRevision) && text(s.ownerClass) && (s.tab === null || text(s.tab)) &&
    time(s.modifiedAt) && time(s.retrievedAt), "manifest-provenance", at);
  requireThat(Array.isArray(s.classification) && s.classification.length > 0 && s.classification.every((c) => oneOf(c, CLASSIFICATIONS)), "manifest-classification", at);
  const claims = closed(s.rightsClaims, PURPOSES, at);
  requireThat(PURPOSES.every((purpose) => oneOf(claims[purpose], ["claimed", "denied", "unstated"])), "manifest-rights", at);
  requireThat(record(s.columns) && Object.entries(s.columns).every(([key, name]) => oneOf(key, COLUMN_KEYS) && text(name)) &&
    REQUIRED[s.role as Role].every((key) => Object.hasOwn(s.columns as object, key)), "manifest-columns", at);
  if (s.expect !== null) {
    const expect = closed(s.expect, ["rows", "columns"], at);
    requireThat(count(expect.rows) && count(expect.columns), "manifest-expectation", at);
  }
  return s as unknown as SourceEntry;
}

export function checkManifest(value: unknown): Manifest {
  const m = closed(value, ["schema", "fixture", "project", "sources", "unions"], "manifest");
  requireThat(m.schema === MANIFEST_SCHEMA && typeof m.fixture === "boolean" && typeof m.project === "string" && NAME.test(m.project), "manifest-shape");
  requireThat(Array.isArray(m.sources) && m.sources.length > 0 && m.sources.length <= 256 && Array.isArray(m.unions), "manifest-shape");
  const sources = m.sources.map((source, i) => checkSource(source, `source ${i + 1}`));
  // "Fixture" skips the policy module, so it must hold for every source and may not be claimed for some of them.
  requireThat(sources.every((source) => (source.ownerClass === "synthetic") === m.fixture), "fixture-mismatch");
  // Evidence rows and specifications are no catalogue entries. Under one name they would be counted together.
  const kinds = new Map<string, string>();
  for (const { population, role } of sources) {
    const kind = role === "revision" ? "original" : role;
    requireThat((kinds.get(population) ?? kind) === kind, "population-mixes-roles", population);
    kinds.set(population, kind);
  }
  const ids = new Set(sources.map((source) => source.id));
  requireThat(ids.size === sources.length, "manifest-duplicate-source");
  for (const [i, value] of m.unions.entries()) {
    const at = `union ${i + 1}`, union = closed(value, ["name", "sources", "distinctIds"], at);
    requireThat(typeof union.name === "string" && NAME.test(union.name) && count(union.distinctIds) && Array.isArray(union.sources) &&
      union.sources.length > 0 && new Set(union.sources).size === union.sources.length && union.sources.every((id) => ids.has(id as string)), "manifest-union", at);
    // A union across catalogues would present an overlap as a total.
    requireThat(new Set(sources.filter((s) => (union.sources as string[]).includes(s.id)).map((s) => s.population)).size === 1, "union-crosses-populations", at);
  }
  return m as unknown as Manifest;
}
