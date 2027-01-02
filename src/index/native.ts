/**
 * The control side of the native index (`native/crates/sceno-index`, #228).
 *
 * The TypeScript compiler stays the source for TypeScript and JavaScript. This
 * adds Python, SQL, Rust, shaders, C++ and configuration. The process gets the
 * bytes of files that policy allowed and nothing else: no path to open, no
 * environment and no arguments. It is asked again in full after every new epoch.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve as absolute } from "node:path";
import type { GitObjectReader, TreeEntry } from "../product/index.ts";
import { Refusal } from "../product/index.ts";
import { headerOf, MAX_RECORD_TEXT, noteAbove, type RetrievalSymbol } from "./retrieval-records.ts";
import { foundIn, SCRIPT } from "./script-texts.ts";
import type { SourceSpan } from "./index.ts";

export const NATIVE_CONTRACT = "scenographist-model.native-index/v1";
/** The crate has the same limit and checks it again. */
export const MAX_NATIVE_SOURCE_BYTES = 1024 * 1024;
const MAX_REPLY = 64 * 1024 * 1024, PAGE = 5_000;
const EXTENSION = /\/?[^/]+\.(?:pyi?|rs|sql|wgsl|wesl|glsl|vert|frag|comp|geom|tesc|tese|c|h|cc|cpp|cxx|hpp|hh|json|toml|ya?ml)$/;

/** Eligible tracked inputs, including files whose size will be recorded as too large. */
export function nativeSourceFiles(entries: readonly TreeEntry[], scripts = false): TreeEntry[] {
  return entries.filter((e) => e.type === "blob" && e.mode !== "120000" && (EXTENSION.test(e.path) || (scripts && SCRIPT.test(e.path))));
}

export interface NativeSymbol {
  /** The same at every commit while path, language, name, kind and order stay the same. */
  readonly id: string; readonly name: string; readonly kind: string; readonly language: string; readonly path: string; readonly blob: string;
  readonly startLine: number; readonly endLine: number; readonly nameLine: number; readonly startByte: number; readonly endByte: number;
  readonly digest: string;
  /** The grammar found an error inside it. */
  readonly partial: boolean;
  /** Removed by a later migration. Null where files are not run in order, or where one of them could not be read to its end. */
  readonly dropped: boolean | null;
  readonly renamedTo: string | null;
  /** The statement that gave it that name. The declaration itself stays where the table was created. */
  readonly renamedAt: { readonly path: string; readonly line: number } | null;
}
export interface NativeReference { readonly path: string; readonly blob: string; readonly line: number; readonly kind: string; readonly within: string | null }
/** Read from the text of test files. Nothing says that a test ran. */
export interface NativeTests {
  /** Test files that name the declaration itself. */
  readonly names: readonly NativeReference[];
  /** Test files that import its whole file and do not say which part they use. */
  readonly modules: readonly NativeReference[];
  readonly truncated: boolean; readonly complete: false;
}
export interface NativeRelation {
  /** SQL: `column-of`, `references`, `index-on`, `trigger-on`, `reads`, `writes`, `alters`, `renames`, `drops`. Python: `import`, `import-all`, `call`, `inherits`. Strings in any language: `reads`, `writes`, `path`, `starts`. */
  readonly kind: string; readonly line: number; readonly module: string | null; readonly name: string | null; readonly within: string | null;
  /** `unknown` is also the answer for a target that this caller may not read. */
  readonly status: "resolved" | "ambiguous" | "unknown"; readonly path: string | null; readonly symbol: string | null;
}
export interface NativeCallSite {
  /** Null represents a module-level caller or an unresolved callee. */
  readonly caller: string | null; readonly callee: string | null;
  readonly status: NativeRelation["status"]; readonly source: SourceSpan;
}
export interface NativeCallGraph {
  readonly root: NativeSymbol; readonly direction: "callers" | "callees";
  readonly sites: readonly NativeCallSite[];
  /** A query budget or a native page limit prevented further traversal. */
  readonly truncated: boolean;
  /** The structural parser does not resolve all calls. */
  readonly complete: false;
}
export interface LanguageTally { readonly files: number; readonly symbols: number; readonly relations: number; readonly unboundCalls: number; /** Strings that begin as a query and can't be read, or whose table is put in while the program runs. */ readonly unreadQueries: number; readonly states: Readonly<Record<string, number>>; readonly notComplete: readonly { readonly path: string; readonly state: string; readonly errorLines: readonly number[] }[] }
export interface NativeBuild { /** SHA-256 of the program that ran. */ readonly sha256: string; readonly parsers: Readonly<Record<string, string>> }
/** JSON.stringify writes a lone surrogate as an escape, and nothing else that begins with `\ud8` to `\udf`. */
const HALF = /(?<!\\)(?:\\\\)*\\ud[89a-f][0-9a-f]{2}/;
/** What the program reads as a count. Anything else would stop it. */
export function count(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Refusal("invalid-limit", "a limit or line is no whole number");
  return value;
}
type Reply = { ok: true; [key: string]: unknown } | { ok: false; code: string };

