// One list of every source of knowledge that this repository knows of, and what may be done with each (#218, #4).
// It adds no right and guesses none: where no person answered, every answer is `unknown`, whatever the source, its
// place or its own words about a license suggest. Nothing here opens a document.
import { byText } from "./canonical.ts";
import type { Manifest } from "./manifest.ts";
import { answersFor, checkPermissions, PERMISSIONS, type Permission } from "./permissions.ts";
import { requireThat } from "./ports.ts";

export const SOURCES_SCHEMA = "sceno.model.source-inventory/v1";
export type Answer = "granted" | "denied" | "unknown";
export type SourceClass = "research" | "decision" | "product-source" | "source-evidence";
export type SourceState = "listed" | "withdrawn" | "expired" | "not-yet-decided" | "nobody-answered" | "not-accessible";
export interface SourceRow {
  readonly id: string; readonly class: SourceClass;
  /** Where it is from, in words that give no access: never a link, a token or a text of it. */
  readonly origin: string;
  readonly revision: string | null; readonly sha256: string | null;
  /** What it says about its own rights. A claim, never an answer. */
  readonly claims: string | null;
  readonly rights: Readonly<Record<Permission, Answer>>;
  readonly state: SourceState;
}
export interface SourceInventory { readonly schema: typeof SOURCES_SCHEMA; readonly project: string; readonly fixture: boolean; readonly rows: readonly SourceRow[] }

const UNKNOWN = Object.freeze(Object.fromEntries(PERMISSIONS.map((p) => [p, "unknown"]))) as Readonly<Record<Permission, Answer>>;
/** A source for which nobody has answered. */
export const unanswered = (row: Omit<SourceRow, "rights" | "state">, state: "nobody-answered" | "not-accessible" = "nobody-answered"): SourceRow => ({ ...row, rights: UNKNOWN, state });

/** The private list, from the manifest and the operator's answers. Rights that ended are `denied`, not `unknown`: somebody decided. */
export function privateInventory(manifest: Manifest, permissions: unknown, now: number): SourceInventory {
  const p = permissions === null ? null : checkPermissions(permissions);
  requireThat(p === null || p.project === manifest.project, "permissions-of-another-project");
  const rows = manifest.sources.map((s): SourceRow => {
    const f = p?.files.find((x) => x.sha256 === s.sha256), stated = Object.entries(s.rightsClaims).filter(([, v]) => v === "claimed").map(([k]) => k).sort(byText).join(", ");
    const row = { id: s.id, class: "research" as const, origin: `export:${s.population}`, revision: s.nativeRevision, sha256: s.sha256, claims: stated || null };
    if (!p || !f) return unanswered(row);
    const open = answersFor(p, s.sha256, now), state: SourceState = f.withdrawnAt !== null ? "withdrawn" : open ? "listed" : Date.parse(f.decidedAt) > now ? "not-yet-decided" : "expired";
    return { ...row, state, rights: open ? f.answers : Object.fromEntries(PERMISSIONS.map((k) => [k, f.answers[k] === "granted" ? "denied" : f.answers[k]])) as SourceRow["rights"] };
  });
  return { schema: SOURCES_SCHEMA, project: manifest.project, fixture: manifest.fixture, rows };
}

/** Counts for a log or a report. No ID, digest or claim. */
export function sourcesSummary(i: SourceInventory) {
  const count = <T extends string>(all: readonly T[]) => Object.fromEntries([...new Set(all)].sort(byText).map((k) => [k, all.filter((x) => x === k).length]));
  return { fixture: i.fixture, sources: i.rows.length, byClass: count(i.rows.map((r) => r.class)), byState: count(i.rows.map((r) => r.state)),
    rights: Object.fromEntries(PERMISSIONS.map((p) => [p, count(i.rows.map((r) => r.rights[p]))])) };
}
