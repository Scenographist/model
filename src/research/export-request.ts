// What somebody with access to the research folder has to export, and whether an
// export is complete (#218). The check compares names and digests. It parses no
// table and gives no permission, so it runs before anybody is asked for one.
import { sha256 } from "./canonical.ts";
import { REPORTED, WANTED, type Reported, type Wanted } from "./inventory.ts";
import { COLUMN_KEYS, REQUIRED, checkManifest, type ColumnKey, type Role } from "./manifest.ts";
import { answersFor, checkPermissions, PERMISSIONS, type Permission } from "./permissions.ts";
import { requireThat } from "./ports.ts";

export const EXPORT_REQUEST_SCHEMA = "sceno.model.research-export-request/v1";
export interface RequestedFile {
  readonly name: string; readonly why: string;
  /** The exact file name, where there is one. */
  readonly file: string | null;
  /** The value of `tab` in the manifest. */
  readonly tab: string | null;
  readonly role: Role | null; readonly population: string | null;
  readonly exportAs: "as-is" | "tsv" | "plain-text";
  readonly requiredColumns: readonly ColumnKey[]; readonly optionalColumns: readonly ColumnKey[];
  readonly reported: { readonly figure: number; readonly counts: Reported["counts"]; readonly from: string } | null;
}
const POPULATION: Readonly<Record<string, string>> = { "missing 29": "wave-07", "Wave 07 bundle": "wave-07", "Master Register, resources": "register-resources", "Master Register, evidence": "register-evidence", "Master Register, evaluation specifications": "register-specifications" };
/** Read by people and quoted. Not one of the tables that the counts are about. */
export const STRATEGY: Wanted = Object.freeze({ name: "Definitive R&D Engineering Strategy", path: null, tab: "strategy", role: "document", why: "the order of work and the hardware and software it asks for" });

export function exportRequest(): { schema: string; files: readonly RequestedFile[]; perFile: readonly string[]; permissions: readonly Permission[]; never: readonly string[] } {
  const files = [...WANTED, STRATEGY].map((w): RequestedFile => {
    const role = w.role ?? "original", population = POPULATION[w.name] ?? null, required = REQUIRED[role];
    // One figure is about the whole of Wave 07, so it belongs to neither of its two files.
    const said = w.tab === null ? undefined : REPORTED.find((r) => r.population === population);
    return { name: w.name, why: w.why, file: w.path, tab: w.tab, role: w.path?.endsWith(".zip") ? null : role, population, exportAs: w.path ? "as-is" : role === "document" ? "plain-text" : "tsv",
      requiredColumns: required, optionalColumns: role === "document" ? [] : COLUMN_KEYS.filter((k) => !required.includes(k)), reported: said ? { figure: said.figure, counts: said.counts, from: said.from } : null };
  });
  return { schema: EXPORT_REQUEST_SCHEMA, files, perFile: ["sha256", "fileId", "nativeRevision", "modifiedAt", "retrievedAt", "ownerClass", "classification", "rightsClaims"], permissions: PERMISSIONS,
    never: ["an access token or a share link", "a file inside a Git checkout", "a table with formulas in place of values", "a file marked as a fixture that was exported from somewhere"] };
}

export type FileState = "ready" | "missing" | "digest-differs" | "nobody-answered-for-it" | "may-not-be-read";
export interface Preflight {
  readonly fixture: boolean;
  readonly requested: readonly { readonly name: string; readonly state: FileState }[];
  /** How many listed files hold each permission today. The files are not added up over permissions. */
  readonly listed: number; readonly granted: Readonly<Record<Permission, number>>;
  readonly complete: boolean;
}
/** `read` gives the bytes of a listed path, or null. Generated data can pass every step here and still never be `complete`. */
export function preflight(manifest: unknown, permissions: unknown, read: (path: string) => Buffer | null, now: number): Preflight {
  const m = checkManifest(manifest), p = permissions === null ? null : checkPermissions(permissions);
  requireThat(p === null || p.project === m.project, "permissions-of-another-project");
  const states = new Map<string, FileState>();
  for (const s of m.sources) {
    const key = `${s.path}\0${s.sha256}`;
    if (states.has(key)) continue;
    const bytes = read(s.path), may = p && answersFor(p, s.sha256, now);
    states.set(key, bytes === null ? "missing" : sha256(bytes) !== s.sha256 ? "digest-differs" : !p || !p.files.some((f) => f.sha256 === s.sha256) ? "nobody-answered-for-it" : !may?.granted.includes("read") ? "may-not-be-read" : "ready");
  }
  const requested = [...WANTED, STRATEGY].map((w) => {
    const own = m.sources.filter((s) => (w.path === null || s.path.slice(s.path.lastIndexOf("/") + 1) === w.path) && (w.role === undefined || s.role === w.role) && (w.tab === null || s.tab?.toLowerCase() === w.tab)).map((s) => states.get(`${s.path}\0${s.sha256}`)!);
    return { name: w.name, state: own.length === 0 ? "missing" as const : own.find((x) => x !== "ready") ?? "ready" as const };
  });
  const files = [...new Set(m.sources.map((s) => s.sha256))], granted = Object.fromEntries(PERMISSIONS.map((k) => [k, files.filter((d) => p && answersFor(p, d, now)?.granted.includes(k)).length])) as Record<Permission, number>;
  return { fixture: m.fixture, requested, listed: files.length, granted, complete: !m.fixture && requested.every((r) => r.state === "ready") && [...states.values()].every((s) => s === "ready") };
}
