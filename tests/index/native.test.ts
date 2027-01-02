import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { mergeRecords, NativeIndex, NativeIndexProcess, type NativeScope } from "../../src/index/native.ts";
import type { RetrievalSymbol } from "../../src/index/retrieval-records.ts";
import { foundIn } from "../../src/index/script-texts.ts";
import { SyntheticRepo } from "../product/support.ts";

const binary = process.env.SCENO_INDEX_BIN ?? new URL("../../native/target/release/sceno-index", import.meta.url).pathname;
const needsNative = existsSync(binary) ? {} : { skip: "blocked: build native/ first (cargo build --release -p sceno-index)" };
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;

const FILES = {
  "gpu/run.py": "from lib.mesh import weld\nfrom lib.secret import key\n\n# Runs a job.\n@timed\ndef main():\r\n    weld('é')\n    key()\n",
  "gpu/lib/mesh.py": "def weld(x):\n    return x\n", "gpu/lib/secret.py": "def key():\n    return 'hunter2'\n",
  "migrations/1.sql": "CREATE TABLE old (a);\nCREATE TABLE jobs (id);\n", "migrations/2.sql": "DROP TABLE old;\nALTER TABLE jobs RENAME TO work;\n",
  "src/a.ts": "export const a = 1;\n", "wrangler.toml": "secret = 'hunter2'\n", "big.json": `[${" ".repeat(1024 * 1024)}]`,
};
class Rights implements NativeScope {
  now = 1; readonly project = "p"; readonly principal: string; denied: RegExp;
  constructor(principal = "me", denied = /^$/) { this.principal = principal; this.denied = denied; }
  epoch(): number { return this.now; }
  allowed({ path }: { path: string }): boolean { return !this.denied.test(path); }
}

