// scripts/rehearse-stack.mjs on made-up histories, from outside: only its command line and what Git shows afterwards (#287).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error The script is plain JavaScript without types.
import { counts } from "../../../scripts/rehearse-stack.mjs";

const SCRIPT = fileURLToPath(new URL("../../../scripts/rehearse-stack.mjs", import.meta.url));
type Files = Readonly<Record<string, string>>;
interface Pr { readonly number: number; readonly branch: string; readonly head: string; readonly baseBranch: string; readonly base: string; readonly dependsOn: readonly number[]; readonly packages: readonly string[] }
interface Result { readonly verdict: string; readonly candidate: { commit: string; tree: string }; readonly pullRequests: readonly { number: number; status: string; paths?: string[]; first?: { path: string; owners: number[]; reproduce: string }; reason?: string; incorporates: number[]; moved: string | null; behind: number[]; containsDeclaredBase: boolean }[]; readonly stages: { id: string; status: string; reason: string | null; tests?: unknown; outputSha256?: string; device?: { claimed: string; seen: string | null } }[]; readonly packages: { missing: string[]; found: Record<string, string> }; locks: Record<string, string>; keptAt?: string }

/** A repository with one commit, whose folder goes away after the test. */
function history(t: TestContext, first: Files = { "a.txt": "a\n" }) {
  const at = mkdtempSync(join(tmpdir(), "stack-test-"));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@invalid" };
  const git = (...args: string[]) => { const r = spawnSync("git", ["-C", at, ...args], { encoding: "utf8", env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const put = (files: Files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); } git("add", "-A"); };
  const commit = (from: string, files: Files) => { git("checkout", "-q", "--detach", from); put(files); git("commit", "-q", "-m", `step ${Math.random()}`); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main"); put(first); git("commit", "-q", "-m", "first");
  const base = git("rev-parse", "HEAD");
  const pr = (number: number, head: string, over: Partial<Pr> = {}): Pr => ({ number, branch: `b${number}`, head, baseBranch: "main", base, dependsOn: [], packages: [], ...over });
  const manifest = (pullRequests: readonly Pr[], over: object = {}) => ({ schema: "scenographist-model.native-stack/v1", repository: "o/r", model: { base }, product: { pinned: "a".repeat(40), candidate: "b".repeat(40) }, pullRequests, stages: [] as object[], ...over });
  const file = join(at, "..", `${at.split("/").at(-1)}.json`), receipt = `${file}.receipt`;
  t.after(() => { rmSync(file, { force: true }); rmSync(receipt, { force: true }); });
  const run = (m: object, ...args: string[]) => {
    writeFileSync(file, JSON.stringify(m));
    const r = spawnSync(process.execPath, [SCRIPT, "--repository", at, "--manifest", file, "--offline", ...args], { encoding: "utf8", env: process.env });
    return { status: r.status, err: r.stderr, out: r.stdout, result: r.stdout.startsWith("{") ? JSON.parse(r.stdout) as Result : undefined };
  };
  const verify = (m: object, r: object) => { writeFileSync(receipt, JSON.stringify(r)); return run(m, "--verify", receipt); };
  /** Everything a rehearsal may not touch. */
  const state = () => [git("for-each-ref"), git("status", "--porcelain"), git("worktree", "list", "--porcelain"), git("rev-parse", "HEAD"), git("count-objects", "-v"), readFileSync(join(at, ".git/config"), "utf8")].join("\n--\n");
  return { at, git, commit, base, pr, manifest, run, verify, state, file };
}
const leftovers = () => readdirSync(tmpdir()).filter((f) => /^sceno-stack-[^f]/.test(f));
const stage = (id: string, command: readonly string[], over: object = {}) => ({ id, needs: [], command, timeoutMs: 20_000, ...over });

test("a chain that is listed backwards is merged in its order, twice to the same tree, and nothing else changes", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), two = h.commit(one, { "two.txt": "2\n" }), other = h.commit(h.base, { "other.txt": "o\n" }), before = h.state();
  const m = h.manifest([h.pr(2, two, { dependsOn: [1], base: one }), h.pr(1, one), h.pr(3, other)]), a = h.run(m), b = h.run(m);
  assert.equal(a.status, 0, a.err);
  assert.deepEqual(a.result!.pullRequests.map((p) => [p.number, p.status]), [[1, "merged"], [2, "merged"], [3, "merged"]]);
  assert.deepEqual(a.result!.candidate, b.result!.candidate);
  assert.equal(h.state(), before);
});

