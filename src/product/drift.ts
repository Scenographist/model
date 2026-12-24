/**
 * What changed between two pinned inventories, and why a claim made about the
 * first one may no longer hold for the second. Nothing here writes the lock.
 */
import { canonical, compare } from "./canonical.ts";
import { Refusal } from "./errors.ts";
import { checkInventory, type FileRecord, type Inventory } from "./inventory.ts";

/** "unknown" means static comparison cannot decide, so a person has to look. */
export type Compatibility = "compatible" | "incompatible" | "unknown";
export interface InterfaceChange {
  readonly change: "added" | "removed" | "moved" | "changed";
  readonly surface: "declaration" | "schema" | "sql" | "migration" | "route" | "binding" | "test";
  readonly name: string;
  readonly path: string;
  readonly from?: string;
  readonly compatibility: Compatibility;
  readonly reason: string;
}
export interface Drift {
  readonly from: string;
  readonly to: string;
  readonly files: { readonly added: string[]; readonly removed: string[]; readonly changed: string[]; readonly renamed: { from: string; to: string }[] };
  readonly globalInputs: string[];
  readonly interfaces: InterfaceChange[];
  readonly newUnknowns: { path: string; reason: string; detail: string }[];
  /** Always false: accepting a revision is a reviewed edit to contracts/product-lock.json. */
  readonly lockUpdated: false;
}

