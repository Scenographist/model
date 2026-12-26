import assert from "node:assert/strict";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { GitObjectReader, openProduct, parseBindings, parseLock, Refusal, type ProductLock } from "../../src/product/index.ts";
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from "../../src/product/pin.ts";
import { lock, SyntheticRepo } from "./support.ts";

let repo: SyntheticRepo;
let commit: string;
let local: ProductLock;
before(() => {
  repo = new SyntheticRepo();
  commit = repo.commit({ "shared/a.ts": "export const a = 1;\n", "docs/note.md": "note\n" });
  const r = repo.reader(commit);
  local = { ...lock, commit, tree: r.tree, trackedBlobs: 2, interfaces: { "shared/a.ts": r.entry("shared/a.ts")!.blob } };
});
after(() => repo.remove());
const refuses = (code: string, run: () => unknown) => assert.throws(run, (e: unknown) => e instanceof Refusal && e.code === code);

test("reads committed bytes even when the working tree is tampered with", () => {
  repo.write({ "shared/a.ts": "export const a = 666;\n" });
  assert.equal(repo.reader(commit).text("shared/a.ts"), "export const a = 1;\n");
  repo.git("checkout", "-q", "--", ".");
});
test("a caller cannot change the reader's copy of a blob", () => {
  const r = repo.reader(commit);
  r.read("shared/a.ts").fill(0);
  assert.equal(r.text("shared/a.ts"), "export const a = 1;\n");
});
test("refuses refs, short ids, unknown ids, trees and paths that are not repositories", () => {
  for (const id of ["main", "HEAD", commit.slice(0, 12), commit.toUpperCase(), "--all"]) refuses("unpinned-revision", () => repo.reader(id));
  refuses("unknown-commit", () => repo.reader("0".repeat(40)));
  refuses("not-a-commit", () => repo.reader(repo.git("rev-parse", "HEAD^{tree}")));
  refuses("missing-checkout", () => new GitObjectReader("/nonexistent", commit));
});
test("refuses missing paths, symlinks and non-UTF-8 text", () => {
  const r = repo.reader(commit);
  refuses("missing-path", () => r.read("shared/none.ts"));
  refuses("missing-path", () => r.read("../outside"));
  const odd = new SyntheticRepo();
  try {
    symlinkSync("/etc/hostname", join(odd.dir, "link"));
    writeFileSync(join(odd.dir, "latin1.txt"), Buffer.from([0xe9, 0x0a]));
    const o = odd.reader(odd.commit({ "ok.txt": "ok\n" }));
    refuses("not-a-file", () => o.read("link"));
    refuses("not-utf8", () => o.text("latin1.txt"));
  } finally { odd.remove(); }
});
test("a missing blob is a refusal, not a partial read", () => {
  const broken = new SyntheticRepo();
  try {
    const sha = broken.commit({ "a.txt": "gone\n" });
    const blob = broken.git("rev-parse", `${sha}:a.txt`);
    rmSync(join(broken.dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    refuses("missing-object", () => new GitObjectReader(broken.dir, sha).read("a.txt"));
  } finally { broken.remove(); }
});
test("opens a clean checkout at the lock and refuses every mismatch", () => {
  assert.equal(openProduct(repo.dir, local).commit, commit);
  repo.write({ "shared/a.ts": "export const a = 2;\n" });
  refuses("dirty-checkout", () => openProduct(repo.dir, local));
  repo.git("checkout", "-q", "--", ".");
  writeFileSync(join(repo.dir, "untracked.txt"), "x");
  refuses("dirty-checkout", () => openProduct(repo.dir, local));
  rmSync(join(repo.dir, "untracked.txt"));
  refuses("tree-mismatch", () => openProduct(repo.dir, { ...local, tree: "0".repeat(40) }));
  refuses("inventory-mismatch", () => openProduct(repo.dir, { ...local, trackedBlobs: 3 }));
  refuses("interface-mismatch", () => openProduct(repo.dir, { ...local, interfaces: { "shared/a.ts": "0".repeat(40) } }));
  repo.commit({ "docs/note.md": "later\n" });
  refuses("revision-mismatch", () => openProduct(repo.dir, local));
  repo.git("reset", "-q", "--hard", commit);
  repo.git("remote", "add", "origin", "https://github.com/someone/else.git");
  refuses("wrong-repository", () => openProduct(repo.dir, local));
  repo.git("remote", "set-url", "origin", "https://github.com/Scenographist/scenographist");
  assert.equal(openProduct(repo.dir, local).commit, commit);
});
test("the lock file is closed", () => {
  assert.deepEqual(parseLock(structuredClone(lock)), lock);
  for (const bad of [null, [], { ...lock, extra: 1 }, { ...lock, commit: "main" }, { ...lock, trackedBlobs: 0 }, { ...lock, interfaces: {} }, { ...lock, repository: { id: 1 } }, { ...lock, contract: "v2" }])
    refuses("invalid-lock", () => parseLock(bad));
});
test("bindings are declared or example, never observed, and unread lines are listed", () => {
  const text = '[[d1_databases]]\nbinding = "DB" # main\n[env.preview.vars]\nA = "x # y"\n[surprise]\nb = 1\nnot toml\n';
  const { bindings, unread } = parseBindings("wrangler.toml", text);
  assert.deepEqual(bindings.map((b) => [b.environment, b.kind, b.name, b.status]), [["top-level", "d1_databases", "DB", "declared"], ["preview", "vars", "vars", "declared"]]);
  assert.equal(bindings[1]!.fields.A, "x # y");
  assert.deepEqual(unread.map((u) => u.line), [7, 5]);
  assert.equal(parseBindings("deployment/x.example.toml", text).bindings[0]!.status, "example");
});
test("the lock and the workspace pin name one revision", () => {
  assert.equal(lock.commit, PRODUCT_SHA);
  assert.equal(lock.repository.fullName, PRODUCT_REPOSITORY);
  // The number stays when a repository is renamed. Git objects do not hold it, so a clone cannot prove it.
  assert.equal(lock.repository.id, 1137554692);
});
