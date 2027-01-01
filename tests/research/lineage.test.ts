import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sha256 } from "../../src/research/canonical.ts";
import { Lineage, type LineageNode, type LineageOptions, type NewNode, type Stage } from "../../src/research/lineage.ts";
import { entitlementsFrom, PERMISSIONS, type FilePermission, type Permissions } from "../../src/research/permissions.ts";

const scratch = mkdtempSync(join(tmpdir(), "sceno-lineage-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let files = 0;
const fresh = () => join(scratch, `journal-${files++}`);
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
const ONE = sha256("one"), TWO = sha256("two"), at = (stage: Stage, id: string) => ({ stage, id });
const chain = ["chunk", "vector", "search", "result", "context", "proposal", "receipt", "memory"] as const;

/** Rights that a test changes. The key names project, source and purpose, the value the decision. */
function world(over: Partial<LineageOptions> = {}) {
  const s = { epoch: 1, rights: new Map<string, string>(), told: [] as LineageNode[][] };
  for (const p of ["p", "q"]) for (const [n, d] of [["one", ONE], ["two", TWO]] as const) s.rights.set(`${p} ${d}`, `${p}-${n}-1`);
  const options: LineageOptions = { entitlements: { epoch: () => s.epoch, of: (p, d, use) => { const v = s.rights.get(`${p} ${d}`); return v ? `${v}-${use}` : null; } }, evict: (l) => { s.told.push([...l]); }, ...over };
  return { s, options };
}
const node = (stage: Stage, id: string, over: Partial<NewNode> = {}): NewNode => ({ stage, id, project: "p", purpose: "cite", ...over });
/** One whole chain on one source. */
function grow(l: Lineage, name: string, digest: string, project = "p"): void {
  l.record(node("chunk", name, { project, purpose: "embed", roots: [{ digest, revision: "1" }] }));
  chain.slice(1).forEach((stage, i) => l.record(node(stage, name, { project, parents: [at(chain[i]!, name)] })));
}
const states = (l: Lineage, name: string, project = "p") => chain.map((stage) => l.live(project, at(stage, name)));
const none = chain.map(() => false), all = chain.map(() => true);

test("one source ends everything that rests on it, in its project only", async () => {
  const { s, options } = world(), l = new Lineage(options);
  grow(l, "a", ONE); grow(l, "b", TWO); grow(l, "a", ONE, "q");
  l.record(node("result", "both", { parents: [at("search", "a"), at("search", "b")] }));
  assert.equal(l.record(node("chunk", "a", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] })), l.record(node("chunk", "a", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] })), "the same again is one node");
  s.rights.delete(`p ${ONE}`);
  const { fallen, evicted } = l.withdraw({ kind: "asset", project: "p", digest: ONE, withdrawn: true });
  assert.deepEqual([fallen, states(l, "a"), l.live("p", at("result", "both")), states(l, "b"), states(l, "a", "q")], [9, none, false, all, all]);
  await evicted;
  assert.deepEqual([s.told.length, s.told[0]!.length, l.pending], [1, 9, 0]);
  // Twice, late, or about nothing.
  for (const digest of [ONE, sha256("nobody")]) assert.equal(l.withdraw({ kind: "asset", project: "p", digest, withdrawn: true }).fallen, 0);
  await l.settle();
  assert.equal(s.told.length, 1);
  assert.throws(() => l.record(node("result", "new", { parents: [at("search", "a")] })), code("access-withdrawn"));
  const why = l.explain("p", at("memory", "a"));
  assert.deepEqual([why.state, why.through, why.because.length > 0, JSON.stringify(why).includes(ONE)], ["withdrawn", ["receipt"], true, false]);
});

test("a withdrawal that nobody reported is found at the next look", () => {
  const { s, options } = world(), l = new Lineage(options);
  grow(l, "a", ONE); grow(l, "b", TWO);
  s.rights.delete(`p ${ONE}`);
  assert.equal(l.live("p", at("memory", "a")), false);
  // And stays found, also if somebody puts the old record of rights back.
  s.rights.set(`p ${ONE}`, "p-one-1");
  assert.deepEqual([states(l, "a"), states(l, "b")], [none, all]);
  assert.throws(() => l.record(node("chunk", "again", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] })), code("access-withdrawn"));
});

