import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourceHistory } from "../../src/index/history.ts";
import { GitObjectReader } from "../../src/product/index.ts";
import { SyntheticRepo } from "../product/support.ts";

const allowed = { epoch: () => 1, mayRead: () => true };
const refusal = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test("first-parent history records exact file versions, removals and repeated paths", (t) => {
  const repo = new SyntheticRepo(), path = "src/scene.py";
  t.after(() => repo.remove());
  const created = repo.commit({ [path]: "def layout(): return 1\n" });
  const edited = repo.commit({ [path]: "def layout(): return 2\n" });
  const unrelated = repo.commit({ "docs/decisions/layout.md": "# Layout constraints\n" });
  const removed = repo.commit({ [path]: null, "src/renamed.py": "def layout(): return 2\n" });
  const restored = repo.commit({ [path]: "def layout(): return 1\n" });
  const reader = repo.reader(restored), first = { mode: "100644", blob: repo.git("rev-parse", `${created}:${path}`) };
  const second = { mode: "100644", blob: repo.git("rev-parse", `${edited}:${path}`) };
  const result = sourceHistory(reader, allowed, { commit: restored, path });
  assert.deepEqual(result, { commit: restored, path, comparisons: 5, complete: true, changes: [
    { commit: restored, parent: removed, before: null, after: first },
    { commit: removed, parent: unrelated, before: second, after: null },
    { commit: edited, parent: created, before: first, after: second },
    { commit: created, parent: null, before: null, after: first },
  ] });
  assert.deepEqual(sourceHistory(reader, allowed, { commit: restored, path, depth: 2 }), {
    ...result, comparisons: 2, complete: false, changes: result.changes.slice(0, 2),
  });
  assert.throws(() => sourceHistory(reader, allowed, { commit: edited, path }), refusal("stale-revision"));
  assert.throws(() => sourceHistory(reader, allowed, { commit: restored, path, depth: 65 }), refusal("invalid-limit"));
});

test("history keeps literal filenames and checks permission at every revision", (t) => {
  const repo = new SyntheticRepo();
  t.after(() => repo.remove());
  const path = "src/[x].py";
  const old = repo.commit({ [path]: "literal\n", "src/x.py": "a different file\n" });
  const commit = repo.commit({ [path]: "revised\n" }), reader = repo.reader(commit);
  const denied = { ...allowed, mayRead: (source: { commit: string }) => source.commit !== old };
  assert.equal(sourceHistory(reader, allowed, { commit, path }).changes.length, 2);
  assert.throws(() => sourceHistory(reader, denied, { commit, path }), refusal("no-authorised-source"));
  let generation = 1;
  const withdrawn = { epoch: () => generation, mayRead: (source: { commit: string }) => { if (source.commit === old) generation++; return true; } };
  assert.throws(() => sourceHistory(reader, withdrawn, { commit, path }), refusal("no-authorised-source"));
  assert.throws(() => sourceHistory(reader, allowed, { commit, path: "../[x].py" }), refusal("invalid-path"));
});

test("the first-parent merge records the resulting file change once", (t) => {
  const repo = new SyntheticRepo(), path = "scene.py";
  t.after(() => repo.remove());
  const base = repo.commit({ [path]: "first\n" });
  repo.git("switch", "-c", "experiment");
  const side = repo.commit({ [path]: "second\n" });
  repo.git("switch", "main");
  const parent = repo.commit({ "docs/scene.md": "# Scene\n" });
  repo.git("merge", "--no-ff", "--no-edit", "experiment");
  const commit = repo.git("rev-parse", "HEAD");
  const history = sourceHistory(repo.reader(commit), allowed, { commit, path });
  assert.equal(history.complete, true);
  assert.deepEqual(history.changes.map((change) => [change.commit, change.parent]), [[commit, parent], [base, null]]);
  assert.equal(history.changes[0]?.after?.blob, repo.git("rev-parse", `${side}:${path}`));
});

test("a shallow checkout cannot establish file creation", (t) => {
  const repo = new SyntheticRepo(), path = "scene.py";
  const shallow = mkdtempSync(join(tmpdir(), "sceno-history-shallow-"));
  t.after(() => { repo.remove(); rmSync(shallow, { recursive: true, force: true }); });
  repo.commit({ [path]: "first\n" });
  const commit = repo.commit({ [path]: "second\n" });
  repo.git("clone", "--no-local", "--depth", "1", repo.dir, shallow);
  assert.deepEqual(sourceHistory(new GitObjectReader(shallow, commit), allowed, { commit, path }), {
    commit, path, changes: [], comparisons: 0, complete: false,
  });
});
