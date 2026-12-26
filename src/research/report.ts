// What leaves a reconciliation: a private report written once to private storage,
// a count summary that is safe to publish, and the difference between two reports.
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { byText, canonicalJson, digestOf } from "./canonical.ts";
import { requireThat } from "./ports.ts";
import { REPORT_SCHEMA, type PopulationCounts, type Report } from "./reconcile.ts";

const REPORT_LIMIT = 64 * 1024 ** 2;

/** Regular file, not a link, within the limit. Null when there is none. */
export function readRegular(path: string, limit: number): Buffer | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    requireThat(code !== "ELOOP", "source-is-a-link");
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    requireThat(stat.isFile(), "source-not-a-file");
    requireThat(stat.size <= limit, "source-too-large");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The repository a directory belongs to, or null. */
function worktreeOf(directory: string): string | null {
  for (let at = realpathSync(directory); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/** Private output may not land in a checkout, where one `git add` would publish it. */
export function requirePrivate(path: string): void {
  requireThat(worktreeOf(dirname(path)) === null, "private-output-inside-a-repository");
}

/** Write once. The same bytes again are accepted, different bytes under the same name are refused. */
export function storeOnce(path: string, bytes: Buffer): "written" | "unchanged" {
  requireThat(bytes.length <= REPORT_LIMIT, "report-too-large");
  const directory = dirname(path);
  const staging = mkdtempSync(join(directory, ".research-"));
  try {
    const temporary = join(staging, basename(path));
    const fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      requireThat(lstatSync(path).isFile() && readRegular(path, REPORT_LIMIT)?.equals(bytes), "output-holds-other-bytes");
      return "unchanged";
    }
    return "written";
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export const encodeReport = (report: Report): Buffer => Buffer.from(`${canonicalJson(report)}\n`);

/** A stored report, only if its own digest still matches its contents. */
export function decodeReport(bytes: Buffer): Report {
  let value: Report;
  try {
    value = JSON.parse(bytes.toString("utf8")) as Report;
  } catch {
    value = {} as Report;
  }
  const { digest, ...body } = value;
  requireThat(value.schema === REPORT_SCHEMA && digest === digestOf(body), "report-tampered");
  return value;
}

export interface PublicSummary {
  schema: "sceno.model.research-summary/v1";
  fixture: boolean;
  complete: boolean;
  sources: Readonly<Record<string, number>>;
  /** Separate catalogues. They overlap, so they are never added together. */
  populations: Readonly<Record<string, PopulationCounts>>;
  overlaps: readonly { populations: readonly [string, string]; identifiers: number }[];
  expectations: { met: number; failed: number };
  admitted: 0;
}

/** Counts only: no identifier, link, file name, digest or cell. The names of real catalogues can say whose they are, so they become numbers. */
export function publicSummary(report: Report): PublicSummary {
  const sources: Record<string, number> = {};
  for (const { state } of report.sources) sources[state] = (sources[state] ?? 0) + 1;
  const names = new Map(Object.keys(report.populations).sort(byText).map((name, i) => [name, report.fixture ? name : `catalogue-${i + 1}`])), shown = (name: string): string => names.get(name) as string;
  return {
    schema: "sceno.model.research-summary/v1", fixture: report.fixture, complete: report.complete, sources, populations: Object.fromEntries(Object.entries(report.populations).map(([name, counts]) => [shown(name), counts])),
    overlaps: report.overlaps.map(({ populations: [a, b], ids }) => ({ populations: [shown(a), shown(b)] as const, identifiers: ids.length })),
    expectations: { met: report.expectations.filter((e) => e.ok).length, failed: report.expectations.filter((e) => !e.ok).length },
    admitted: 0,
  };
}

export interface SnapshotDifference {
  added: readonly string[];
  removed: readonly string[];
  changed: readonly string[];
  /** Entries whose original came from a source that can no longer be read. They are withdrawn, not merely absent. */
  withdrawn: readonly string[];
}

/** Compares catalogue entries, by population and ID. */
export function compareReports(before: Report, after: Report): SnapshotDifference {
  const index = (report: Report) => new Map(report.catalogue.map((entry) => [`${entry.population}:${entry.id}`, entry]));
  const a = index(before), b = index(after);
  const usable = new Set(after.sources.filter((s) => s.state === "ingested").map((s) => s.id));
  const gone = [...a.keys()].filter((key) => !b.has(key));
  const lost = (key: string) => !usable.has(((a.get(key) as { original: string }).original.split(":")[0]) as string);
  const contents = (entry: object) => { const { original: _o, history: _h, evidence: _e, ...rest } = entry as Record<string, unknown>; return digestOf(rest); };
  return {
    added: [...b.keys()].filter((key) => !a.has(key)).sort(byText),
    removed: gone.filter((key) => !lost(key)).sort(byText),
    withdrawn: gone.filter(lost).sort(byText),
    changed: [...a].filter(([key, entry]) => b.has(key) && contents(entry) !== contents(b.get(key) as object)).map(([key]) => key).sort(byText),
  };
}