test("a head that another one already holds is named, and not merged a second time", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), two = h.commit(one, { "two.txt": "2\n" });
  const r = h.run(h.manifest([h.pr(2, two), h.pr(1, one)])).result!;
  assert.deepEqual(r.pullRequests.map((p) => [p.number, p.status, p.incorporates]), [[2, "merged", [1]], [1, "already there", []]]);
});

test("two locks that differ stop there: the owners, the file and one command that shows it. What stands on it waits, the rest goes on", (t) => {
  const h = history(t, { "Cargo.lock": "x = 1\n", "a.txt": "a\n" });
  const left = h.commit(h.base, { "Cargo.lock": "x = 2\n" }), right = h.commit(h.base, { "Cargo.lock": "x = 3\n" }), upon = h.commit(right, { "upon.txt": "u\n" }), free = h.commit(h.base, { "free.txt": "f\n" });
  const { status, result } = h.run(h.manifest([h.pr(1, left), h.pr(2, right), h.pr(3, upon, { dependsOn: [2] }), h.pr(4, free)]));
  assert.deepEqual([status, result!.verdict], [1, "conflict"]);
  assert.deepEqual(result!.pullRequests.map((p) => p.status), ["merged", "conflict", "blocked", "merged"]);
  const first = result!.pullRequests[1]!.first!;
  assert.deepEqual([first.path, first.owners], ["Cargo.lock", [1, 2]]);
  const again = spawnSync("sh", ["-c", first.reproduce], { cwd: h.at, encoding: "utf8" });
  assert.equal(again.status, 1); assert.match(again.stdout, /Cargo\.lock/);
});

test("what would make the result ambiguous is refused before anything happens", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), copy = h.commit(h.base, { "one.txt": "1\n" }), refused = (m: object, code: string, ...args: string[]) => { const r = h.run(m, ...args); assert.deepEqual([r.status, r.out], [2, ""], r.err); assert.match(r.err, new RegExp(`refused ${code}`)); return r.err; };
  refused(h.manifest([h.pr(1, one, { dependsOn: [2] }), h.pr(2, copy, { dependsOn: [1] })]), "CYCLE");
  assert.match(refused(h.manifest([h.pr(1, "c".repeat(40))]), "OBJECT_MISSING"), /git fetch origin c{40}/);
  assert.match(refused(h.manifest([h.pr(1, one, { base: "d".repeat(40) })]), "OBJECT_MISSING"), /1 base at d{40}/);
  refused(h.manifest([h.pr(1, one), h.pr(2, copy)]), "AMBIGUOUS_PATCH");
  assert.equal(h.run(h.manifest([h.pr(1, one), h.pr(2, copy)], { samePatch: [[one, copy]] })).status, 0);
  refused(h.manifest([h.pr(1, one), h.pr(1, one)]), "MANIFEST");
  refused(h.manifest([h.pr(1, one, { dependsOn: [9] })]), "MANIFEST");
  refused(h.manifest([h.pr(1, "--upload-pack=x" as string)]), "MANIFEST");
  refused(h.manifest([{ ...h.pr(1, one), secret: 1 } as Pr]), "MANIFEST");
  refused(h.manifest([h.pr(1, one)]), "STAGE", "--stages", "nothing");
  h.git("checkout", "-q", "--orphan", "alone"); h.git("commit", "-q", "-m", "alone");
  refused(h.manifest([h.pr(1, h.git("rev-parse", "HEAD"))]), "UNRELATED");
});

