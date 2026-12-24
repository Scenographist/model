/**
 * The product lock: which revision this workspace may read.
 *
 * Nothing in this module writes the lock. A move to a new revision is a
 * proposal for a person to review and commit.
 */
import { readFileSync } from "node:fs";
import { Refusal } from "./errors.ts";
import { GitObjectReader, runGit } from "./git-objects.ts";

export const LOCK_CONTRACT = "scenographist-model.product-lock/v1";
export interface ProductLock {
  readonly contract: typeof LOCK_CONTRACT;
  readonly repository: { readonly id: number; readonly fullName: string };
  readonly commit: string;
  readonly tree: string;
  readonly trackedBlobs: number;
  /** Blob ids of the interfaces the model depends on. */
  readonly interfaces: Readonly<Record<string, string>>;
}
/** Interfaces whose content this workspace binds to. */
export const LOCKED_INTERFACES = [
  "client/src/lib/scene-history.ts", "package-lock.json", "scripts/intelligence/engineering-graph.ts",
  "scripts/intelligence/repo-graph.ts", "shared/registrations.ts", "shared/scene.ts", "shared/units.ts",
  "worker/durable/SceneGraph.ts", "wrangler.toml",
] as const;

const HEX40 = /^[0-9a-f]{40}$/;
export function parseLock(value: unknown): ProductLock {
  const fail = (why: string): never => { throw new Refusal("invalid-lock", why); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("the lock is not an object");
  const v = value as Record<string, unknown>;
  const keys = ["commit", "contract", "interfaces", "repository", "trackedBlobs", "tree"];
  if (Object.keys(v).sort().join() !== keys.join()) return fail(`expected exactly ${keys.join(", ")}`);
  if (v.contract !== LOCK_CONTRACT) return fail(`expected ${LOCK_CONTRACT}`);
  for (const k of ["commit", "tree"]) if (typeof v[k] !== "string" || !HEX40.test(v[k])) return fail(`${k} must be a full object id`);
  if (!Number.isSafeInteger(v.trackedBlobs) || (v.trackedBlobs as number) < 1) return fail("trackedBlobs must be a positive integer");
  const repo = v.repository as Record<string, unknown> | null;
  if (!repo || typeof repo !== "object" || Object.keys(repo).sort().join() !== "fullName,id" || !Number.isSafeInteger(repo.id) || typeof repo.fullName !== "string")
    return fail("repository needs id and fullName");
  const files = v.interfaces as Record<string, unknown> | null;
  if (!files || typeof files !== "object" || Array.isArray(files) || !Object.keys(files).length) return fail("interfaces must list blob ids");
  for (const [path, blob] of Object.entries(files)) if (typeof blob !== "string" || !HEX40.test(blob)) return fail(`${path} needs a full blob id`);
  return value as ProductLock;
}
export const readLock = (path: string | URL): ProductLock => parseLock(JSON.parse(readFileSync(path, "utf8")));

/** The lock a reviewer would commit to accept `commit`. Returned, never written. */
export function proposeLock(repo: string, commit: string, repository: ProductLock["repository"]): ProductLock {
  const reader = new GitObjectReader(repo, commit);
  const interfaces: Record<string, string> = {};
  for (const path of LOCKED_INTERFACES) {
    const entry = reader.entry(path);
    if (!entry) throw new Refusal("missing-interface", `${path} does not exist at ${commit}`, { path });
    interfaces[path] = entry.blob;
  }
  return { contract: LOCK_CONTRACT, repository, commit, tree: reader.tree, trackedBlobs: reader.entries.filter((e) => e.type === "blob").length, interfaces };
}

/**
 * Open the product at the locked revision. A checkout with local changes, a
 * different HEAD or a different origin is refused, even though only Git
 * objects are read: it means the person is looking at other source than the
 * answers will describe. A bare repository has no working tree to disagree.
 */
export function openProduct(repo: string, lock: ProductLock): GitObjectReader {
  const reader = new GitObjectReader(repo, lock.commit);
  if (reader.tree !== lock.tree) throw new Refusal("tree-mismatch", `the lock names tree ${lock.tree}, the commit has ${reader.tree}`);
  const blobs = reader.entries.filter((e) => e.type === "blob").length;
  if (blobs !== lock.trackedBlobs) throw new Refusal("inventory-mismatch", `the lock counts ${lock.trackedBlobs} blobs, the tree has ${blobs}`);
  for (const [path, blob] of Object.entries(lock.interfaces))
    if (reader.entry(path)?.blob !== blob) throw new Refusal("interface-mismatch", `${path} differs from the lock`, { path });
  let origin = "";
  try {
    origin = runGit(repo, ["config", "--get", "remote.origin.url"]).toString().trim();
  } catch { /* A repository without an origin is identified by its objects alone. */ }
  if (origin && !origin.replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase().endsWith(`/${lock.repository.fullName.toLowerCase()}`) && !/^(\/|\.|file:)/.test(origin))
    throw new Refusal("wrong-repository", `origin is not ${lock.repository.fullName}`);
  if (runGit(repo, ["rev-parse", "--is-bare-repository"]).toString().trim() !== "true") {
    const head = runGit(repo, ["rev-parse", "HEAD"]).toString().trim();
    if (head !== lock.commit) throw new Refusal("revision-mismatch", `the checkout is at ${head}, the lock names ${lock.commit}`, { head, locked: lock.commit });
    const dirty = runGit(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).toString("utf8").split("\0").filter(Boolean);
    if (dirty.length) throw new Refusal("dirty-checkout", `the checkout has ${dirty.length} uncommitted change${dirty.length === 1 ? "" : "s"}`, { count: dirty.length });
  }
  return reader;
}
