import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { mergeRecords, NativeIndex, NativeIndexProcess, type NativeScope } from "../../src/index/native.ts";
import type { RetrievalSymbol } from "../../src/index/retrieval-records.ts";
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
  now = 1; readonly project = "p"; readonly principal: string; readonly denied: RegExp;
  constructor(principal = "me", denied = /^$/) { this.principal = principal; this.denied = denied; }
  epoch(): number { return this.now; }
  allowed({ path }: { path: string }): boolean { return !this.denied.test(path); }
}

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
