// What was made from which source, from the file to the memory note (#293). It
// holds digests, revisions and the IDs of decisions, and never a text, a name or
// a score. It grants nothing: a right is asked for again at each release.
//
//   source ─► projection, chunk ─► vector ─► search ─► result ─► context ─► proposal ─► receipt ─► memory
//
// A withdrawal is written down before anybody is told. From then on `live` says no,
// however long a worker takes to forget, and a restart tells the workers again.
import { closeSync, fsyncSync, ftruncateSync, openSync, realpathSync, renameSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Invalidation } from "../policy/engine.ts";
import { byText, canonicalJson, sha256 } from "./canonical.ts";
import { requireThat } from "./ports.ts";
import { readRegular, requirePrivate } from "./report.ts";

export const LINEAGE_SCHEMA = "sceno.model.lineage/v1";
export const STAGES = ["projection", "chunk", "vector", "search", "result", "context", "proposal", "receipt", "memory"] as const;
export type Stage = (typeof STAGES)[number];
export type LineagePurpose = "cite" | "index" | "embed" | "evaluate";
/** Somebody relied on these. Once one falls, its ID never comes back, whatever is allowed later. */
const DECIDED: ReadonlySet<Stage> = new Set(["proposal", "receipt", "memory"]);
export const LINEAGE_LIMITS = Object.freeze({ nodes: 200_000, parents: 5_000, sources: 5_000, bytes: 256 * 1024 ** 2 });

/** The authority, asked anew each time. `id` names one decision: the same bytes under a new decision have another one. */
export interface Entitlements { epoch(): number; of(project: string, source: string, purpose: LineagePurpose): string | null }
export interface Source { readonly digest: string; readonly revision: string; readonly purpose: LineagePurpose; readonly entitlement: string }
export interface LineageNode {
  readonly stage: Stage; readonly id: string; readonly project: string; readonly purpose: LineagePurpose; readonly epoch: number;
  /** Every source behind it, not only of its last step. */
  readonly sources: readonly Source[];
  readonly parents: readonly string[];
}
export interface Origin { readonly stage: Stage; readonly id: string }
export interface NewNode extends Origin { readonly project: string; readonly purpose: LineagePurpose; readonly parents?: readonly Origin[]; readonly roots?: readonly { readonly digest: string; readonly revision: string }[] }
/** Tells the workers to forget. May be called again for the same nodes after a crash. */
export type Evict = (fallen: readonly LineageNode[]) => void | Promise<void>;
export interface LineageOptions { readonly entitlements: Entitlements; readonly evict: Evict; /** Only for tests: called between two steps of a withdrawal. */ readonly crash?: (step: "announced" | "evicted") => void }

type Entry =
  | { readonly is: "node"; readonly node: LineageNode }
  | { readonly is: "withdrawal"; readonly n: number; readonly fallen: readonly string[]; readonly ended: readonly string[] }
  | { readonly is: "evicted"; readonly n: number };