test("the same bytes under a new decision bring nothing back", () => {
  const { s, options } = world(), l = new Lineage(options);
  grow(l, "a", ONE);
  // The new decision arrives before the news about the old one.
  s.rights.set(`p ${ONE}`, "p-one-2");
  assert.deepEqual(states(l, "a"), none);
  l.record(node("chunk", "a", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] }));
  l.record(node("vector", "a", { parents: [at("chunk", "a")] }));
  assert.equal(l.live("p", at("vector", "a")), true, "steps before a decision can be made again");
  for (const stage of ["proposal", "receipt", "memory"] as const) assert.throws(() => l.record(node(stage, "a", { parents: [at("vector", "a")] })), code("lineage-retired"));
  l.record(node("memory", "a-second", { parents: [at("vector", "a")] }));
  // Old news costs what was made meanwhile, which is safe, and the new decision still counts.
  l.withdraw({ kind: "asset", project: "p", digest: ONE, withdrawn: true });
  assert.equal(l.live("p", at("memory", "a-second")), false);
  l.record(node("chunk", "a", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] }));
});

test("a missing link, a missing right and an unreadable authority stop the output", () => {
  const { s, options } = world(), l = new Lineage(options);
  grow(l, "a", ONE);
  assert.throws(() => l.record(node("context", "x", { parents: [at("result", "nobody")] })), code("lineage-broken"));
  assert.throws(() => l.record(node("context", "x", { project: "q", parents: [at("result", "a")] })), code("lineage-broken"));
  assert.throws(() => l.record(node("context", "x")), code("lineage-shape"));
  assert.throws(() => l.record(node("memory", "a", { parents: [at("receipt", "a"), at("chunk", "a")] })), code("lineage-altered"));
  assert.equal(l.live("p", at("context", "x")), false);
  // A right to embed is none to cite.
  const strict = new Lineage({ ...options, entitlements: { epoch: () => 1, of: (_, d, use) => (use === "embed" ? d : null) } });
  strict.record(node("chunk", "c", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] }));
  assert.throws(() => strict.record(node("context", "c", { parents: [at("chunk", "c")] })), code("access-withdrawn"));
  const broken = new Lineage({ ...options, entitlements: { epoch: () => { throw new Error("gone"); }, of: () => "x" } });
  assert.throws(() => broken.record(node("chunk", "c", { roots: [{ digest: ONE, revision: "1" }] })));
  s.rights.clear();
  assert.deepEqual(states(l, "a"), none);
});

test("a new epoch ends all but the memory, and so does a stop", () => {
  for (const how of ["epoch", "stop", "grant", "project"] as const) {
    const { s, options } = world(), l = new Lineage(options);
    grow(l, "a", ONE);
    if (how === "epoch") s.epoch = 2;
    if (how === "stop") l.withdraw({ kind: "all" });
    if (how === "grant") l.withdraw({ kind: "project", project: "p", withdrawn: false });
    if (how === "project") l.withdraw({ kind: "project", project: "p", withdrawn: true });
    assert.deepEqual(states(l, "a"), [...none.slice(1), how !== "project"], how);
  }
});

test("a restart keeps what was withdrawn, and tells the workers what they may not have heard", async () => {
  for (const step of ["announced", "evicted", "worker"] as const) {
    const path = fresh(), { s, options } = world(), first = Lineage.open(path, { ...options, ...(step === "worker" ? { evict: () => { throw new Error("the worker is gone"); } } : { crash: (at) => { if (at === step) throw new Error("crash"); } }) });
    grow(first, "a", ONE); grow(first, "b", TWO);
    // The authority still says yes: the journal alone has to know.
    const event = { kind: "asset", project: "p", digest: ONE, withdrawn: true } as const;
    if (step === "announced") assert.throws(() => first.withdraw(event)); else await assert.rejects(first.withdraw(event).evicted);
    assert.deepEqual(states(first, "a"), none, step);
    first.close();
    assert.deepEqual(states(first, "b"), none, "a closed journal releases nothing");
    s.told.length = 0;
    const second = Lineage.open(path, options);
    assert.deepEqual([states(second, "a"), states(second, "b"), second.pending], [none, all, 1], step);
    await second.settle();
    assert.deepEqual([s.told.flat().length, second.pending], [8, 0]);
    second.close();
    const third = Lineage.open(path, options);
    assert.equal(third.pending, 0);
    third.close();
  }
});

