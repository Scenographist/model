// What was made from which source, from the file to the memory note (#293). It
// holds digests, revisions and the IDs of decisions, and never a text, a name or
// a score. It grants nothing: a right is asked for again at each release.
//
//   source ─► projection, chunk ─► vector ─► search ─► result ─► context ─► proposal ─► receipt ─► memory
//
// A withdrawal is written down before anybody is told. From then on `live` says no,
// however long a worker takes to forget, and a restart tells the workers again.
import { closeSync, fsyncSync, ftruncateSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Invalidation } from "../policy/engine.ts";
import { byText, canonicalJson, sha256 } from "./canonical.ts";
import { requireThat } from "./ports.ts";
import { readRegular, requirePrivate } from "./report.ts";

export const LINEAGE_SCHEMA = "sceno.model.lineage/v1";
const CHECKPOINT_SCHEMA = "sceno.model.lineage-checkpoint/v1", START = sha256(LINEAGE_SCHEMA);
interface Checkpoint { readonly schema: typeof CHECKPOINT_SCHEMA; readonly head: string; readonly next: string | null }
export const STAGES = ["projection", "chunk", "vector", "search", "result", "context", "proposal", "receipt", "memory"] as const;
export type Stage = (typeof STAGES)[number];
export type LineagePurpose = "cite" | "index" | "embed" | "evaluate";
/** Somebody relied on these. Once one falls, its ID never comes back, whatever is allowed later. */
const DECIDED: ReadonlySet<Stage> = new Set(["proposal", "receipt", "memory"]);
export const LINEAGE_LIMITS = Object.freeze({ nodes: 200_000, parents: 5_000, sources: 5_000, bytes: 256 * 1024 ** 2, /** Kept free of steps, so that a withdrawal still fits. */ reserve: 64 * 1024 ** 2, /** How long one worker may take to forget. */ evictMs: 10_000 });

/**
 * The authority, asked anew each time. The answer names one decision: the same bytes under a new decision have another
 * one. Null is a clear no and ends the decision for good. Whoever can't tell throws: then nothing is given out for now.
 */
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
export interface LineageOptions {
  readonly entitlements: Entitlements;
  readonly evict: Evict;
  /** Private file retained independently of snapshots of the journal directory. */
  readonly checkpoint?: string;
  /** Only for tests: called between two steps of a withdrawal. */
  readonly crash?: (step: "writing" | "announced" | "evicted") => void;
  /** Shorter in tests. */
  readonly evictMs?: number;
}