const GLOBAL = [/^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/, /^vite(st)?[^/]*\.config\.ts$/, /^wrangler\.toml$/, /^\.github\/workflows\//];
const byPath = (i: Inventory) => new Map(i.files.map((f) => [f.path, f]));

export function compareInventories(before: Inventory, after: Inventory): Drift {
  checkInventory(before);
  checkInventory(after);
  const a = byPath(before), b = byPath(after);
  const added = [...b.keys()].filter((p) => !a.has(p));
  const removed = [...a.keys()].filter((p) => !b.has(p));
  const changed = [...a.keys()].filter((p) => b.has(p) && (b.get(p)!.blob !== a.get(p)!.blob || b.get(p)!.mode !== a.get(p)!.mode));
  // A rename is claimed only when one removed and one added path hold the same blob.
  const holders = (paths: string[], files: Map<string, FileRecord>) => {
    const m = new Map<string, string[]>();
    for (const p of paths) m.set(files.get(p)!.blob, [...(m.get(files.get(p)!.blob) ?? []), p]);
    return m;
  };
  const gone = holders(removed, a), came = holders(added, b);
  const renamed = [...gone].flatMap(([blob, from]) => {
    const to = came.get(blob);
    return from.length === 1 && to?.length === 1 ? [{ from: from[0]!, to: to[0]! }] : [];
  }).sort((x, y) => compare(x.from, y.from));

  const interfaces: InterfaceChange[] = [];
  interface Item { path: string; name: string; kind: string; digest: string; signature: string }
  const declared = (paths: string[], files: Map<string, FileRecord>): Item[] =>
    paths.flatMap((path) => {
      const f = files.get(path)!;
      return f.role === "test" || f.role === "fixture" ? [] : f.interfaces.filter((d) => d.exported).map((d) => ({ path, name: d.name, kind: d.kind, digest: d.digest, signature: d.signature }));
    });
  const old = declared([...removed, ...changed], a), now = declared([...added, ...changed], b);
  const id = (i: Item) => `${i.path}\0${i.name}`;
  const group = (items: Item[]) => { const m = new Map<string, Item[]>(); for (const i of items) m.set(id(i), [...(m.get(id(i)) ?? []), i]); return m; };
  const oldBy = group(old), nowBy = group(now);
  const surfaceOf = (kind: string): InterfaceChange["surface"] => kind === "schema" ? "schema" : ["table", "index", "column"].includes(kind) ? "sql" : "declaration";
  const arrivals = [...nowBy].filter(([k]) => !oldBy.has(k)).flatMap(([, items]) => items);
  const taken = new Set<Item>();
  for (const [key, items] of oldBy) {
    const next = nowBy.get(key), first = items[0]!, surface = surfaceOf(first.kind);
    if (!next) {
      const moved = arrivals.filter((i) => i.name === first.name && i.kind === first.kind && i.digest === first.digest);
      if (moved.length === 1) {
        taken.add(moved[0]!);
        interfaces.push({ change: "moved", surface, name: first.name, path: moved[0]!.path, from: first.path, compatibility: "incompatible", reason: "same text at a new path; imports of the old path no longer resolve" });
      } else interfaces.push({ change: "removed", surface, name: first.name, path: first.path, compatibility: "incompatible", reason: moved.length ? "removed; several new declarations have the same text" : "no longer declared" });
    } else if (canonical(items.map((i) => i.digest)) !== canonical(next.map((i) => i.digest))) {
      const signature = canonical(items.map((i) => [i.kind, i.signature])) !== canonical(next.map((i) => [i.kind, i.signature]));
      interfaces.push({ change: "changed", surface, name: first.name, path: first.path, compatibility: "unknown", reason: signature ? "the signature or definition changed" : "the body changed with the same signature; behaviour may differ" });
    }
  }
  for (const i of arrivals) if (!taken.has(i)) interfaces.push({ change: "added", surface: surfaceOf(i.kind), name: i.name, path: i.path, compatibility: "compatible", reason: "new" });

  // Migrations run once and in order, so editing a committed one is never compatible.
  const lastOld = before.migrations.at(-1)?.path ?? "";
  for (const m of after.migrations) {
    const prior = before.migrations.find((x) => x.path === m.path);
    if (!prior) interfaces.push({ change: "added", surface: "migration", name: m.path, path: m.path, compatibility: m.path > lastOld ? "compatible" : "incompatible", reason: m.path > lastOld ? "appended after the last known migration" : "inserted before a migration that already existed" });
    else if (prior.blob !== m.blob) interfaces.push({ change: "changed", surface: "migration", name: m.path, path: m.path, compatibility: "incompatible", reason: "a committed migration was edited" });
  }
  for (const m of before.migrations) if (!after.migrations.some((x) => x.path === m.path)) interfaces.push({ change: "removed", surface: "migration", name: m.path, path: m.path, compatibility: "incompatible", reason: "a committed migration was removed" });

  const diff = <T>(x: readonly T[], y: readonly T[], key: (t: T) => string, value: (t: T) => string, emit: (c: "added" | "removed" | "changed", t: T) => void) => {
    const p = new Map(x.map((t) => [key(t), t])), q = new Map(y.map((t) => [key(t), t]));
    for (const [k, t] of p) if (!q.has(k)) emit("removed", t); else if (value(t) !== value(q.get(k)!)) emit("changed", q.get(k)!);
    for (const [k, t] of q) if (!p.has(k)) emit("added", t);
  };
  const routes = (i: Inventory) => i.files.flatMap((f) => f.role === "test" ? [] : f.routes.map((r) => ({ path: f.path, name: `${r.method.toUpperCase()} ${r.path}` })));
  diff(routes(before), routes(after), (r) => `${r.path}\0${r.name}`, () => "", (change, r) =>
    interfaces.push({ change, surface: "route", name: r.name, path: r.path, compatibility: change === "added" ? "compatible" : "incompatible", reason: change === "added" ? "new registration" : "the registration is gone from this file" }));
  diff(before.bindings, after.bindings, (x) => canonical([x.file, x.environment, x.kind, x.name]), (x) => canonical(x.fields), (change, x) =>
    interfaces.push({ change, surface: "binding", name: `${x.environment}:${x.kind}:${x.name}`, path: x.file, compatibility: change === "removed" ? "incompatible" : "unknown", reason: "declared configuration only; the live resource was not observed" }));
  diff(before.tests, after.tests, (t) => t.file, (t) => canonical([t.command, t.inCi]), (change, t) =>
    interfaces.push({ change, surface: "test", name: t.file, path: t.file, compatibility: change === "added" ? "compatible" : "unknown", reason: change === "removed" ? "the test no longer exists, so what it covered is unverified" : change === "changed" ? "its command or CI lane changed" : "new test" }));

  const known = new Set(before.unknowns.map((u) => canonical(u)));
  return {
    from: before.commit, to: after.commit,
    files: { added, removed, changed, renamed },
    globalInputs: [...added, ...removed, ...changed].filter((p) => GLOBAL.some((r) => r.test(p))).sort(compare),
    interfaces: interfaces.sort((x, y) => compare(x.surface, y.surface) || compare(x.path, y.path) || compare(x.name, y.name) || compare(x.change, y.change)),
    newUnknowns: after.unknowns.filter((u) => !known.has(canonical(u))).map((u) => ({ ...u })),
    lockUpdated: false,
  };
}

/** A statement someone verified against exact source at one revision. */
export interface SourceClaim {
  readonly id: string;
  readonly commit: string;
  readonly path: string;
  readonly blob: string;
  /** A declaration name, when the claim is about one. */
  readonly symbol?: string;
  readonly startLine: number;
  readonly endLine: number;
}
export interface StaleReason { readonly code: string; readonly detail: string; readonly via?: readonly string[] }
export interface Freshness {
  readonly id: string;
  /**
   * current: same revision, or nothing the claim depends on changed.
   * moved: the cited text is unchanged but its location is not.
   * recheck: the cited file is unchanged, but something it imports, a test or a global input changed.
   * stale: the cited text changed or is gone.
   */
  readonly status: "current" | "moved" | "recheck" | "stale";
  readonly reasons: readonly StaleReason[];
}

export function explainFreshness(claim: SourceClaim, before: Inventory, after: Inventory, drift = compareInventories(before, after)): Freshness {
  if (claim.commit !== before.commit) throw new Refusal("revision-mismatch", `the claim is bound to ${claim.commit}, not ${before.commit}`, { id: claim.id });
  if (drift.from !== before.commit || drift.to !== after.commit) throw new Refusal("revision-mismatch", "the drift report compares other revisions");
  const a = byPath(before), b = byPath(after);
  const source = a.get(claim.path);
  if (!source || source.blob !== claim.blob) throw new Refusal("invalid-claim", `${claim.path} does not have blob ${claim.blob} at ${before.commit}`, { id: claim.id });
  const declared = claim.symbol === undefined ? undefined : source.interfaces.filter((d) => d.name === claim.symbol);
  if (declared && !declared.length) throw new Refusal("invalid-claim", `${claim.path} does not declare ${claim.symbol}`, { id: claim.id });
  if (before.commit === after.commit) return { id: claim.id, status: "current", reasons: [] };

  const reasons: StaleReason[] = [];
  const target = b.get(claim.path);
  const rename = drift.files.renamed.find((r) => r.from === claim.path);
  if (!target && rename) return { id: claim.id, status: "moved", reasons: [{ code: "path-renamed", detail: `the same blob is now ${rename.to}` }] };
  if (!target) {
    const twin = drift.interfaces.find((i) => i.change === "moved" && i.from === claim.path && i.name === claim.symbol);
    return twin ? { id: claim.id, status: "moved", reasons: [{ code: "symbol-moved", detail: `${claim.symbol} has the same text in ${twin.path}` }] }
      : { id: claim.id, status: "stale", reasons: [{ code: "path-removed", detail: `${claim.path} no longer exists` }] };
  }
  if (target.blob !== claim.blob) {
    if (!declared) return { id: claim.id, status: "stale", reasons: [{ code: "blob-changed", detail: `${claim.path} is now blob ${target.blob}` }] };
    const next = target.interfaces.filter((d) => d.name === claim.symbol);
    if (!next.length) {
      const twin = drift.interfaces.find((i) => i.change === "moved" && i.from === claim.path && i.name === claim.symbol);
      return twin ? { id: claim.id, status: "moved", reasons: [{ code: "symbol-moved", detail: `${claim.symbol} has the same text in ${twin.path}` }] }
        : { id: claim.id, status: "stale", reasons: [{ code: "symbol-removed", detail: `${claim.symbol} is no longer declared in ${claim.path}` }] };
    }
    if (canonical(next.map((d) => d.digest)) !== canonical(declared.map((d) => d.digest))) {
      const sig = canonical(next.map((d) => d.signature)) !== canonical(declared.map((d) => d.signature));
      return { id: claim.id, status: "stale", reasons: [{ code: sig ? "signature-changed" : "body-changed", detail: `${claim.symbol} in ${claim.path}` }] };
    }
    reasons.push({ code: "file-changed-around-symbol", detail: `${claim.path} changed, but the text of ${claim.symbol} did not` });
    if (next[0]!.line !== declared[0]!.line) reasons.push({ code: "lines-moved", detail: `${claim.symbol} starts at line ${next[0]!.line}, was ${declared[0]!.line}` });
  }
  // Nearest changed import, with the chain that reaches it.
  const touched = new Set([...drift.files.changed, ...drift.files.removed]);
  const queue: string[][] = [[claim.path]];
  const seen = new Set([claim.path]);
  for (const chain of queue) {
    const file = a.get(chain.at(-1)!);
    const hit = file?.dependencies.find((d) => touched.has(d) && d !== claim.path);
    if (hit) { reasons.push({ code: "dependency-changed", detail: `${hit} changed`, via: [...chain, hit] }); break; }
    for (const d of file?.dependencies ?? []) if (!seen.has(d)) { seen.add(d); queue.push([...chain, d]); }
  }
  const lost = source.tests.filter((t) => !target.tests.includes(t));
  if (lost.length) reasons.push({ code: "test-link-lost", detail: lost.join(", ") });
  const edited = source.tests.filter((t) => touched.has(t) && b.has(t));
  if (edited.length) reasons.push({ code: "test-changed", detail: edited.join(", ") });
  if (drift.globalInputs.length) reasons.push({ code: "global-input-changed", detail: drift.globalInputs.join(", ") });
  const lines = reasons.some((r) => r.code === "lines-moved");
  const more = reasons.some((r) => r.code !== "lines-moved");
  return { id: claim.id, status: more ? "recheck" : lines ? "moved" : "current", reasons };
}