test("a branch that moved on, and one behind the branch it stands on, are both named", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), more = h.commit(one, { "more.txt": "m\n" }), two = h.commit(one, { "two.txt": "2\n" });
  h.git("update-ref", "refs/remotes/origin/b2", more);
  const { status, result } = h.run(h.manifest([h.pr(1, more), h.pr(2, two, { dependsOn: [1], base: more })]));
  assert.deepEqual([status, result!.verdict], [1, "incomplete"]);
  assert.deepEqual(result!.pullRequests.map((p) => [p.moved, p.behind, p.containsDeclaredBase]), [[null, [], true], [more, [1], false]]);
});

test("a check fails, lasts too long, has no program, no product or no result to stand on", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), node = (code: string) => [process.execPath, "-e", code];
  process.env["STACK_TEST_SECRET"] = "s3cret"; t.after(() => { delete process.env["STACK_TEST_SECRET"]; });
  const ran = h.run(h.manifest([h.pr(1, one, { packages: ["python:absent"] })], { stages: [
    stage("good", node("console.log('ℹ tests 3\\nℹ pass 2\\nℹ fail 0\\nℹ skipped 1\\n﹣ x (0.1ms) # no GPU here')")), stage("bad", node("console.error('why');process.exit(3)")), stage("after", ["true"], { needs: ["bad"] }), stage("slow", ["sleep", "30"], { timeoutMs: 300 }),
    stage("missing", ["no-such-program-here"]), stage("product", ["true"], { product: "pinned" }), stage("clean", node("process.exit(process.env.STACK_TEST_SECRET||process.env.GH_TOKEN||process.env.HOME===require('os').userInfo().homedir?1:0)")), stage("asks", ["true"], { passEnv: ["STACK_TEST_UNSET"] }),
  ] }), "--stages", "all"); assert.ok(ran.result, ran.err); const r = ran.result;
  assert.deepEqual(r.stages.map((s) => [s.id, s.status]), [["good", "passed"], ["bad", "failed"], ["after", "blocked"], ["slow", "cancelled"], ["missing", "blocked"], ["product", "blocked"], ["clean", "passed"], ["asks", "blocked"]]);
  assert.deepEqual(r.stages[0]!.tests, { passed: 2, failed: 0, skipped: 1, reasons: ["no GPU here"] });
  assert.match(r.stages[1]!.reason!, /why/);
  assert.deepEqual([r.verdict, r.packages.missing], ["failed", ["python:absent"]]);
});