const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, ID = /^[A-Za-z0-9_:.#-]{1,160}$/, PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const PURPOSES: readonly string[] = ["cite", "index", "embed", "evaluate"];
const place = ({ stage, id }: Origin): string => `${stage}/${id}`;
const keyOf = (project: string, at: Origin): string => `${project}\n${place(at)}`;
const linked = (project: string, digest: string): string => `${project}\n${digest}`;

export class Lineage {
  readonly #o: LineageOptions;
  readonly #nodes = new Map<string, LineageNode>();
  /** Which withdrawal ended a node. */
  readonly #dead = new Map<string, number>();
  readonly #bySource = new Map<string, Set<string>>();
  readonly #ended = new Set<string>();
  readonly #pending = new Map<number, readonly string[]>();
  #n = 0; #fd: number | null = null; #chain = ""; #path = ""; #bytes = 0; #broken = false;

  constructor(options: LineageOptions) { this.#o = options; }

  /** With a journal in private storage. One process writes it. An altered journal is refused as a whole. */
  static open(path: string, options: LineageOptions): Lineage {
    const at = join(realpathSync(dirname(path)), basename(path)), made = new Lineage(options);
    requirePrivate(at);
    const held = readRegular(at, LINEAGE_LIMITS.bytes), end = held ? held.lastIndexOf(10) + 1 : 0;
    made.#chain = sha256(LINEAGE_SCHEMA);
    // What follows the last line break was being written during a crash, and nobody was told that it counts.
    if (held) for (const line of new TextDecoder("utf-8", { fatal: true }).decode(held.subarray(0, end)).split("\n").slice(0, -1)) {
      const body = line.slice(65);
      requireThat(line[64] === " " && sha256(made.#chain + body) === line.slice(0, 64), "lineage-altered");
      made.#chain = line.slice(0, 64);
      made.#apply(JSON.parse(body) as Entry);
    }
    const fd = openSync(at, "a", 0o600);
    if (held && held.length > end) ftruncateSync(fd, end);
    fsyncSync(fd);
    syncDirectory(at);
    made.#fd = fd; made.#path = at; made.#bytes = end;
    return made;
  }
  close(): void { if (this.#fd !== null) closeSync(this.#fd); this.#fd = null; this.#broken = true; }

  #line(entry: Entry): Buffer { const body = canonicalJson(entry); this.#chain = sha256(this.#chain + body); return Buffer.from(`${this.#chain} ${body}\n`); }
  #write(entry: Entry, sync: boolean): void {
    // After a failed write nobody knows what the file holds. Nothing is released until it is read again.
    requireThat(!this.#broken, "lineage-unwritable");
    if (this.#fd !== null) {
      this.#broken = true;
      const bytes = this.#line(entry);
      requireThat(this.#bytes + bytes.length <= LINEAGE_LIMITS.bytes, "lineage-full");
      requireThat(writeSync(this.#fd, bytes) === bytes.length, "lineage-unwritable");
      if (sync) fsyncSync(this.#fd);
      this.#bytes += bytes.length;
      this.#broken = false;
    }
    this.#apply(entry);
  }
  #apply(entry: Entry): void {
    if (entry.is === "node") {
      const { node } = entry, key = keyOf(node.project, node);
      for (const s of this.#nodes.get(key)?.sources ?? []) this.#bySource.get(linked(node.project, s.digest))?.delete(key);
      this.#nodes.set(key, node);
      this.#dead.delete(key);
      for (const s of node.sources) { const at = linked(node.project, s.digest); this.#bySource.set(at, (this.#bySource.get(at) ?? new Set()).add(key)); }
    } else if (entry.is === "withdrawal") {
      const { fallen, n } = entry;
      for (const key of fallen) this.#dead.set(key, n);
      for (const e of entry.ended) this.#ended.add(e);
      this.#n = n;
      this.#pending.set(n, fallen);
    } else this.#pending.delete(entry.n);
  }

  #entitled(project: string, digest: string, purpose: LineagePurpose): string | null {
    let id: string | null;
    try { id = this.#o.entitlements.of(project, digest, purpose); } catch { return null; }
    return typeof id === "string" && id !== "" && !this.#ended.has(id) ? id : null;
  }

  /** Notes what something was made from. It needs a live origin, and a right to its own purpose for every source behind it. */
  record({ stage, id, project, purpose, parents = [], roots = [] }: NewNode): LineageNode {
    requireThat(STAGES.includes(stage) && ID.test(id) && PROJECT.test(project) && PURPOSES.includes(purpose) && parents.length + roots.length > 0 && parents.length <= LINEAGE_LIMITS.parents, "lineage-shape");
    requireThat(roots.every((r) => HEX.test(r.digest) && r.revision.length > 0 && r.revision.length <= 128), "lineage-shape");
    const key = keyOf(project, { stage, id }), before = this.#nodes.get(key), epoch = this.#o.entitlements.epoch(), sources = new Map<string, Source>();
    requireThat(!(this.#dead.has(key) && DECIDED.has(stage)), "lineage-retired");
    const add = (digest: string, revision: string, use: LineagePurpose): void => {
      const entitlement = this.#entitled(project, digest, use);
      requireThat(entitlement !== null, "access-withdrawn");
      sources.set(`${digest} ${revision} ${use}`, { digest, revision, purpose: use, entitlement });
    };
    for (const p of parents) {
      // A step that nobody noted could hide a source.
      requireThat(this.#nodes.has(keyOf(project, p)), "lineage-broken");
      this.release(project, p);
      for (const s of (this.#nodes.get(keyOf(project, p)) as LineageNode).sources) { add(s.digest, s.revision, s.purpose); add(s.digest, s.revision, purpose); }
    }
    for (const r of roots) add(r.digest, r.revision, purpose);
    requireThat(sources.size <= LINEAGE_LIMITS.sources && (before || this.#nodes.size < LINEAGE_LIMITS.nodes), "lineage-full");
    const node: LineageNode = { stage, id, project, purpose, epoch, sources: [...sources].sort(([a], [b]) => byText(a, b)).map(([, s]) => s), parents: [...new Set(parents.map(place))].sort(byText) };
    if (before && !this.#dead.has(key)) {
      if (canonicalJson(before) === canonicalJson(node)) return before;
      // What somebody relied on keeps the origin it had.
      requireThat(!DECIDED.has(stage), "lineage-altered");
    }
    this.#write({ is: "node", node }, stage === "memory");
    return node;
  }

  /** Whether this may still be given out. A withdrawal that nobody told us about is found here, and counts from now on. */
  live(project: string, at: Origin): boolean {
    const key = keyOf(project, at), node = this.#nodes.get(key);
    if (!node || this.#dead.has(key) || this.#broken) return false;
    let epoch: number;
    try { epoch = this.#o.entitlements.epoch(); } catch { return false; }
    // The memory is admitted again for each epoch. Everything else is made again.
    if (node.stage === "memory" ? node.epoch > epoch : node.epoch !== epoch) return false;
    const gone = node.sources.find((s) => this.#entitled(project, s.digest, s.purpose) !== s.entitlement);
    if (!gone) return true;
    try { this.withdraw({ kind: "asset", project, digest: gone.digest, withdrawn: true }); } catch { /* nothing is live while it can't be written down */ }
    return false;
  }
  release(project: string, at: Origin): void { requireThat(this.live(project, at), "access-withdrawn"); }

  /**
   * Give this to `PolicyEngine.onInvalidate`. When it returns, nothing that rests on the source is live. `evicted`
   * settles once the workers have forgotten it too. The same event twice, late or early changes nothing more.
   */
  withdraw(event: Invalidation): { readonly fallen: number; readonly evicted: Promise<void> } {
    const n = this.#n + 1, ended = new Set<string>(), fallen: string[] = [];
    for (const key of event.kind === "asset" ? this.#bySource.get(linked(event.project, event.digest)) ?? [] : this.#nodes.keys()) {
      const node = this.#nodes.get(key) as LineageNode;
      if (event.kind !== "all" && node.project !== event.project) continue;
      // A newer decision may have come before the news that the older one ended. That one stays.
      if (event.kind === "asset") for (const s of node.sources) if (s.digest === event.digest && !this.#ended.has(s.entitlement) && !ended.has(s.entitlement) && this.#entitled(event.project, s.digest, s.purpose) !== s.entitlement) ended.add(s.entitlement);
      // A stop, or the end of one reader's grant, takes no source back. The memory asks for its own admission again.
      const spared = node.stage === "memory" && event.kind !== "asset" && !(event.kind === "project" && event.withdrawn);
      if (!this.#dead.has(key) && !spared) fallen.push(key);
    }
    // News that is old or about nobody costs no line.
    if (fallen.length || ended.size) this.#write({ is: "withdrawal", n, fallen, ended: [...ended].sort(byText) }, true);
    this.#o.crash?.("announced");
    const evicted = this.settle();
    // Whoever does not wait is still protected by `live`, and `settle` can be asked again.
    evicted.catch(() => {});
    return { fallen: fallen.length, evicted };
  }
  /** How many withdrawals some worker may not have carried out. */
  get pending(): number { return this.#pending.size; }
  /** Tells the workers whatever they may not have heard. Call it after a restart. */
  async settle(): Promise<void> {
    for (const [n, keys] of [...this.#pending]) {
      if (keys.length) await this.#o.evict(keys.flatMap((k) => { const node = this.#nodes.get(k); return node ? [node] : []; }));
      this.#o.crash?.("evicted");
      if (this.#pending.has(n)) this.#write({ is: "evicted", n }, false);
    }
  }

  /** Why something is no longer given out, for whoever keeps the system. The digest is cut, so it can't be used to look for a file. */
  explain(project: string, at: Origin): { readonly stage: Stage; readonly state: "live" | "withdrawn" | "older-epoch" | "unknown"; readonly because: readonly string[]; readonly through: readonly string[] } {
    const key = keyOf(project, at), live = this.live(project, at), node = this.#nodes.get(key), lost = (s: Source) => this.#ended.has(s.entitlement) || this.#entitled(project, s.digest, s.purpose) !== s.entitlement;
    if (!node) return { stage: at.stage, state: "unknown", because: [], through: [] };
    const because = [...new Set(node.sources.filter(lost).map((s) => `source ${s.digest.slice(0, 8)}, revision ${sha256(s.revision).slice(0, 8)}, right to ${s.purpose}`))];
    return { stage: node.stage, state: live ? "live" : this.#dead.has(key) ? "withdrawn" : "older-epoch", because, through: [...new Set(node.parents.filter((p) => this.#nodes.get(`${project}\n${p}`)?.sources.some(lost)).map((p) => p.slice(0, p.indexOf("/"))))] };
  }

  /** Writes the journal anew without what nobody can ask for again: fallen and outdated steps before a decision. Fallen decisions stay, so that their IDs stay retired. */
  compact(): number {
    requireThat(!this.#broken, "lineage-unwritable");
    const epoch = this.#o.entitlements.epoch(), waiting = new Set([...this.#pending.values()].flat());
    const gone = [...this.#nodes].filter(([key, v]) => !DECIDED.has(v.stage) && !waiting.has(key) && (this.#dead.has(key) || v.epoch < epoch)).map(([key]) => key);
    const path = this.#path;
    if (this.#fd === null) { for (const key of gone) this.#remove(key); return gone.length; }
    for (const key of gone) this.#remove(key);
    const next = `${path}.next`, fd = openSync(next, "w", 0o600), by = new Map<number, string[]>([...this.#pending.keys()].map((n) => [n, []]));
    for (const [key, n] of this.#dead) by.set(n, [...(by.get(n) ?? []), key]);
    this.#broken = true;
    try {
      this.#chain = sha256(LINEAGE_SCHEMA);
      let bytes = 0;
      const put = (entry: Entry): void => { const line = this.#line(entry); requireThat(writeSync(fd, line) === line.length, "lineage-unwritable"); bytes += line.length; };
      for (const node of this.#nodes.values()) put({ is: "node", node });
      for (const n of [...by.keys()].sort((a, b) => a - b)) { put({ is: "withdrawal", n, fallen: by.get(n) ?? [], ended: [] }); if (!this.#pending.has(n)) put({ is: "evicted", n }); }
      put({ is: "withdrawal", n: this.#n, fallen: this.#pending.has(this.#n) ? by.get(this.#n) ?? [] : [], ended: [...this.#ended].sort(byText) });
      if (!this.#pending.has(this.#n)) put({ is: "evicted", n: this.#n });
      fsyncSync(fd);
      closeSync(this.#fd);
      renameSync(next, path);
      syncDirectory(path);
      this.#fd = fd; this.#bytes = bytes; this.#broken = false;
    } catch (error) { this.#fd = null; closeSync(fd); throw error; }
    return gone.length;
  }
  #remove(key: string): void {
    const node = this.#nodes.get(key) as LineageNode;
    for (const s of node.sources) this.#bySource.get(linked(node.project, s.digest))?.delete(key);
    this.#nodes.delete(key); this.#dead.delete(key);
  }
  get size(): number { return this.#nodes.size; }
}

function syncDirectory(path: string): void { const d = openSync(dirname(path), "r"); try { fsyncSync(d); } finally { closeSync(d); } }