test("half a line is dropped, and an altered journal is refused as a whole", () => {
  const path = fresh(), { options } = world(), l = Lineage.open(path, options);
  grow(l, "a", ONE);
  l.close();
  const whole = readFileSync(path, "utf8");
  appendFileSync(path, whole.slice(0, 40));
  const again = Lineage.open(path, options);
  assert.deepEqual(states(again, "a"), all);
  again.record(node("chunk", "b", { roots: [{ digest: TWO, revision: "1" }] }));
  again.close();
  Lineage.open(path, options).close();
  const lines = readFileSync(path, "utf8").split("\n");
  for (const bad of [lines.slice(1), [lines[0], ...lines.slice(2)], [lines[1], lines[0], ...lines.slice(2)], lines.map((x) => x.replace('"p"', '"q"'))]) {
    const other = fresh();
    writeFileSync(other, bad.join("\n"));
    assert.throws(() => Lineage.open(other, options), code("lineage-altered"));
  }
  assert.equal(/one|two/.test(whole.replaceAll(/p-(?:one|two)-1/g, "")), false, "only digests and IDs");
});

test("an older copy of the journal cannot bring a source back", () => {
  const path = fresh(), old = fresh(), { s, options } = world(), l = Lineage.open(path, options);
  grow(l, "a", ONE);
  copyFileSync(path, old);
  s.rights.delete(`p ${ONE}`);
  l.withdraw({ kind: "asset", project: "p", digest: ONE, withdrawn: true });
  l.close();
  s.rights.set(`p ${ONE}`, "p-one-2");
  const back = Lineage.open(old, options);
  assert.deepEqual(states(back, "a"), none);
  back.close();
});

test("a separately retained checkpoint rejects a pre-withdrawal restore with stale authority", async () => {
  const directory = fresh();
  mkdirSync(directory);
  const path = join(directory, "lineage"), checkpoint = fresh(), { options } = world({ checkpoint });
  const l = Lineage.open(path, options);
  grow(l, "a", ONE); grow(l, "b", TWO); grow(l, "a", ONE, "q");
  const old = readFileSync(path);
  await l.withdraw({ kind: "asset", project: "p", digest: ONE, withdrawn: true }).evicted;
  l.compact();
  l.close();
  const current = readFileSync(path);
  const reopened = Lineage.open(path, options);
  assert.deepEqual([states(reopened, "a"), states(reopened, "b"), states(reopened, "a", "q")], [none, all, all]);
  reopened.close();
  writeFileSync(path, old);
  assert.throws(() => Lineage.open(path, options), code("lineage-checkpoint-mismatch"));
  writeFileSync(path, current);
  Lineage.open(path, options).close();
  rmSync(checkpoint);
  assert.throws(() => Lineage.open(path, options), code("lineage-checkpoint-missing"));
});

test("a checkpoint stays separate from the journal backup directory", () => {
  const directory = fresh();
  mkdirSync(directory);
  const { options } = world({ checkpoint: join(directory, "checkpoint") });
  assert.throws(() => Lineage.open(join(directory, "lineage"), options), code("lineage-checkpoint-inside-journal"));
});

test("reopening during compaction accepts either complete journal with its withdrawals", async () => {
  const directory = fresh();
  mkdirSync(directory);
  const path = join(directory, "lineage"), checkpoint = fresh(), { options } = world({ checkpoint });
  const l = Lineage.open(path, options);
  grow(l, "a", ONE);
  // Withdraw a second source before any of its rows reach the lineage.
  await l.withdraw({ kind: "asset", project: "p", digest: TWO, withdrawn: true }).evicted;
  const before = readFileSync(path), old = JSON.parse(readFileSync(checkpoint, "utf8")) as { schema: string; head: string };
  l.compact();
  l.close();
  const after = readFileSync(path), { head } = JSON.parse(readFileSync(checkpoint, "utf8")) as { head: string };
  for (const journal of [before, after]) {
    writeFileSync(path, journal);
    writeFileSync(checkpoint, JSON.stringify({ ...old, next: head }));
    const restored = Lineage.open(path, options);
    assert.deepEqual(states(restored, "a"), all);
    assert.throws(() => grow(restored, "b", TWO), code("access-withdrawn"));
    restored.close();
  }
});

const gone = (digest: string, project = "p") => ({ kind: "asset", project, digest, withdrawn: true }) as const;

test("noting a step again never takes a source away", () => {
  const { s, options } = world(), l = new Lineage(options);
  grow(l, "a", ONE); grow(l, "b", TWO);
  l.record(node("search", "s", { parents: [at("vector", "a"), at("vector", "b")] }));
  l.record(node("search", "s", { parents: [at("vector", "b")] }));
  s.rights.delete(`p ${ONE}`);
  assert.equal(l.live("p", at("search", "s")), false);
  // Also across an epoch.
  const w = world(), m = new Lineage(w.options);
  m.record(node("chunk", "c", { roots: [{ digest: ONE, revision: "1" }, { digest: TWO, revision: "1" }] }));
  w.s.epoch = 2;
  m.record(node("chunk", "c", { roots: [{ digest: TWO, revision: "1" }] }));
  assert.equal(m.live("p", at("chunk", "c")), true);
  m.withdraw(gone(ONE));
  assert.equal(m.live("p", at("chunk", "c")), false);
});