test("a stop in the middle leaves no folder and no change", async (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), before = h.state(), old = leftovers(), mark = `${process.pid}.77`;
  writeFileSync(h.file, JSON.stringify(h.manifest([h.pr(1, one)], { stages: [stage("slow", ["sleep", mark])] })));
  const child = spawn(process.execPath, [SCRIPT, "--repository", h.at, "--manifest", h.file, "--offline", "--stages", "all"], { stdio: "ignore" }), ended = new Promise((done) => child.once("exit", done));
  const alive = () => spawnSync("pgrep", ["-f", `^sleep ${mark}`]).status === 0;
  for (let i = 0; i < 200 && !alive(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(alive());
  child.kill("SIGTERM");
  assert.equal(await ended, 143);
  assert.deepEqual([leftovers().filter((f) => !old.includes(f)), h.state(), alive()], [[], before, false]);
});

test("a receipt counts only for these commits, these locks, every package, every check and a true device", (t) => {
  const h = history(t), one = h.commit(h.base, { "one/pyproject.toml": '[project]\nname = "one"\n' }), two = h.commit(h.base, { "two.txt": "2\n" });
  h.git("checkout", "-q", "--detach", one); h.git("merge", "-q", "--no-edit", two);
  const head = h.git("rev-parse", "HEAD"), say = (name: string) => [process.execPath, "-e", `console.log('device: ${name}')`];
  const m = h.manifest([h.pr(1, one, { packages: ["python:one"] }), h.pr(2, two)], { candidate: { pullRequest: 9, head }, stages: [stage("tests", ["true"]), stage("release-tests", ["true"]), stage("driver", say("llvmpipe"), { device: "software" }), stage("gpu", say("Some GPU 1"), { device: "hardware" })] });
  const { status, result } = h.run(m, "--mode", "candidate", "--stages", "all");
  assert.equal(status, 0);
  const good = result as Result, why = (r: object, manifest: object = m) => { const v = h.verify(manifest, r); assert.equal(v.status, 1); return v.out; };
  assert.equal(h.verify(m, good).status, 0);
  assert.match(why(good, { ...m, pullRequests: [h.pr(1, one, { packages: ["python:one"] }), h.pr(2, h.base)] }), /2: another head/);
  assert.match(why({ ...good, candidate: { ...good.candidate, tree: "0".repeat(40) } }), /another commit or tree/);
  assert.match(why({ ...good, locks: { "uv.lock": "0".repeat(40) } }), /uv\.lock is not the lock/);
  assert.match(why(good, { ...m, pullRequests: [h.pr(1, one, { packages: ["python:one", "cargo:gone"] }), h.pr(2, two)] }), /cargo:gone is not in this tree/);
  assert.match(why({ ...good, stages: good.stages.filter((s) => s.id !== "release-tests") }), /release-tests: left out/);
  assert.match(why({ ...good, stages: good.stages.map((s) => (s.id === "gpu" ? { ...s, device: { claimed: "hardware", seen: "llvmpipe (LLVM 20)" } } : s)) }), /llvmpipe .* is no hardware/);
  assert.match(why({ ...good, stages: good.stages.map((s) => (s.id === "tests" ? { ...s, status: "blocked" } : s)) }), /tests: blocked/);
  assert.match(why({ ...good, product: { ...m.product, candidate: "0".repeat(40) } }), /another product or base/);
  assert.match(why({ ...good, packages: { ...good.packages, found: {} } }), /package inventory/);
  assert.match(why({ ...good, stages: [...good.stages, good.stages[0]] }), /tests: 2 reports/);
  assert.match(why({ ...good, stages: good.stages.map((s) => (s.id === "release-tests" ? { ...s, folder: "one" } : s)) }), /release-tests: another folder/);
  assert.match(why({ ...good, stages: good.stages.map((s) => (s.id === "driver" ? { ...s, device: { claimed: "software", seen: null } } : s)) }), /driver: no software device/);
});

test("a successful command cannot count as a device run without the expected driver", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" });
  const probe = { schema: "sceno.model.gpu-capabilities/v1", adapters: { value: [
    { name: "Mesa", kind: "software", class: "software-vulkan", status: { state: "ready" } },
  ] } };
  const m = h.manifest([h.pr(1, one)], { stages: [
    stage("missing", ["true"], { device: "software" }),
    stage("hardware", [process.execPath, "-e", "console.log('device: GPU')"], { device: "software" }),
    stage("software", [process.execPath, "-e", "console.log('device: llvmpipe')"], { device: "software" }),
    stage("probe", [process.execPath, "-e", `console.log(${JSON.stringify(JSON.stringify(probe))})`], { device: "software" }),
  ] });
  const r = h.run(m, "--stages", "all");
  assert.equal(r.status, 1, r.err);
  assert.deepEqual(r.result!.stages.map((s) => [s.id, s.status]), [["missing", "blocked"], ["hardware", "failed"], ["software", "passed"], ["probe", "passed"]]);
});

