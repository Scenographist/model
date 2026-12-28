// One reconciliation from a private directory to a private report. The CLI prints
// only what this returns: counts, never a row, an identifier or a path.
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { Refusal } from "../core/refusal.ts";
import { ARCHIVE_LIMITS } from "./archive.ts";
import { preflight, type Preflight } from "./export-request.ts";
import type { InspectionPort } from "./inspection.ts";
import { encodeLedger, secondCount } from "./ledger.ts";
import { checkManifest } from "./manifest.ts";
import { denyAllPolicy, requireThat, type PolicyPort } from "./ports.ts";
import { reconcile } from "./reconcile.ts";
import { privateInventory, sourcesSummary } from "./sources.ts";
import { encodeReport, publicSummary, readRegular, requirePrivate, storeOnce, type PublicSummary } from "./report.ts";

/** Generated data needs no grant. Everything else waits for the policy module (#5). */
const fixturePolicy: PolicyPort = { decide: () => ({ allow: true, reason: "synthetic-fixture" }) };

export interface RunSummary extends PublicSummary {
  /** Tables whose raw bytes give the same counts by a second route, that do not, and that it cannot read. */
  readonly secondCount: { readonly agree: number; readonly differ: number; readonly notCounted: number };
}
/** A private directory with its manifest. Files are read by the names that the manifest lists, never through a link. */
function openSource(source: string): { manifest: unknown; fixture: boolean; read: (path: string) => Buffer | null } {
  let root: string;
  try { root = realpathSync(source); } catch { throw new Refusal("source-directory-missing", "the source directory cannot be read"); }
  const bytes = readRegular(join(root, "manifest.json"), 4 * 1024 ** 2);
  requireThat(bytes, "manifest-missing");
  let manifest: unknown;
  try { manifest = JSON.parse(bytes.toString("utf8")); } catch { throw new Refusal("manifest-shape", "manifest.json is not valid JSON"); }
  const fixture = (manifest as { fixture?: unknown } | null)?.fixture === true;
  const read = (path: string): Buffer | null => {
    const file = join(root, path);
    // A linked directory inside the source could lead anywhere.
    let parent: string;
    try { parent = realpathSync(join(file, "..")); } catch { return null; }
    requireThat(parent === resolve(file, ".."), "source-is-a-link");
    return readRegular(file, ARCHIVE_LIMITS.bytes);
  };
  return { manifest, fixture, read };
}

/** `permissions.json` next to the manifest, or null when nobody wrote one. */
function permissionsIn(read: (path: string) => Buffer | null): unknown {
  const bytes = read("permissions.json");
  if (!bytes) return null;
  try { return JSON.parse(bytes.toString("utf8")); } catch { throw new Refusal("permissions-shape", "permissions.json is not valid JSON"); }
}

/** The private list of sources with every right one by one (#218). No row of a source is read. */
export function sourcesDirectory({ source, out, now }: { source: string; out: string; now: number }) {
  const target = resolve(out);
  requirePrivate(join(resolve(source), "manifest.json"));
  requirePrivate(target);
  const { manifest, read } = openSource(source), found = privateInventory(checkManifest(manifest), permissionsIn(read), now);
  storeOnce(target, Buffer.from(`${JSON.stringify(found, null, 1)}\n`));
  return sourcesSummary(found);
}

/** Whether an export holds everything that was asked for. Reads digests, never a row, and writes nothing. */
export function preflightDirectory({ source, now }: { source: string; now: number }): Preflight {
  requirePrivate(join(resolve(source), "manifest.json"));
  const { manifest, read } = openSource(source);
  return preflight(manifest, permissionsIn(read), read, now);
}

export function reconcileDirectory({ source, out, ledger, now, policy, inspection }: { source: string; out: string; /** Where to write one line per row. */ ledger?: string; now: number; policy?: PolicyPort; inspection?: InspectionPort }): RunSummary {
  const target = resolve(out), lines = ledger === undefined ? null : resolve(ledger);
  requireThat(lines !== target, "two-outputs-one-file");
  requirePrivate(target);
  if (lines !== null) requirePrivate(lines);
  const { manifest, fixture, read } = openSource(source);
  const report = reconcile(manifest, { policy: policy ?? (fixture ? fixturePolicy : denyAllPolicy), principal: "local-operator", now, read, ...(inspection ? { inspection } : {}) });
  const documents = new Set(report.sources.filter((s) => s.role === "document").map((s) => s.id)), isDocument = (id: string): boolean => documents.has(id);
  const second = secondCount(checkManifest(manifest), report, read), count = (agrees: boolean | null) => second.filter((c) => c.agrees === agrees).length;
  storeOnce(target, encodeReport(report));
  if (lines !== null) storeOnce(lines, encodeLedger(report));
  // A table with identifiers that was not counted twice has no second opinion.
  const alone = second.some((c) => c.agrees === null && !isDocument(c.source));
  const secondly = { agree: count(true), differ: count(false), notCounted: count(null) };
  return { ...publicSummary(report), complete: report.complete && secondly.differ === 0 && !alone, secondCount: secondly };
}