test("a program that is no native index is stopped, and nothing stays behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sceno-other-"));
  // Each writes its process id first and then stays.
  const other = (name: string, answer: string) => { const path = join(dir, name), pid = join(dir, `${name}.pid`); writeFileSync(path, `#!/bin/sh\necho $$ > ${pid}\nread line\n${answer}\nexec /bin/cat > /dev/null\n`, { mode: 0o755 }); return { path, pid }; };
  try {
    for (const [name, answer, want] of [["echo", `printf '%s\\n' "$line"`, "native-protocol"], ["null", "echo null", "native-protocol"], ["no", `echo '{"ok":false,"code":"busy"}'`, "busy"], ["old", `echo '{"ok":true,"contract":"v0"}'`, "native-contract"]] as const) {
      const { path, pid } = other(name, answer);
      await assert.rejects(NativeIndexProcess.start(path), code(want), name);
      const id = Number(readFileSync(pid, "utf8"));
      assert.ok(id > 0);
      const alive = () => { try { process.kill(id, 0); return true; } catch { return false; } };
      for (let n = 0; alive() && n < 100; n++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(alive(), false, `${name} still runs`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the native index over a synthetic repository", needsNative, async (t) => {
  const repo = new SyntheticRepo(), native = await NativeIndexProcess.start(binary);
  after(() => { native.close(); repo.remove(); });
  const first = repo.commit(FILES), reader = repo.reader(first);

  await t.test("a relative path runs the program that was hashed", async () => {
    const other = await NativeIndexProcess.start(relative(process.cwd(), binary), { sha256: native.build.sha256 });
    assert.deepEqual(other.build, native.build);
    other.close();
  });
  await t.test("a question that the program could not read stops it for nobody", async () => {
    const index = await NativeIndex.open(native, reader, new Rights("odd"));
    await assert.rejects(index.lookup("lamp \ud83d"), code("invalid-text"));
    await assert.rejects(index.lookup("lamp \\\ud83d"), code("invalid-text"));
    for (const limit of [-1, 1.5, NaN]) await assert.rejects(index.lookup("weld", { limit }), code("invalid-limit"));
    await assert.rejects(index.at("gpu/run.py", 0.5), code("invalid-limit"));
    for (const text of ["\\ud83d", "🎭", "\\\\ud83d"]) assert.deepEqual((await index.lookup(text)).symbols, []);
    assert.equal((await index.lookup("weld")).symbols.length, 1);
  });
  await t.test("every declaration reads back from Git, and TypeScript is left to its compiler", async () => {
    const index = await NativeIndex.open(native, reader, new Rights()), all = await index.symbols();
    assert.ok(all.length === 8 && all.every((s) => index.textOf(s).length > 0 && !s.path.endsWith(".ts")));
    assert.deepEqual(index.languages["json"]?.notComplete, [{ path: "big.json", state: "too-large", errorLines: [] }]);
    const [main] = (await index.lookup("main")).symbols;
    assert.deepEqual([main!.startLine, main!.nameLine, main!.endLine], [5, 6, 8]);
    assert.throws(() => index.textOf({ ...main!, startByte: main!.startByte + 1 }), code("quote-mismatch"));
    assert.throws(() => index.textOf({ ...main!, blob: "0".repeat(40) }), code("blob-mismatch"));
  });
  await t.test("a denied file is as if it did not exist", async () => {
    const index = await NativeIndex.open(native, reader, new Rights("guest", /secret/));
    assert.deepEqual((await index.lookup("key")).symbols, []);
    assert.deepEqual((await index.relations("gpu/run.py")).relations.filter((r) => r.name === "key").map((r) => [r.kind, r.status, r.path]), [["import", "unknown", null], ["call", "unknown", null]]);
    assert.equal(JSON.stringify([await index.symbols(), index.languages]).includes("secret.py"), false);
  });
  await t.test("references cross files", async () => {
    const index = await NativeIndex.open(native, reader, new Rights()), [weld] = (await index.lookup("weld")).symbols;
    const { references, complete } = await index.references(weld!.id);
    assert.deepEqual([references.map((r) => [r.path, r.line, r.kind]), complete], [[["gpu/run.py", 1, "import"], ["gpu/run.py", 7, "call"]], false]);
  });
  await t.test("a new commit sends only what changed, and the older one still answers", async () => {
    const before = await NativeIndex.open(native, reader, new Rights());
    assert.equal(before.sent, 0);
    const next = await NativeIndex.open(native, repo.reader(repo.commit({ "gpu/lib/mesh.py": "\n\ndef weld(x, y):\n    return y\n" })), new Rights());
    assert.equal(next.sent, 1);
    const [a] = (await before.lookup("weld")).symbols, [b] = (await next.lookup("weld")).symbols;
    assert.deepEqual([a!.id === b!.id, a!.startLine, b!.startLine], [true, 1, 3]);
    assert.throws(() => next.textOf(a!), code("blob-mismatch"));
  });
  await t.test("rights that change end the index, also while it answers", async () => {
    const rights = new Rights(), index = await NativeIndex.open(native, reader, rights);
    const asked = index.lookup("weld");
    rights.now = 2;
    await assert.rejects(asked, code("access-withdrawn"));
    await assert.rejects(index.symbols(), code("access-withdrawn"));
    const again = await NativeIndex.open(native, reader, rights);
    assert.equal(again.sent, 7, "nothing derived under the old rights is used again");
    const old = new Rights();
    await assert.rejects(NativeIndex.open(native, reader, old), code("stale-epoch"));
  });
  await t.test("file withdrawal blocks retained citations and future results at the same epoch", async () => {
    const rights = new Rights("reviewer");
    rights.now = 2;
    const index = await NativeIndex.open(native, reader, rights);
    const [weld] = (await index.lookup("weld")).symbols, span = index.spanOf(weld!);
    const pending = index.references(weld!.id);
    rights.denied = /mesh\.py$/;
    await assert.rejects(pending, code("access-withdrawn"));
    assert.throws(() => index.quote(span), code("access-withdrawn"));
    assert.throws(() => index.spanOf(weld!), code("access-withdrawn"));
    assert.throws(() => index.textOf(weld!), code("access-withdrawn"));
    assert.throws(() => index.languages, code("access-withdrawn"));
    rights.denied = /^$/;
    await assert.rejects(index.lookup("weld"), code("access-withdrawn"));
    assert.equal((await (await NativeIndex.open(native, reader, rights)).lookup("weld")).symbols.length, 1);
  });
  await t.test("queries and paths of scripts are read only when asked for, inside the caller's rights", async () => {
    const other = new SyntheticRepo(), fresh = await NativeIndexProcess.start(binary);
    after(() => { fresh.close(); other.remove(); });
    const from = other.reader(other.commit({
      "db/migrations/1.sql": "CREATE TABLE jobs (id);\nCREATE TABLE hidden (id);\n", "gpu/run.py": "def f(): pass\n", "gpu/test_run.py": "from run import f\nf()\n",
      "src/q.ts": "// é 🎭\nconst s = 'né 🎭';\ndb.prepare(`\n  SELECT id FROM jobs\n  WHERE id IN (${marks})`);\ndb.prepare('DELETE FROM hidden');\ndb.prepare(`SELECT * FROM ${s}`);\nspawn('python3', [new URL('../gpu/run.py', import.meta.url).pathname]);\nreadFileSync('gpu/none.py');\n",
    }));
    const said = async (index: NativeIndex) => (await index.relations("src/q.ts")).relations.map((r) => [r.line, r.kind, r.name ?? r.module, r.status, r.path]);
    const off = await NativeIndex.open(fresh, from, new Rights());
    assert.equal(off.languages["script"], undefined);
    await assert.rejects(off.relations("src/q.ts"), code("unknown-path"));
    const index = await NativeIndex.open(fresh, from, new Rights(), { scripts: true });
    assert.deepEqual([index.sent, index.languages["script"]?.symbols, index.languages["script"]?.unreadQueries], [1, 0, 1]);
    assert.deepEqual(await said(index), [
      [4, "reads", "jobs", "resolved", "db/migrations/1.sql"], [6, "writes", "hidden", "resolved", "db/migrations/1.sql"], [7, "query", null, "unknown", null],
      [8, "starts", "../gpu/run.py", "resolved", "gpu/run.py"], [9, "path", "gpu/none.py", "unknown", null],
    ]);
    const [jobs] = (await index.lookup("jobs", { kind: "table" })).symbols, [f] = (await index.lookup("f")).symbols;
    assert.deepEqual((await index.references(jobs!.id)).references.filter((r) => r.kind === "reads").map((r) => [r.path, r.line]), [["src/q.ts", 4]]);
    const tests = await index.tests(f!.id);
    assert.deepEqual([tests.names.map((r) => [r.path, r.line, r.kind]), tests.modules, tests.complete], [[["gpu/test_run.py", 1, "import"], ["gpu/test_run.py", 2, "call"]], [], false]);
    // What the caller may not read is as unknown as what is not there.
    const guest = await NativeIndex.open(fresh, from, new Rights("guest", /sql$|run\.py$/), { scripts: true });
    assert.deepEqual((await said(guest)).map((r) => [r[0], r[3], r[4]]), [4, 6, 7, 8, 9].map((line) => [line, "unknown", null]));
    assert.equal(JSON.stringify(guest.languages).includes("migrations"), false);
  });
  await t.test("a script that is cut off anywhere is still taken", async () => {
    const text = "\ufeffconst t = `SELECT ${a} FROM é${f('DELETE FROM b')} x`, u = 'UPDATE a ' + `SET ${b}`;\nspawn('x', [new URL('./r.py', import.meta.url).pathname, 'a/\\ud83d.py']); q('SELECT 1\\\n FROM 🎭');";
    for (let cut = 0; cut <= text.length; cut++) for (const end of ["", "\n", "`", "\\"]) {
      const bytes = Buffer.from(text.slice(0, cut) + end), blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      await native.ask({ op: "put-found", project: "cuts", epoch: 1, path: "a.ts", blob, ...foundIn("a.ts", bytes), bytes: bytes.length }, bytes);
    }
  });
  await t.test("records for retrieval leave out configuration and what was dropped", async () => {
    const rights = new Rights();
    rights.now = 2;
    const { records, omitted } = await (await NativeIndex.open(native, reader, rights)).records();
    assert.deepEqual(records.map((r) => r.symbol), ["weld", "key", "main", "work", "work.id"]);
    assert.equal(records[2]!.note, "# Runs a job.");
    assert.deepEqual(omitted.map((o) => o.key), ["migrations/1.sql#old", "migrations/1.sql#old.a"]);
    assert.equal(JSON.stringify(records).includes("secret = "), false);
    const ts = { ...records[0]!, path: "src/a.ts" }, py = { ...records[0]!, symbol: "stale" };
    assert.deepEqual(mergeRecords([ts, py], records).map((r) => r.symbol), ["weld", "weld", "key", "main", "work", "work.id"]);
    assert.throws(() => mergeRecords([], [ts]), code("two-sources"));
  });
  await t.test("the measured input includes every native language and reports oversized files separately", async () => {
    const revision = repo.commit({
      "gpu/render.frag": "float shade() { return 1.0; }\n",
      "gpu/kernel.wgsl": "const LIMIT: i32 = 3;\n",
      "geometry/mesh.cc": "int area() { return 7; }\n",
      "geometry/mesh.rs": "pub fn area() -> usize { 7 }\n",
      "geometry/shape.pyi": "def volume() -> int: ...\n",
    });
    const expected = new Map<string, [string, string, string]>([
      ["gpu/render.frag", ["glsl", "shade", "function"]], ["gpu/kernel.wgsl", ["wgsl", "LIMIT", "constant"]],
      ["geometry/mesh.cc", ["cpp", "area", "function"]], ["geometry/mesh.rs", ["rust", "area", "function"]],
      ["geometry/shape.pyi", ["python", "volume", "function"]],
    ]);
    const scope = new Rights();
    scope.now = 2;
    const index = await NativeIndex.open(native, repo.reader(revision), scope);
    const examples = (await index.symbols()).filter((symbol) => expected.has(symbol.path));
    assert.equal(examples.length, 5);
    for (const symbol of examples) {
      assert.deepEqual([symbol.language, symbol.name, symbol.kind], expected.get(symbol.path));
      assert.equal(symbol.nameLine, 1);
      assert.ok(index.textOf(symbol).includes(symbol.name));
    }
    const run = spawnSync(process.execPath, ["bin/run.mjs", "scripts/measure-native-index.ts", repo.dir, "--commit", revision], {
      encoding: "utf8", env: { ...process.env, SCENO_INDEX_BIN: binary },
    });
    assert.equal(run.status, 0, run.stderr);
    const receipt = JSON.parse(run.stdout) as { files: number; oversizeFiles: number; languages: Record<string, { files: number }> };
    assert.deepEqual([receipt.files, receipt.oversizeFiles, Object.values(receipt.languages).reduce((sum, language) => sum + language.files, 0)], [11, 1, 12]);
  });
  await t.test("native call traversal uses symbol identity, bounded hops and frozen Git lines", async (t) => {
    const repo = new SyntheticRepo(), native = await NativeIndexProcess.start(binary);
    t.after(() => { native.close(); repo.remove(); });
    const route = "exhibition/route.py", cues = "exhibition/cue.py";
    const commit = repo.commit({
      [route]: "from exhibition.cue import stage\n\ndef entry():\n    stage()\n\nentry()\n",
      [cues]: "from exhibition.missing import fallback\n\ndef stage():\n    finish()\n    fallback()\n\ndef finish():\n    stage()\n",
      "unrelated.py": "def stage():\n    pass\n",
      "native.rs": "pub fn native_root() {}\n",
    });
    const rights = new Rights(), index = await NativeIndex.open(native, repo.reader(commit), rights);
    const [entry] = (await index.lookup("entry", { path: route })).symbols;
    const [stage] = (await index.lookup("stage", { path: cues })).symbols;
    const [finish] = (await index.lookup("finish", { path: cues })).symbols;

    const outgoing = await index.callGraph("entry", { commit, direction: "callees", depth: 10 });
    const describe = ({ caller, callee, status, source }: typeof outgoing.sites[number]) => [
      caller, callee, status, source.path, source.startLine, index.quote(source),
    ];
    assert.deepEqual(outgoing.sites.map(describe), [
      [entry!.id, stage!.id, "resolved", route, 4, "    stage()"],
      [stage!.id, finish!.id, "resolved", cues, 4, "    finish()"],
      [stage!.id, null, "unknown", cues, 5, "    fallback()"],
      [finish!.id, stage!.id, "resolved", cues, 8, "    stage()"],
    ]);
    assert.equal(outgoing.complete, false);
    assert.equal(outgoing.truncated, false);
    for (const { source } of outgoing.sites) {
      assert.equal(source.commit, commit);
      assert.equal(source.blob, repo.reader(commit).entry(source.path)?.blob);
      assert.equal(source.startLine, source.endLine);
    }
    const incoming = await index.callGraph("stage", { commit, path: cues, direction: "callers", depth: 3 });
    assert.deepEqual(incoming.sites.map(describe), [
      [finish!.id, stage!.id, "resolved", cues, 8, "    stage()"],
      [entry!.id, stage!.id, "resolved", route, 4, "    stage()"],
      [stage!.id, finish!.id, "resolved", cues, 4, "    finish()"],
      [null, entry!.id, "resolved", route, 6, "entry()"],
    ]);
    const options = { commit, direction: "callees" } as const;
    assert.deepEqual((await index.callGraph("entry", options)).sites, outgoing.sites.slice(0, 1));
    assert.equal((await index.callGraph("entry", { ...options, depth: 3, nodes: 1 })).truncated, true);
    const capped = await index.callGraph("entry", { ...options, depth: 3, sites: 1 });
    assert.deepEqual([capped.sites, capped.truncated], [outgoing.sites.slice(0, 1), true]);
    await assert.rejects(index.callGraph("stage", options), code("ambiguous-symbol"));
    await assert.rejects(index.callGraph("deleted", options), code("unknown-symbol"));
    await assert.rejects(index.callGraph("native_root", options), code("unsupported-language"));
    await assert.rejects(index.callGraph("entry", { ...options, depth: 999 }), code("invalid-limit"));
    const next = repo.commit({ [route]: "def revised(): pass\n" });
    await assert.rejects(index.callGraph("entry", { ...options, commit: next }), code("stale-revision"));
    const current = await NativeIndex.open(native, repo.reader(next), rights);
    assert.throws(() => current.quote(outgoing.sites[0]!.source), code("stale-revision"));
    await assert.rejects(current.callGraph("entry", { ...options, commit: next }), code("unknown-symbol"));
    rights.denied = /cue\.py$/;
    await assert.rejects(index.callGraph("entry", options), code("access-withdrawn"));
  });
});

test("another build, no build and a program that misbehaves all refuse", async (t) => {
  await assert.rejects(NativeIndexProcess.start("/nonexistent/sceno-index"), code("native-unavailable"));
  const dir = mkdtempSync(join(tmpdir(), "sceno-native-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const program = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p; };
  await assert.rejects(NativeIndexProcess.start(program("a", "exit 0"), { sha256: "0".repeat(64) }), code("native-build-mismatch"));
  for (const [name, body, want] of [["exits", "exit 3", "native-stopped"], ["noise", "echo nonsense; sleep 5", "native-protocol"], ["two", "read x; printf '{\"ok\":true}\\n{\"ok\":true}\\n'; sleep 5", "native-protocol"], ["other", "read x; echo '{\"ok\":true,\"contract\":\"x\"}'; sleep 5", "native-contract"], ["hangs", "exec sleep 30", "native-timeout"]] as const)
    await t.test(name, async () => { await assert.rejects(NativeIndexProcess.start(program(name, body), { timeoutMs: 1000 }), code(want)); });
});

test("the record type is the one of the compiler index", () => {
  const r: RetrievalSymbol = { symbol: "a", kind: "function", signature: "", path: "a.py", startLine: 1, endLine: 1, blob: "", commit: "", text: "a", stale: false, note: "", header: "" };
  assert.deepEqual(mergeRecords([r], []), [r]);
});

test("what a script says to other languages is found by its syntax", () => {
  const read = (text: string, path = "a/b.ts") => {
    const bytes = Buffer.from(text), { found, partial } = foundIn(path, bytes);
    assert.equal(partial, false);
    return found.map((f) => (f.as === "text" ? f.parts.map((p) => (p ? bytes.subarray(...p).toString() : null)) : `${f.starts ? "starts" : "path"} ${f.from} ${f.path}`));
  };
  const cases: [string, unknown[]][] = [
    ["q('é🎭'); q('SELECT 1 FROM é')", [["SELECT 1 FROM é"]]],
    ["q(`SELECT ${a} FROM ${b('DELETE FROM x')} y`)", [["SELECT ", null, " FROM ", null, " y"]]],
    ["q('SELECT a ' + (more ? 'x' : 'y') + ` FROM ${t}`)", [["SELECT a ", null, " FROM ", null, ""]]],
    ["q(('UPDATE a ' + 'SET b' as string))", [["UPDATE a ", "SET b"]]],
    ["// 'SELECT 1 FROM a'\nconst s = 'x SELECT 1 FROM a', r = /'SELECT 1 FROM a'/", []],
    ["type T = 'none'; const u = 'Select one of these';", []],
    ["const here = dirname(fileURLToPath(import.meta.url)); readFileSync(join(here, '..', 'x.wgsl'))", ["path folder ./.", "path folder ../x.wgsl"]],
    ["const at = import.meta.dirname; join(at, 'x.py'); resolve(at, '/etc/x.py'); join(at, name)", ["path folder ./x.py"]],
    ["function f(at) { join(at, 'x.py') }\nconst at = import.meta.dirname;", []],
    ["let at = import.meta.dirname; join(at, 'x.py')", []],
    ["new URL('https://a.b/x.py', import.meta.url); new URL('./x.py?raw', import.meta.url); new URL('./x.py', base)", []],
    ["import w from './w.wgsl?raw'; import './w.wgsl';", ["path folder ./w.wgsl"]],
    ["spawn('python3', ['tools/run.py', '--out', '/tmp/x.py']); log('tools/run.py')", ["starts anywhere tools/run.py"]],
    ["fileURLToPath(import.meta.url); new URL('\\ud83d.py', import.meta.url)", []],
  ];
  for (const [text, wanted] of cases) assert.deepEqual(read(text), wanted, text);
  assert.deepEqual(read("const a = <p title='x'>{q('SELECT 1 FROM t')}</p>;", "a.tsx"), [["SELECT 1 FROM t"]]);
});

test("a hostile script costs only itself", () => {
  const read = (text: string) => { const t = performance.now(), r = foundIn("a.ts", Buffer.from(text)); assert.ok(performance.now() - t < 20_000); return r; };
  for (const text of [`q('SELECT 1 FROM a');${"(".repeat(200_000)}`, `q('SELECT 1 FROM a');${"[".repeat(200_000)}`]) assert.deepEqual(read(text), { found: [], partial: true });
  const many = read("q('SELECT 1 FROM a');".repeat(48_000)), sum = read(`q('SELECT 1 FROM a'${"+x".repeat(300_000)})`), paths = read("new URL('./x.py', import.meta.url);".repeat(20_000));
  assert.deepEqual([many.found.length, many.partial, sum.partial, paths.partial], [48_000, false, true, true]);
  for (const r of [many, sum, paths]) assert.ok(JSON.stringify(r).length < 8 * 1024 * 1024);
});
