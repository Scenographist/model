/**
 * Immutable reader over a product repository's Git object store.
 *
 * It takes full commit ids only, re-hashes every blob it returns, and never
 * opens a working-tree file. Lazy fetches, replacement objects, hooks and
 * remote protocols are off, so a missing object is a refusal and not a
 * network request.
 */
import { createHash } from "node:crypto";
import { Refusal } from "./errors.ts";
import { git } from "./git.ts";

const SHA = /^[0-9a-f]{40}$/;
export interface TreeEntry { readonly path: string; readonly mode: string; readonly type: string; readonly blob: string; readonly bytes: number | null }

/** Runs git through the workspace's hardened wrapper and refuses a failed command. */
export function runGit(repo: string, args: readonly string[], input?: string): Buffer {
  const { status, stdout, stderr } = git(repo, ["-c", "core.quotepath=off", ...args], { maxBytes: 1 << 30, ...(input === undefined ? {} : { input }) });
  if (status !== 0) throw new Refusal("git-failed", stderr.trim().split("\n")[0] || `git ${args[0]} failed`);
  return stdout;
}

export class GitObjectReader {
  readonly repo: string;
  readonly commit: string;
  readonly tree: string;
  readonly entries: readonly TreeEntry[];
  readonly #byPath: ReadonlyMap<string, TreeEntry>;
  readonly #cache = new Map<string, Buffer>();

  constructor(repo: string, commit: string) {
    if (!SHA.test(commit)) throw new Refusal("unpinned-revision", `expected a full 40-hex commit id, got ${JSON.stringify(commit)}`);
    let type: string;
    try {
      runGit(repo, ["rev-parse", "--git-dir"]);
    } catch {
      throw new Refusal("missing-checkout", "the product path is not a Git repository");
    }
    try {
      type = runGit(repo, ["cat-file", "-t", commit]).toString().trim();
    } catch {
      throw new Refusal("unknown-commit", `${commit} is not in this repository`);
    }
    if (type !== "commit") throw new Refusal("not-a-commit", `${commit} is a ${type}`);
    this.repo = repo;
    this.commit = commit;
    this.tree = runGit(repo, ["rev-parse", `${commit}^{tree}`]).toString().trim();
    let listing: string;
    try {
      listing = runGit(repo, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit]).toString("utf8");
    } catch {
      throw new Refusal("missing-object", `the tree of ${commit} is incomplete in this repository`);
    }
    this.entries = Object.freeze(listing.split("\0").filter(Boolean).map((line): TreeEntry => {
      const tab = line.indexOf("\t");
      const [mode, type, blob, size] = line.slice(0, tab).split(/\s+/) as [string, string, string, string];
      return Object.freeze({ path: line.slice(tab + 1), mode, type, blob, bytes: size === "-" ? null : Number(size) });
    }));
    this.#byPath = new Map(this.entries.map((e) => [e.path, e]));
  }

  entry(path: string): TreeEntry | undefined {
    return this.#byPath.get(path);
  }
  has(path: string): boolean {
    return this.#byPath.has(path);
  }

  /** Bytes of a regular tracked file. The Git object id is recomputed before the bytes are returned. */
  read(path: string): Buffer {
    this.prefetch([path]);
    return Buffer.from(this.#cache.get(this.#regular(path).blob)!);
  }
  text(path: string): string {
    const bytes = this.read(path);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Refusal("not-utf8", `${path} is not UTF-8 text`, { path });
    }
  }

  /** Load several blobs through one Git process. */
  prefetch(paths: Iterable<string>): void {
    const wanted = new Map<string, string>();
    for (const path of paths) {
      const { blob } = this.#regular(path);
      if (!this.#cache.has(blob)) wanted.set(blob, path);
    }
    if (!wanted.size) return;
    const out = runGit(this.repo, ["cat-file", "--batch"], [...wanted.keys()].join("\n") + "\n");
    let at = 0;
    for (const [blob, path] of wanted) {
      const nl = out.indexOf(10, at);
      const [id, kind, size] = out.subarray(at, nl).toString().split(" ");
      if (id !== blob || kind !== "blob") throw new Refusal("missing-object", `blob ${blob} for ${path} is not in this repository`, { path, blob });
      const bytes = out.subarray(nl + 1, nl + 1 + Number(size));
      const actual = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      if (actual !== blob) throw new Refusal("corrupt-object", `blob for ${path} hashes to ${actual}, expected ${blob}`, { path, blob });
      this.#cache.set(blob, Buffer.from(bytes));
      at = nl + 1 + Number(size) + 1;
    }
  }

  #regular(path: string): TreeEntry {
    const entry = this.#byPath.get(path);
    if (!entry) throw new Refusal("missing-path", `${path} is not tracked at ${this.commit}`, { path });
    if (entry.type !== "blob" || entry.mode === "120000") throw new Refusal("not-a-file", `${path} is not a regular file`, { path });
    return entry;
  }
}