test("an epoch that goes back brings nothing back, also after a restart", () => {
  const path = fresh(), { s, options } = world(), l = Lineage.open(path, options);
  grow(l, "a", ONE);
  s.epoch = 2;
  assert.equal(l.live("p", at("chunk", "a")), false);
  s.epoch = 1;
  assert.deepEqual(states(l, "a"), none);
  assert.throws(() => grow(l, "b", TWO), code("lineage-epoch"));
  l.close();
  const again = Lineage.open(path, options);
  assert.deepEqual(states(again, "a"), none);
  s.epoch = 2;
  again.compact(); again.close();
  s.epoch = 1;
  const third = Lineage.open(path, options);
  assert.throws(() => grow(third, "b", TWO), code("lineage-epoch"));
  third.close();
});

test("news that comes before the authority knows ends the permission too", () => {
  for (const event of [gone(ONE), { kind: "project", project: "p", withdrawn: true }] as const) {
    const { s, options } = world(), l = new Lineage(options);
    grow(l, "a", ONE); grow(l, "b", TWO, "q");
    l.withdraw(event);
    assert.throws(() => grow(l, "new", ONE), code("access-withdrawn"), event.kind);
    assert.ok(l.explain("p", at("memory", "a")).because.length > 0);
    assert.deepEqual(states(l, "b", "q"), all);
    for (const p of ["p", "q"]) s.rights.set(`${p} ${ONE}`, `${p}-one-2`);
    grow(l, "new", ONE);
    assert.deepEqual(states(l, "new"), all, "a new decision counts");
  }
  // Nothing was made of it yet.
  const { options } = world(), l = new Lineage(options);
  l.withdraw(gone(ONE));
  assert.throws(() => grow(l, "a", ONE), code("access-withdrawn"));
  // One ID in two projects is two decisions.
  const one = new Lineage({ ...options, entitlements: { epoch: () => 1, of: () => "same" } });
  grow(one, "a", ONE); grow(one, "a", ONE, "q");
  one.withdraw(gone(ONE));
  assert.deepEqual([states(one, "a"), states(one, "a", "q")], [none, all]);
});

test("a withdrawal that can't be written down releases nothing, and the workers hear of it", () => {
  const path = fresh(), w = world(); let full = false;
  const l = Lineage.open(path, { ...w.options, crash: (step) => { if (full && step === "writing") throw new Error("no space"); } });
  grow(l, "a", ONE); grow(l, "b", TWO);
  full = true;
  assert.throws(() => l.withdraw(gone(ONE)), /no space/);
  full = false;
  assert.deepEqual([states(l, "a"), states(l, "b"), w.s.told.flat().length], [none, none, 8]);
  assert.throws(() => grow(l, "c", TWO), code("lineage-unwritable"));
  l.close();
  const again = Lineage.open(path, w.options);
  assert.deepEqual(states(again, "b"), all);
  again.withdraw(gone(ONE));
  assert.deepEqual(states(again, "a"), none);
  again.close();
});

test("an authority that can't answer stops the output and ends no permission", () => {
  const { s, options } = world(); let dark = false;
  const l = new Lineage({ ...options, entitlements: { epoch: () => s.epoch, of: (...a) => { if (dark) throw new Error("away"); return options.entitlements.of(...a); } } });
  grow(l, "a", ONE);
  dark = true;
  assert.deepEqual([states(l, "a"), l.explain("p", at("result", "a")).state], [none, "unreadable"]);
  assert.throws(() => grow(l, "b", ONE), code("access-withdrawn"));
  dark = false;
  assert.deepEqual(states(l, "a"), all);
});

test("a worker that is stuck holds up no other", async () => {
  const { s, options } = world(), l = new Lineage({ ...options, evictMs: 20, evict: (f) => (f[0]!.project === "q" ? new Promise(() => {}) : options.evict(f)) });
  grow(l, "a", ONE, "q"); grow(l, "a", ONE);
  await assert.rejects(l.withdraw(gone(ONE, "q")).evicted, /did not say/);
  await l.withdraw(gone(ONE)).evicted;
  assert.deepEqual([s.told.flat().length, l.pending], [8, 1]);
  await assert.rejects(l.settle(), /did not say/);
});