type Entry =
  | { readonly is: "node"; readonly node: LineageNode }
  | { readonly is: "withdrawal"; readonly n: number; readonly fallen: readonly string[]; readonly ended: readonly string[]; /** Made anew since it fell. The workers still have to hear of it. */ readonly tell?: readonly string[] }
  | { readonly is: "epoch"; readonly epoch: number }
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
  readonly #telling = new Map<number, Promise<void>>();
  /** The highest one ever seen. */
  #epoch = 0;
  #n = 0; #fd: number | null = null; #chain = ""; #path = ""; #bytes = 0; #broken = false;
  #checkpoint: { readonly path: string; head: string } | null = null;

  constructor(options: LineageOptions) { this.#o = options; }

  /** With a journal in private storage. A separately retained checkpoint detects a restored or truncated journal. */
  static open(path: string, options: LineageOptions): Lineage {
    const at = join(realpathSync(dirname(path)), basename(path)), made = new Lineage(options);
    requirePrivate(at);
    const checkpoint = options.checkpoint === undefined ? null : join(realpathSync(dirname(options.checkpoint)), basename(options.checkpoint));
    if (checkpoint !== null) {
      requirePrivate(checkpoint);
      requireThat(relative(dirname(at), checkpoint).split(sep)[0] === "..", "lineage-checkpoint-inside-journal");
    }
    lock(at);
    try {
      if (checkpoint !== null) { lock(checkpoint); made.#checkpoint = { path: checkpoint, head: START }; }
      made.#read(at);
    } catch (error) {
      if (made.#checkpoint) unlock(made.#checkpoint.path);
      unlock(at);
      throw error;
    }
    return made;
  }
  #read(at: string): void {
    const held = readRegular(at, LINEAGE_LIMITS.bytes), end = held ? held.lastIndexOf(10) + 1 : 0;
    const checkpoint = this.#checkpoint && readCheckpoint(this.#checkpoint.path);
    requireThat(!this.#checkpoint || checkpoint || !held?.length, "lineage-checkpoint-missing");
    const anchored = (hash: string): boolean => checkpoint === null || hash === checkpoint.head || hash === checkpoint.next;
    this.#chain = START;
    let matched = anchored(this.#chain);
    // What follows the last line break was being written during a crash, and nobody was told that it counts.
    if (held) for (const line of new TextDecoder("utf-8", { fatal: true }).decode(held.subarray(0, end)).split("\n").slice(0, -1)) {
      const body = line.slice(65);
      requireThat(line[64] === " " && sha256(this.#chain + body) === line.slice(0, 64), "lineage-altered");
      this.#chain = line.slice(0, 64);
      matched ||= anchored(this.#chain);
      this.#apply(JSON.parse(body) as Entry);
    }
    requireThat(matched, "lineage-checkpoint-mismatch");
    const fd = openSync(at, "a", 0o600);
    try {
      if (held && held.length > end) ftruncateSync(fd, end);
      fsyncSync(fd);
      syncDirectory(at);
      this.#pin(this.#chain);
    } catch (error) { closeSync(fd); throw error; }
    this.#fd = fd; this.#path = at; this.#bytes = end;
  }
  close(): void {
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = null; this.#broken = true;
    if (this.#path) unlock(this.#path);
    if (this.#checkpoint) unlock(this.#checkpoint.path);
    this.#path = ""; this.#checkpoint = null;
  }

  #pin(head: string, next: string | null = null): void {
    if (!this.#checkpoint) return;
    writeCheckpoint(this.#checkpoint.path, { schema: CHECKPOINT_SCHEMA, head, next });
    this.#checkpoint.head = head;
  }

  #line(entry: Entry): Buffer { const body = canonicalJson(entry); this.#chain = sha256(this.#chain + body); return Buffer.from(`${this.#chain} ${body}\n`); }
  #write(entry: Entry, sync: boolean): void {
    // After a failed write nobody knows what the file holds. Nothing is released until it is read again.
    requireThat(!this.#broken, "lineage-unwritable");
    if (this.#fd !== null) {
      const before = this.#chain, bytes = this.#line(entry);
      if (this.#bytes + bytes.length > LINEAGE_LIMITS.bytes - (entry.is === "node" ? LINEAGE_LIMITS.reserve : 0)) { this.#chain = before; requireThat(false, "lineage-full"); }
      this.#broken = true;
      this.#o.crash?.("writing");
      requireThat(writeSync(this.#fd, bytes) === bytes.length, "lineage-unwritable");
      if (sync) { fsyncSync(this.#fd); this.#pin(this.#chain); }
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
      this.#epoch = Math.max(this.#epoch, node.epoch);
      this.#dead.delete(key);
      for (const s of node.sources) { const at = linked(node.project, s.digest); this.#bySource.set(at, (this.#bySource.get(at) ?? new Set()).add(key)); }
    } else if (entry.is === "withdrawal") {
      const { fallen, n } = entry;
      for (const key of fallen) this.#dead.set(key, n);
      for (const e of entry.ended) this.#ended.add(e);
      this.#n = Math.max(this.#n, n);
      this.#pending.set(n, [...fallen, ...(entry.tell ?? [])]);
    } else if (entry.is === "epoch") this.#epoch = Math.max(this.#epoch, entry.epoch);
    else this.#pending.delete(entry.n);
  }

  /** The epoch now. One that goes back would bring everything of that time back, so it is refused, also after a restart. */
  #now(): number {
    const epoch = this.#o.entitlements.epoch();
    requireThat(Number.isSafeInteger(epoch) && epoch >= this.#epoch, "lineage-epoch");
    if (epoch > this.#epoch) this.#write({ is: "epoch", epoch }, true);
    return epoch;
  }
  /** The decision that counts now, null for a clear no, and undefined if nobody can tell at the moment. */
  #entitled(project: string, digest: string, purpose: LineagePurpose): string | null | undefined {
    let id: string | null;
    try { id = this.#o.entitlements.of(project, digest, purpose); } catch { return undefined; }
    return typeof id === "string" && id !== "" && !this.#ended.has(decided(project, id)) ? id : null;
  }

  /**
   * Notes what something was made from. It needs a live origin, and a right to its own purpose for every source behind it.
   * The ID has to cover the content. As long as a step stands, noting it again adds sources and never takes one away.
   */
  record({ stage, id, project, purpose, parents = [], roots = [] }: NewNode): LineageNode {
    requireThat(STAGES.includes(stage) && ID.test(id) && PROJECT.test(project) && PURPOSES.includes(purpose) && parents.length + roots.length > 0 && parents.length <= LINEAGE_LIMITS.parents, "lineage-shape");
    requireThat(roots.every((r) => HEX.test(r.digest) && r.revision.length > 0 && r.revision.length <= 128), "lineage-shape");
    const key = keyOf(project, { stage, id }), before = this.#nodes.get(key), epoch = this.#now(), sources = new Map<string, Source>();
    // A withdrawal that nobody reported ends the old one first.
    if (before && !this.#dead.has(key)) this.#lost(before);
    requireThat(!(this.#dead.has(key) && DECIDED.has(stage)), "lineage-retired");
    const add = (digest: string, revision: string, use: LineagePurpose): void => {
      const entitlement = this.#entitled(project, digest, use);
      if (typeof entitlement !== "string") return requireThat(false, "access-withdrawn");
      sources.set(`${digest} ${revision} ${use}`, { digest, revision, purpose: use, entitlement });
    };
    for (const p of parents) {
      // A step that nobody noted could hide a source.
      requireThat(this.#nodes.has(keyOf(project, p)), "lineage-broken");
      this.release(project, p);
      for (const s of (this.#nodes.get(keyOf(project, p)) as LineageNode).sources) { add(s.digest, s.revision, s.purpose); add(s.digest, s.revision, purpose); }
    }
    for (const r of roots) add(r.digest, r.revision, purpose);
    if (before && !this.#dead.has(key)) for (const s of before.sources) add(s.digest, s.revision, s.purpose);
    requireThat(sources.size <= LINEAGE_LIMITS.sources && (before || this.#nodes.size < LINEAGE_LIMITS.nodes), "lineage-full");
    const node: LineageNode = { stage, id, project, purpose, epoch, sources: [...sources].sort(([a], [b]) => byText(a, b)).map(([, s]) => s), parents: [...new Set(parents.map(place))].sort(byText) };
    if (before && !this.#dead.has(key)) {
      if (canonicalJson(before) === canonicalJson(node)) return before;
      // What somebody relied on keeps the origin it had.
      requireThat(!DECIDED.has(stage), "lineage-altered");
    }
    this.#write({ is: "node", node }, DECIDED.has(stage));
    return node;
  }

  /** Whether this may still be given out. A withdrawal that nobody told us about is found here, and counts from now on. */
  live(project: string, at: Origin): boolean {
    const key = keyOf(project, at), node = this.#nodes.get(key);
    if (!node || this.#dead.has(key) || this.#broken) return false;
    try {
      const epoch = this.#now();
      // The memory is admitted again for each epoch. Everything else is made again.
      if (node.stage !== "memory" && node.epoch !== epoch) return false;
      return !this.#lost(node);
    } catch { return false; } // Nothing is live while the authority can't be read or the withdrawal can't be written down.
  }
  /** Whether a source of it is gone. A clear no is written down. */
  #lost(node: LineageNode): boolean {
    for (const s of node.sources) {
      const now = this.#entitled(node.project, s.digest, s.purpose);
      if (now === s.entitlement) continue;
      requireThat(now !== undefined, "rights-unknown");
      this.withdraw({ kind: "asset", project: node.project, digest: s.digest, withdrawn: true });
      return true;
    }
    return false;
  }
  release(project: string, at: Origin): void { requireThat(this.live(project, at), "access-withdrawn"); }

  /**
   * Give this to `PolicyEngine.onInvalidate`. When it returns, nothing that rests on the source is live. `evicted`
   * settles once the workers have forgotten it too. The same event twice, late or early changes nothing more.
   */
  withdraw(event: Invalidation): { readonly fallen: number; readonly evicted: Promise<void> } {
    const n = this.#n + 1, ended = new Set<string>(), fallen: string[] = [], known = new Map<string, Set<string>>();
    // Also for a source that nothing was made of yet.
    if (event.kind === "asset") known.set(event.digest, new Set());
    for (const key of event.kind === "asset" ? this.#bySource.get(linked(event.project, event.digest)) ?? [] : this.#nodes.keys()) {
      const node = this.#nodes.get(key) as LineageNode;
      if (event.kind !== "all" && node.project !== event.project) continue;
      for (const s of node.sources) if (event.kind === "project" || (event.kind === "asset" && s.digest === event.digest)) known.set(s.digest, (known.get(s.digest) ?? new Set()).add(s.entitlement));
      // A stop, or the end of one reader's grant, takes no source back. The memory asks for its own admission again.
      const spared = node.stage === "memory" && event.kind !== "asset" && !(event.kind === "project" && event.withdrawn);
      if (!this.#dead.has(key) && !spared) fallen.push(key);
    }
    if (event.kind === "asset" || (event.kind === "project" && event.withdrawn)) for (const [digest, ids] of known) {
      const now = new Set(PURPOSES.map((use) => this.#entitled(event.project, digest, use as LineagePurpose)).filter((id) => typeof id === "string"));
      for (const id of ids) if (!now.has(id) && !this.#ended.has(decided(event.project, id))) ended.add(decided(event.project, id));
      // The news may come before the authority knows. But if an older decision is known, it may be about that one, and the newer one stays.
      if (event.withdrawn && [...ids].every((id) => now.has(id))) for (const id of now) ended.add(decided(event.project, id));
    }
    // News that is old or about nobody costs no line.
    const wrote = fallen.length > 0 || ended.size > 0;
    if (wrote) try { this.#write({ is: "withdrawal", n, fallen, ended: [...ended].sort(byText) }, true); } catch (error) {
      // Nothing is released from here on, and the workers hear of it as long as we still can tell them.
      this.#broken = true;
      void (async () => this.#o.evict(this.#those(fallen)))().catch(() => {});
      throw error;
    }
    this.#o.crash?.("announced");
    const all = this.settle(), evicted = wrote ? this.#tell(n) : all;
    // Whoever does not wait is still protected by `live`, and `settle` can be asked again.
    all.catch(() => {}); evicted.catch(() => {});
    return { fallen: fallen.length, evicted };
  }
  #those(keys: readonly string[]): LineageNode[] { return keys.flatMap((k) => { const node = this.#nodes.get(k); return node ? [node] : []; }); }
  /** How many withdrawals some worker may not have carried out. */
  get pending(): number { return this.#pending.size; }
  /** Tells the workers whatever they may not have heard. Call it after a restart. One that is stuck holds up no other; the first failure is reported at the end. */
  async settle(): Promise<void> {
    const failed = (await Promise.allSettled([...this.#pending.keys()].map((n) => this.#tell(n)))).find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }
  #tell(n: number): Promise<void> {
    const going = this.#telling.get(n);
    if (going) return going;
    const next = (async () => {
      const nodes = this.#those(this.#pending.get(n) ?? []);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (nodes.length) await Promise.race([this.#o.evict(nodes), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("a worker did not say that it has forgotten")), this.#o.evictMs ?? LINEAGE_LIMITS.evictMs); })]);
      } finally { clearTimeout(timer); }
      this.#o.crash?.("evicted");
      if (this.#pending.has(n)) this.#write({ is: "evicted", n }, false);
    })().finally(() => { this.#telling.delete(n); });
    this.#telling.set(n, next);
    return next;
  }

  /** Why something is no longer given out, for whoever keeps the system. It numbers the sources of this step in the order of its journal line, and names none of them. */
  explain(project: string, at: Origin): { readonly stage: Stage; readonly state: "live" | "withdrawn" | "older-epoch" | "unreadable" | "unknown"; readonly because: readonly string[]; readonly through: readonly string[] } {
    const key = keyOf(project, at), live = this.live(project, at), node = this.#nodes.get(key), lost = (s: Source) => { const now = this.#entitled(project, s.digest, s.purpose); return this.#ended.has(decided(project, s.entitlement)) || (now !== undefined && now !== s.entitlement); };
    if (!node) return { stage: at.stage, state: "unknown", because: [], through: [] };
    const digests = [...new Set(node.sources.map((s) => s.digest))], because = [...new Set(node.sources.filter(lost).map((s) => `source ${digests.indexOf(s.digest) + 1} of ${digests.length}, right to ${s.purpose}`))];
    const old = (): boolean => { try { return node.stage !== "memory" && node.epoch < this.#now(); } catch { return false; } };
    return { stage: node.stage, state: live ? "live" : this.#dead.has(key) ? "withdrawn" : old() ? "older-epoch" : "unreadable", because, through: [...new Set(node.parents.filter((p) => this.#nodes.get(`${project}\n${p}`)?.sources.some(lost)).map((p) => p.slice(0, p.indexOf("/"))))] };
  }

  /**
   * Writes the journal anew without what nobody can ask for again: fallen steps before a decision. Fallen decisions stay, so
   * that their IDs stay retired. Steps of an older epoch fall here, and go the next time, once the workers have heard of it.
   */
  compact(): number {
    requireThat(!this.#broken, "lineage-unwritable");
    const epoch = this.#now(), old = [...this.#nodes].filter(([key, v]) => !DECIDED.has(v.stage) && !this.#dead.has(key) && v.epoch < epoch).map(([key]) => key);
    if (old.length) { this.#write({ is: "withdrawal", n: this.#n + 1, fallen: old, ended: [] }, true); this.settle().catch(() => {}); }
    const waiting = new Set([...this.#pending.values()].flat()), gone = [...this.#nodes].filter(([key, v]) => !DECIDED.has(v.stage) && !waiting.has(key) && this.#dead.has(key)).map(([key]) => key);
    for (const key of gone) this.#remove(key);
    const path = this.#path;
    if (this.#fd === null) return gone.length;
    const previous = this.#fd;
    const next = `${path}.next`, fd = openSync(next, "w", 0o600), by = new Map<number, string[]>([...this.#pending.keys()].map((n) => [n, []]));
    for (const [key, n] of this.#dead) by.set(n, [...(by.get(n) ?? []), key]);
    this.#broken = true;
    let bytes = 0;
    try {
      this.#chain = START;
      const put = (entry: Entry): void => { const line = this.#line(entry); requireThat(writeSync(fd, line) === line.length, "lineage-unwritable"); bytes += line.length; };
      put({ is: "epoch", epoch: this.#epoch });
      put({ is: "withdrawal", n: 0, fallen: [], ended: [...this.#ended].sort(byText) }); put({ is: "evicted", n: 0 });
      for (const node of this.#nodes.values()) put({ is: "node", node });
      for (const [n, fallen] of [...by].sort(([a], [b]) => a - b)) {
        const told = this.#pending.get(n);
        put({ is: "withdrawal", n, fallen, ended: [], tell: (told ?? []).filter((k) => this.#dead.get(k) !== n) });
        if (!told) put({ is: "evicted", n });
      }
      fsyncSync(fd);
      // Both files contain the withdrawals. Accept both heads until the replacement is durable.
      if (this.#checkpoint) this.#pin(this.#checkpoint.head, this.#chain);
      renameSync(next, path);
      syncDirectory(path);
    } catch (error) { this.#fd = null; closeSync(fd); throw error; }
    finally { closeSync(previous); }
    this.#fd = fd;
    this.#pin(this.#chain);
    this.#bytes = bytes; this.#broken = false;
    return gone.length;
  }
  #remove(key: string): void {
    const node = this.#nodes.get(key) as LineageNode;
    for (const s of node.sources) this.#bySource.get(linked(node.project, s.digest))?.delete(key);
    this.#nodes.delete(key); this.#dead.delete(key);
  }
  get size(): number { return this.#nodes.size; }
}

const decided = (project: string, id: string): string => `${project}\n${id}`;

/** Journals that this process holds. After a restart a container may give out the same process ID again. */
const mine = new Set<string>();
function lock(path: string): void {
  const file = `${path}.lock`;
  for (let tries = 0; ; tries++) try {
    const fd = openSync(file, "wx", 0o600);
    try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); }
    mine.add(path);
    return;
  } catch (error) {
    requireThat((error as { code?: string }).code === "EEXIST" && tries === 0 && !mine.has(path), "lineage-locked");
    let holder = 0;
    try { holder = Number(readFileSync(file, "utf8")); } catch { /* it has just gone */ }
    // An empty one was being written. Only a person can tell whether its writer is gone.
    requireThat(Number.isSafeInteger(holder) && holder > 0 && (holder === process.pid || !alive(holder)), "lineage-locked");
    rmSync(file, { force: true });
  }
}
function unlock(path: string): void { if (mine.delete(path)) rmSync(`${path}.lock`, { force: true }); }
function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: string }).code !== "ESRCH"; } }

function syncDirectory(path: string): void { const d = openSync(dirname(path), "r"); try { fsyncSync(d); } finally { closeSync(d); } }

function readCheckpoint(path: string): Checkpoint | null {
  const bytes = readRegular(path, 1024);
  if (!bytes) return null;
  let mark: Checkpoint | null = null;
  try { mark = JSON.parse(bytes.toString("utf8")) as Checkpoint; } catch { /* refused below */ }
  const hash = (value: unknown): boolean => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  requireThat(mark?.schema === CHECKPOINT_SCHEMA && hash(mark.head) && (mark.next === null || hash(mark.next)), "lineage-checkpoint-invalid");
  return mark;
}

function writeCheckpoint(path: string, mark: Checkpoint): void {
  const staging = mkdtempSync(join(dirname(path), ".lineage-checkpoint-")), temporary = join(staging, "mark");
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, canonicalJson(mark)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
    syncDirectory(path);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}