/** One running program. Requests go one after the other. After any failure of the channel it is dead and every request refuses. */
export class NativeIndexProcess {
  readonly #child: ChildProcess;
  readonly #sha256: string;
  readonly #timeoutMs: number;
  #parsers: Readonly<Record<string, string>> = {};
  #dead: string | null = null;
  #chunks: Buffer[] = [];
  #size = 0;
  #waiting: { resolve(r: Reply): void; reject(e: Error): void; timer: NodeJS.Timeout } | null = null;
  #last: Promise<unknown> = Promise.resolve();

  private constructor(child: ChildProcess, sha256: string, timeoutMs: number) {
    this.#child = child; this.#sha256 = sha256; this.#timeoutMs = timeoutMs;
    child.on("error", () => this.#stop("native-unavailable"));
    child.on("close", () => this.#stop("native-stopped"));
    child.stdin?.on("error", () => this.#stop("native-stopped"));
    child.stdout?.on("data", (b: Buffer) => this.#read(b));
  }
  /** `sha256` is what the program has to be, if the caller knows it. */
  static async start(binary: string, { sha256, timeoutMs = 60_000, contract = NATIVE_CONTRACT }: { sha256?: string; timeoutMs?: number; contract?: string } = {}): Promise<NativeIndexProcess> {
    // It runs from `/`, so a relative path would name another file than the one that was hashed.
    binary = absolute(binary);
    let actual: string;
    try { actual = createHash("sha256").update(readFileSync(binary)).digest("hex"); } catch { throw new Refusal("native-unavailable", "the native index is not built here"); }
    if (sha256 !== undefined && sha256 !== actual) throw new Refusal("native-build-mismatch", "this is another build of the native index");
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"], cwd: "/", env: {} });
    const made = new NativeIndexProcess(child, actual, timeoutMs);
    try {
      const hello = await made.ask({ op: "hello" });
      if (hello["contract"] !== contract) throw new Refusal("native-contract", "the native index speaks another contract");
      made.#parsers = hello["parsers"] as Record<string, string>;
    } catch (error) { made.close(); throw error; } // Otherwise the program would stay behind.
    return made;
  }
  get build(): NativeBuild { return { sha256: this.#sha256, parsers: this.#parsers }; }

  #stop(code: string): void {
    this.#dead ??= code;
    // Without a number, kill would reach our own process group.
    if (this.#child.pid !== undefined) this.#child.kill("SIGKILL");
    const waiting = this.#waiting;
    this.#waiting = null;
    if (waiting) { clearTimeout(waiting.timer); waiting.reject(new Refusal(this.#dead, "the native index gave no answer")); }
  }
  #read(bytes: Buffer): void {
    const end = bytes.indexOf(10);
    this.#size += bytes.length;
    if (!this.#waiting || this.#size > MAX_REPLY || (end >= 0 && end !== bytes.length - 1)) return this.#stop("native-protocol");
    this.#chunks.push(bytes);
    if (end < 0) return;
    const text = Buffer.concat(this.#chunks).toString("utf8"), { resolve, timer } = this.#waiting;
    this.#chunks = []; this.#size = 0;
    let reply: Reply;
    try { reply = JSON.parse(text) as Reply; } catch { return this.#stop("native-protocol"); }
    this.#waiting = null;
    clearTimeout(timer);
    resolve(reply);
  }
  /** The answer, or a refusal with the program's own code. */
  ask(request: Readonly<Record<string, unknown>>, bytes?: Uint8Array): Promise<Record<string, unknown>> {
    // The program stops at a line it can't read, for everybody. So half a character is refused here, and only for whoever sent it.
    const line = JSON.stringify(request);
    if (HALF.test(line)) return Promise.reject(new Refusal("invalid-text", "a text holds half a character"));
    const run = async (): Promise<Record<string, unknown>> => {
      const reply = await new Promise<Reply>((resolve, reject) => {
        if (this.#dead) return reject(new Refusal(this.#dead, "the native index is not running"));
        this.#waiting = { resolve, reject, timer: setTimeout(() => this.#stop("native-timeout"), this.#timeoutMs) };
        this.#child.stdin?.write(`${line}\n`);
        if (bytes) this.#child.stdin?.write(bytes);
      });
      if (reply?.ok !== true) {
        // An answer that says neither yes nor why not comes from something else.
        const code = (reply as { code?: unknown } | null)?.code;
        if (typeof code !== "string") { this.#stop("native-protocol"); throw new Refusal("native-protocol", "the native index gave no readable answer"); }
        throw new Refusal(code, "the native index refused the request");
      }
      return reply;
    };
    const next = this.#last.then(run, run);
    this.#last = next.catch(() => {});
    return next;
  }
  close(): void { this.#stop("native-closed"); }
}

export interface NativeScope {
  readonly project: string; readonly principal: string;
  /** Rights as they are now. It is read again after every answer. */
  epoch(): number;
  /** Current file policy, checked during admission and again before giving out results. */
  allowed(file: { readonly path: string; readonly blob: string }): boolean;
}
type AdmittedFile = Pick<TreeEntry, "path" | "blob">;

function permitted(scope: NativeScope, file: AdmittedFile): boolean {
  try { return scope.allowed({ path: file.path, blob: file.blob }) === true; }
  catch { return false; }
}

function graphLimit(value: number, max: number): number {
  if (count(value) === 0 || value > max) throw new Refusal("invalid-limit", `a call graph limit must be between 1 and ${max}`);
  return value;
}

function checkLines(start: number, end: number, length: number): void {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > length) {
    throw new Refusal("unknown-span", "the lines are outside the source file");
  }
}

let scopes = 0;

/** The files one principal may read at one commit, and questions about exactly those. */
export class NativeIndex {
  readonly commit: string;
  readonly #process: NativeIndexProcess; readonly #reader: GitObjectReader; readonly #scope: NativeScope; readonly #claim: Record<string, unknown>;
  readonly #files: ReadonlyMap<string, AdmittedFile>;
  readonly #languages: Readonly<Record<string, LanguageTally>>;
  readonly #sent: number;
  #withdrawn = false;
  private constructor(process: NativeIndexProcess, reader: GitObjectReader, scope: NativeScope, claim: Record<string, unknown>, files: readonly AdmittedFile[], languages: Record<string, LanguageTally>, sent: number) {
    this.#process = process; this.#reader = reader; this.#scope = scope; this.#claim = claim; this.commit = reader.commit;
    this.#files = new Map(files.map((file) => [file.path, file])); this.#languages = languages; this.#sent = sent;
  }

  /** `scripts` adds TypeScript and JavaScript, only for the queries and paths in their strings. No declaration comes from there. */
  static async open(process: NativeIndexProcess, reader: GitObjectReader, scope: NativeScope, { scripts = false }: { scripts?: boolean } = {}): Promise<NativeIndex> {
    const epoch = scope.epoch(), { project, principal } = scope;
    const files = nativeSourceFiles(reader.entries, scripts).filter((file) => permitted(scope, file));
    const entries = files.map(({ path, blob }) => ({ path, blob }));
    const check = (files: readonly AdmittedFile[]) => {
      if (project !== scope.project || principal !== scope.principal ||
          epoch !== scope.epoch() || files.some((file) => !permitted(scope, file))) {
        throw new Refusal("access-withdrawn", "rights changed while opening the index");
      }
    };
    check(entries);
    const { need } = await process.ask({ op: "need", project, epoch, files: entries }) as { need: number[] };
    check(entries);
    const wanted = need.map((i) => files[i]!), small = wanted.filter((f) => (f.bytes ?? 0) <= MAX_NATIVE_SOURCE_BYTES);
    reader.prefetch(small.map((f) => f.path));
    for (const f of wanted) {
      check([f]);
      const head = { project, epoch, path: f.path, blob: f.blob };
      if ((f.bytes ?? 0) > MAX_NATIVE_SOURCE_BYTES) { await process.ask({ op: "skip", ...head, size: f.bytes }); continue; }
      const bytes = reader.read(f.path);
      if (SCRIPT.test(f.path)) await process.ask({ op: "put-found", ...head, ...foundIn(f.path, bytes), bytes: bytes.length }, bytes);
      else await process.ask({ op: "put", ...head, bytes: bytes.length }, bytes);
    }
    check(entries);
    const claim = { scope: `s${++scopes}`, project, principal, commit: reader.commit, epoch };
    const { languages } = await process.ask({ op: "open", claim, files: entries }) as { languages: Record<string, LanguageTally> };
    const index = new NativeIndex(process, reader, scope, claim, entries, languages, wanted.length);
    index.#still();
    return index;
  }

  /** An answer that was made under rights that no longer hold is thrown away. */
  #still(files: Iterable<AdmittedFile> = this.#files.values()): void {
    if (!this.#withdrawn) {
      const { project, principal } = this.#scope;
      if (project === this.#claim["project"] && principal === this.#claim["principal"] && this.#scope.epoch() === this.#claim["epoch"]) {
        let allowed = true;
        for (const file of files) if (!permitted(this.#scope, file)) { allowed = false; break; }
        if (allowed) return;
      }
      this.#withdrawn = true;
      void this.close();
    }
    throw new Refusal("access-withdrawn", "rights changed; open the index again");
  }
  get languages(): Readonly<Record<string, LanguageTally>> { this.#still(); return this.#languages; }
  /** Files that were parsed for this index. The others were already known. */
  get sent(): number { this.#still(); return this.#sent; }

  #source(path: string, blob?: string): AdmittedFile {
    const file = this.#files.get(path);
    this.#still(file ? [file] : []);
    if (!file) throw new Refusal("unknown-path", "the source is outside the index");
    if (blob !== undefined && blob !== file.blob) throw new Refusal("blob-mismatch", "the source is of another version of its file");
    return file;
  }
  #lines(path: string): string[] {
    const lines = this.#reader.text(path).split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return lines;
  }
  async #ask<T>(request: Record<string, unknown>): Promise<T> {
    this.#still();
    try { return await this.#process.ask({ ...request, claim: this.#claim }) as T; }
    finally { this.#still(); }
  }

  /** An exact name, whole or its last part. All of them are given; none is picked. */
  async lookup(name: string, { path, kind, limit = 50 }: { path?: string; kind?: string; limit?: number } = {}): Promise<{ symbols: readonly NativeSymbol[]; truncated: boolean }> {
    return this.#ask({ op: "lookup", name, limit: count(limit), ...(path === undefined ? {} : { path }), ...(kind === undefined ? {} : { kind }) });
  }
  async symbols(): Promise<NativeSymbol[]> {
    const out: NativeSymbol[] = [];
    for (let from: number | null = 0; from !== null;) {
      const page: { symbols: NativeSymbol[]; next: number | null } = await this.#ask({ op: "list", from, limit: PAGE });
      for (const s of page.symbols) out.push(s);
      from = page.next;
    }
    return out;
  }
  async at(path: string, line: number): Promise<NativeSymbol | null> { return (await this.#ask<{ symbol: NativeSymbol | null }>({ op: "at", path, line: count(line) })).symbol; }
  /**
   * Where the syntax itself names this declaration. Never complete: a call through a
   * variable, a method of an unknown object or a string is not in it.
   */
  async references(id: string, limit = 500): Promise<{ references: readonly NativeReference[]; truncated: boolean; complete: false }> {
    return { ...await this.#ask<{ references: NativeReference[]; truncated: boolean }>({ op: "references", id, limit: count(limit) }), complete: false };
  }
  /** What test files say about a declaration, by the names that test runners look for. For TypeScript declarations `SymbolIndex.tests` answers this. */
  async tests(id: string, limit = 500): Promise<NativeTests> {
    const { names, modules, truncated } = await this.#ask<Omit<NativeTests, "complete">>({ op: "tests", id, limit: count(limit) });
    return { names, modules, truncated, complete: false };
  }
  async relations(path: string, limit = PAGE): Promise<{ relations: readonly NativeRelation[]; truncated: boolean }> { return this.#ask({ op: "outgoing", path, limit: count(limit) }); }

  /** Follow Python calls by native symbol ID. Each hop retains the line containing the call. */
  async callGraph(name: string, {
    commit, direction, path, depth = 1, nodes = 64, sites = 128,
  }: { commit: string; direction: NativeCallGraph["direction"]; path?: string; depth?: number; nodes?: number; sites?: number }): Promise<NativeCallGraph> {
    this.#still();
    if (commit !== this.commit) throw new Refusal("stale-revision", "the call graph belongs to another revision");
    if (direction !== "callers" && direction !== "callees") throw new Refusal("invalid-direction", "choose callers or callees");
    graphLimit(depth, 10); graphLimit(nodes, 128); graphLimit(sites, 512);

    const { symbols, truncated: extra } = await this.lookup(name, { ...(path === undefined ? {} : { path }), limit: 2 });
    const [root] = symbols;
    if (!root) throw new Refusal("unknown-symbol", "no declaration has this name");
    if (extra || symbols.length !== 1) throw new Refusal("ambiguous-symbol", "more than one declaration has this name");
    if (root.language !== "python") throw new Refusal("unsupported-language", "native call traversal is available for Python");

    const queue = [{ id: root.id, path: root.path, depth: 0 }], visited = new Set([root.id]);
    const results: NativeCallSite[] = [], emitted = new Set<string>(), lineCounts = new Map<string, number>();
    let truncated = false;
    traverse: for (const symbol of queue) {
      const incoming = direction === "callers" ? await this.references(symbol.id) : null;
      const outgoing = incoming ? null : await this.relations(symbol.path);
      truncated ||= incoming?.truncated ?? outgoing?.truncated ?? false;
      const calls = incoming
        ? incoming.references.filter((ref) => ref.kind === "call").map((ref) => ({
          caller: ref.within, callee: symbol.id, status: "resolved" as const, path: ref.path, blob: ref.blob, line: ref.line, nextPath: ref.path,
        }))
        : outgoing!.relations.filter((ref) => ref.kind === "call" && ref.within === symbol.id).map((ref) => ({
          caller: symbol.id, callee: ref.symbol, status: ref.status, path: symbol.path, blob: undefined, line: ref.line, nextPath: ref.path,
        }));
      for (const { caller, callee, status, path, blob, line, nextPath } of calls) {
        const key = JSON.stringify([caller, callee, status, path, line]);
        if (emitted.has(key)) continue;
        if (results.length === sites) { truncated = true; break traverse; }
        const file = this.#source(path, blob);
        const source = { commit, path, blob: file.blob, startLine: line, endLine: line };
        let lineCount = lineCounts.get(path);
        if (lineCount === undefined) { lineCount = this.#lines(path).length; lineCounts.set(path, lineCount); }
        checkLines(line, line, lineCount);
        emitted.add(key);
        results.push({ caller, callee, status, source });
        const nextId = incoming ? caller : callee;
        if (nextId && nextPath && !visited.has(nextId) && symbol.depth + 1 < depth) {
          if (queue.length === nodes) { truncated = true; continue; }
          visited.add(nextId);
          queue.push({ id: nextId, path: nextPath, depth: symbol.depth + 1 });
        }
      }
    }
    this.#still();
    return { root, direction, sites: results, truncated, complete: false };
  }

  /** Whose rights and whose files these are. */
  get of(): { readonly project: string; readonly principal: string; readonly commit: string } { return { project: this.#scope.project, principal: this.#scope.principal, commit: this.commit }; }
  spanOf(s: NativeSymbol): SourceSpan {
    this.#source(s.path, s.blob);
    return { commit: this.commit, path: s.path, blob: s.blob, startLine: s.startLine, endLine: s.endLine };
  }
  /** Resolve a line citation against the authorized Git object. */
  quote(span: SourceSpan): string {
    this.#still([]);
    if (span.commit !== this.commit) throw new Refusal("stale-revision", "the span is of another revision");
    this.#source(span.path, span.blob);
    const lines = this.#lines(span.path);
    checkLines(span.startLine, span.endLine, lines.length);
    return lines.slice(span.startLine - 1, span.endLine).join("\n");
  }
  /** The text of a declaration, read from Git and compared with the digest that the native side gave. */
  textOf(s: NativeSymbol): string {
    this.#source(s.path, s.blob);
    const bytes = this.#reader.read(s.path).subarray(s.startByte, s.endByte);
    if (createHash("sha256").update(bytes).digest("hex") !== s.digest) throw new Refusal("quote-mismatch", "the declaration is not at its place");
    return bytes.toString("utf8");
  }
  async close(): Promise<void> { await this.#process.ask({ op: "close", scope: this.#claim["scope"] }).catch(() => {}); }

  /**
   * Declarations for the retrieval corpus. Configuration keys are left out, and so is
   * what a later migration removed. A record is whole lines, as every citation is.
   */
  async records(include: (path: string) => boolean = () => true): Promise<{ records: RetrievalSymbol[]; omitted: { key: string; reason: string }[] }> {
    const records: RetrievalSymbol[] = [], omitted: { key: string; reason: string }[] = [], files = new Map<string, readonly string[]>();
    for (const s of await this.symbols()) {
      if (!include(s.path) || s.kind === "key" || s.kind === "table" && s.language === "toml") continue;
      this.#source(s.path, s.blob);
      const key = `${s.path}#${s.name}`;
      if (s.dropped) { omitted.push({ key, reason: "removed by a later migration" }); continue; }
      let lines = files.get(s.path);
      if (!lines) files.set(s.path, lines = this.#lines(s.path));
      const text = lines.slice(s.startLine - 1, s.endLine).join("\n");
      if (!text.trim() || text.length > MAX_RECORD_TEXT) { omitted.push({ key, reason: `longer than ${MAX_RECORD_TEXT} characters` }); continue; }
      records.push({ symbol: s.renamedTo ?? s.name, kind: s.kind, signature: (lines[s.nameLine - 1] ?? "").trim().slice(0, 200), path: s.path, startLine: s.startLine, endLine: s.endLine, blob: s.blob, commit: this.commit, text, stale: false,
        note: noteAbove(lines, s.startLine, s.path), header: headerOf(lines, s.path) });
    }
    this.#still();
    return { records, omitted };
  }
}

/** One corpus from both sides: the compiler's records for TypeScript and JavaScript, the native ones for the rest. */
export function mergeRecords(compiler: readonly RetrievalSymbol[], native: readonly RetrievalSymbol[]): RetrievalSymbol[] {
  const own = new Set(native.map((r) => r.path));
  if (native.some((r) => /\.[cm]?[jt]sx?$/.test(r.path))) throw new Refusal("two-sources", "TypeScript is read by its compiler only");
  return [...compiler.filter((r) => !own.has(r.path)), ...native];
}