test("one opener at a time, and a lock that a crash left is taken over", () => {
  const path = fresh(), { options } = world(), l = Lineage.open(path, options);
  assert.throws(() => Lineage.open(path, options), code("lineage-locked"));
  l.close();
  assert.equal(existsSync(`${path}.lock`), false);
  writeFileSync(`${path}.lock`, "1");
  assert.throws(() => Lineage.open(path, options), code("lineage-locked"), "another process that runs");
  for (const left of ["999999999", String(process.pid)]) { writeFileSync(`${path}.lock`, left); Lineage.open(path, options).close(); }
  // A journal that can't be read leaves no lock.
  writeFileSync(path, "x\n");
  assert.throws(() => Lineage.open(path, options), code("lineage-altered"));
  assert.equal(existsSync(`${path}.lock`), false);
});

test("compacting forgets no worker that still has to hear", async () => {
  const path = fresh(), w = world(), l = Lineage.open(path, { ...w.options, evict: () => Promise.reject(new Error("gone")) });
  grow(l, "a", ONE);
  w.s.rights.set(`p ${ONE}`, "p-one-2");
  await assert.rejects(l.withdraw(gone(ONE)).evicted);
  // Made anew under the new decision while the worker still holds the old one.
  l.record(node("chunk", "a", { purpose: "embed", roots: [{ digest: ONE, revision: "1" }] }));
  l.compact(); l.close();
  const again = Lineage.open(path, w.options);
  assert.deepEqual([again.live("p", at("chunk", "a")), again.live("p", at("vector", "a")), again.pending], [true, false, 1]);
  await again.settle();
  assert.equal(w.s.told.flat().length, 8);
  // Steps of an older epoch go only after the workers were told.
  w.s.epoch = 2;
  again.compact();
  await again.settle();
  assert.equal(w.s.told.flat().length, 9);
  again.compact();
  assert.equal(again.size, 3, "only the decisions stay");
  again.close();
});

test("compacting keeps what stands, what is retired and what is still to be told", async () => {
  const path = fresh(), { s, options } = world(), l = Lineage.open(path, options);
  grow(l, "a", ONE); grow(l, "b", TWO);
  s.rights.set(`p ${ONE}`, "p-one-2");
  await l.withdraw({ kind: "asset", project: "p", digest: ONE, withdrawn: true }).evicted;
  assert.equal(l.compact(), 5);
  const check = (x: Lineage) => {
    assert.deepEqual([x.size, x.pending, states(x, "b"), states(x, "a")], [11, 0, all, none]);
    assert.throws(() => x.record(node("memory", "a", { parents: [at("vector", "b")] })), code("lineage-retired"));
  };
  check(l);
  l.close();
  const again = Lineage.open(path, options);
  check(again);
  again.close();
  const waiting = Lineage.open(path, { ...options, evict: () => Promise.reject(new Error("gone")) });
  await assert.rejects(waiting.withdraw({ kind: "asset", project: "p", digest: TWO, withdrawn: true }).evicted);
  assert.equal(waiting.compact(), 0);
  waiting.close();
  const last = Lineage.open(path, options);
  assert.deepEqual([last.pending, states(last, "b")], [1, none]);
  last.close();
});

test("the permissions of an operator name a decision, and a later one has another name", () => {
  const answers = Object.fromEntries(PERMISSIONS.map((k) => [k, k === "train" ? "unknown" : "granted"])) as FilePermission["answers"], now = Date.parse("2026-12-27T00:00:00Z");
  const file: FilePermission = { sha256: ONE, answers, basis: "CC0-1.0", decidedBy: "person:someone", decidedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-03-01T00:00:00Z", withdrawnAt: null };
  let held: Permissions = { schema: "sceno.model.research-permissions/v1", project: "p", files: [file] };
  const e = entitlementsFrom(() => held, () => now, () => 1), first = e.of("p", ONE, "embed");
  assert.ok(first && e.of("p", ONE, "cite") === first && e.of("q", ONE, "embed") === null && e.of("p", TWO, "embed") === null);
  // Before the decision, or without a usable clock, nobody can tell. That is no withdrawal.
  for (const clock of [Date.parse("2026-11-01T00:00:00Z"), NaN]) assert.throws(() => entitlementsFrom(() => held, () => clock, () => 1).of("p", ONE, "embed"), code("clock-unusable"));
  held = { ...held, files: [{ ...file, withdrawnAt: "2026-12-26T00:00:00Z" }] };
  assert.equal(e.of("p", ONE, "embed"), null);
  held = { ...held, files: [{ ...file, decidedAt: "2026-12-26T12:00:00Z" }] };
  assert.ok(e.of("p", ONE, "embed") !== first && e.of("p", ONE, "embed"));
});