test("the open listing must contain each classified pull request at its frozen head and base", (t) => {
  const h = history(t), head = h.commit(h.base, { "one.txt": "1\n" }), chosen = h.pr(1, head);
  const blocked = h.pr(2, h.base), asOpen = (p: Pr) => ({
    number: p.number, head: { ref: p.branch, sha: p.head }, base: { ref: p.baseBranch, sha: p.base },
  });
  const listed = [asOpen(chosen), asOpen(blocked)], inventory = [
    { ...chosen, disposition: "selected", reason: "independent" },
    { ...blocked, disposition: "blocked", reason: "integration ancestry" },
  ];
  const manifest = h.manifest([chosen], { inventory }), listing = join(h.at, "open.json");
  const compare = (data: object) => { writeFileSync(listing, JSON.stringify(data)); return h.run(manifest, "--inventory", listing); };
  assert.equal(compare(listed).status, 0);
  assert.match(compare([listed[0]]).out, /#2: no longer in the open listing/);
  assert.match(compare([...listed, { ...listed[0], number: 3 }]).out, /#3: missing from the frozen inventory/);
  assert.match(compare([listed[0], { ...listed[1], head: { ...listed[1]!.head, sha: head } }]).out, /#2: head or base changed/);
  assert.match(compare([...listed, listed[0]]).out, /#1: repeated in the open listing/);
  assert.match(h.run(h.manifest([chosen], { inventory: [inventory[0], inventory[0]] })).err, /inventory: invalid or repeated PR 1/);
});

test("a candidate that lacks a head says so, and --keep leaves the folder that it names", (t) => {
  const h = history(t), one = h.commit(h.base, { "one.txt": "1\n" }), two = h.commit(h.base, { "two.txt": "2\n" });
  const { status, result } = h.run(h.manifest([h.pr(1, one), h.pr(2, two)], { candidate: { pullRequest: 9, head: one } }), "--mode", "candidate", "--keep");
  t.after(() => rmSync(result!.keptAt!, { recursive: true, force: true }));
  assert.deepEqual([status, result!.pullRequests.map((p) => p.status)], [1, ["already there", "not included"]]);
  assert.equal(readFileSync(join(result!.keptAt!, "repository/one.txt"), "utf8"), "1\n");
  assert.match(h.run(h.manifest([h.pr(1, one)], { model: { base: two }, candidate: { pullRequest: 9, head: one } }), "--mode", "candidate").err, /CANDIDATE_BASE/);
});

test("the list of this repository is one that the program takes, and it runs only with --offline", (t) => {
  const cwd = fileURLToPath(new URL("../../../", import.meta.url)), run = (...a: string[]) => spawnSync(process.execPath, [SCRIPT, ...a], { cwd, encoding: "utf8" });
  const file = "contracts/testing/native-stack.v1.json", m = JSON.parse(readFileSync(join(cwd, file), "utf8"));
  assert.match(run("--manifest", file).stderr, /refused USAGE/);
  // An empty repository has none of the commits, so nothing is merged; everything before that has to be right.
  const empty = mkdtempSync(join(tmpdir(), "sceno-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q", empty]).status, 0);
  const r = run("--repository", empty, "--manifest", file, "--offline");
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /OBJECT_MISSING/);
  assert.equal(new Set(m.pullRequests.map((p: Pr) => p.branch)).size, m.pullRequests.length);
  assert.equal(run("--fixture").status, 0);
});

test("each test is counted once, whichever program ran it", () => {
  const cargo = "running 13 tests\ntest result: ok. 13 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.16s\ntest result: FAILED. 4 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n";
  const pytest = "1 failed, 20 passed, 3 skipped in 4.20s\n", node = "ℹ tests 9\nℹ pass 7\nℹ fail 1\nℹ skipped 1\n", n = (text: string) => { const { passed, failed, skipped } = counts(text); return [passed, failed, skipped]; };
  assert.deepEqual(n(cargo), [17, 2, 1]);
  assert.deepEqual(n(pytest), [20, 1, 3]);
  assert.deepEqual(n(cargo + pytest + node), [44, 4, 5]);
  assert.equal(counts("nothing ran"), null);
});
