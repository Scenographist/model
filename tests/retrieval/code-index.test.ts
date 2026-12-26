import assert from "node:assert/strict";
import { test } from "node:test";
import { CodeIndex, stem, tokens } from "../../src/retrieval/code-index.ts";
import { type Chunk, intact, type SymbolRecord, symbolChunks } from "../../src/retrieval/corpus.ts";
import { RetrievalEngine, type Query } from "../../src/retrieval/engine.ts";
import { IDEAS } from "../../src/retrieval/glossary.ts";
import { allow, FakeAdmission, SHA } from "./fixtures.ts";

const record = (path: string, symbol: string, text: string, more: Partial<SymbolRecord> = {}): SymbolRecord =>
  ({ symbol, kind: "function", signature: symbol, path, startLine: 3, endLine: 2 + text.split("\n").length, blob: "b".repeat(40), commit: SHA, text, stale: false, note: "", header: "", ...more });
const RECORDS = [
  record("shared/light/fixture.ts", "dimmerCurve", "export function dimmerCurve(level: number) {\n  return level ** 2;\n}", { note: "// Fixtures follow a square law." }),
  record("shared/light/fixture.ts", "FixtureRow", "export interface FixtureRow { level: number }", { kind: "interface" }),
  record("worker/auth/session.ts", "getSession", "export async function getSession(db: Db) {\n  // An expired session is deleted when it is read.\n  return db.first();\n}"),
  record("worker/lib/rows.ts", "readRow", "export function readRow(x: unknown) { return x; }"),
  record("worker/services/longest.ts", "handleEverything", `export function handleEverything() {\n${Array.from({ length: 400 }, (_, i) => `  step${i}(value${i});`).join("\n")}\n  // A person who shares a scene with a colleague gets a notice.\n  notifyColleague();\n}`),
  record("worker/services/notify.ts", "notifyColleague", "export function notifyColleague() { return 1; }"),
];
const build = (records: readonly SymbolRecord[]) => symbolChunks(records, { project: "synthetic", license: null, classification: ["public"], context: true });
const CHUNKS = build(RECORDS);
const scope = { principal: "p1", project: "synthetic", purpose: "retrieval" as const, commit: SHA };
// In so few declarations every word is common, so the bar for support has to be off.
const engine = (chunks: readonly Chunk[], minimumSupport = 0) => new RetrievalEngine({ chunks, arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(chunks), now: () => 0, minimumSupport });
const names = (chunks: readonly Chunk[], text: string, more: Partial<Query> = {}) => engine(chunks).query({ ...scope, text, ...more }).hits.map((h) => chunks.find((c) => c.textDigest === h.textDigest)?.keys[0]);

test("words are cut from names, and forms of one word share a stem", () => {
  assert.deepEqual(tokens("getHTTPSession of worker/auth.ts"), ["http", "session", "worker", "auth", "ts"]);
  for (const forms of [["cancel", "cancelled", "cancels", "cancelling"], ["expire", "expired", "expires"], ["copy", "copies"], ["rotate", "rotates", "rotating"]]) assert.equal(new Set(forms.map(stem)).size, 1, forms.join());
  assert.notEqual(stem("scene"), stem("screen"));
});

test("a question that shares no word with the code finds it", () => {
  assert.equal(names(CHUNKS, "How does the brightness of a lamp go down?")[0], "dimmerCurve");
  assert.equal(names(CHUNKS, "What happens to a login that has run out, is it erased?")[0], "getSession");
});

test("the comment above a declaration finds it and is never returned", () => {
  const { hits } = engine(CHUNKS).query({ ...scope, text: "Which law do the fixtures follow, a square one?" });
  assert.match(hits[0]?.text ?? "", /^export function dimmerCurve/);
  assert.ok(!JSON.stringify(hits).includes("square law"));
});

test("one line in a long function is found, and so is what it calls", () => {
  const found = names(CHUNKS, "Who gets a notice when a person shares a scene with a colleague?");
  assert.deepEqual(new Set(found.slice(0, 2)), new Set(["handleEverything", "notifyColleague"]));
});

test("a name that is spelled out leads, whatever else fits", () => {
  assert.equal(names(CHUNKS, "Does readRow delete an expired session?")[0], "readRow");
});

test("a question without any support gets nothing", () => {
  for (const text of ["Which volcano erupted near Reykjavik?", "the of and", "?"]) assert.deepEqual(engine(CHUNKS).query({ ...scope, text }), { status: "insufficient-evidence", hits: [] }, text);
  const thin = "Which volcano near Reykjavik has a lamp on its summit in winter?";
  assert.equal(names(CHUNKS, thin)[0], "dimmerCurve");
  assert.equal(engine(CHUNKS, 0.13).query({ ...scope, text: thin }).status, "insufficient-evidence");
});

test("a filter leaves the rest out before ranking", () => {
  assert.ok(names(CHUNKS, "expired session level", { filter: { paths: ["shared/"] } }).every((n) => n === "dimmerCurve" || n === "FixtureRow"));
  assert.deepEqual(names(CHUNKS, "expired session", { filter: { kind: "claim" } }), []);
  assert.deepEqual(names(CHUNKS, "expired session", { filter: { domains: ["worker"] } })[0], "getSession");
  // The same engine does not mix the answers of two filters.
  const e = engine(CHUNKS), ask = (paths: string[]) => e.query({ ...scope, text: "session fixture", filter: { paths } }).hits.map((h) => h.locator.source.split("/")[0]);
  assert.deepEqual([new Set(ask(["shared/"])), new Set(ask(["worker/"]))], [new Set(["shared"]), new Set(["worker"])]);
});

test("a declaration that is not allowed moves nothing, not even through what it uses", () => {
  const denied = build([record("worker/secret.ts", "hiddenLamp", "export function hiddenLamp() { dimmerCurve(1); getSession(); } // lamp brightness login", { note: "// brightness brightness session" })]);
  const both = new RetrievalEngine({ chunks: [...CHUNKS, ...denied], arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(CHUNKS), now: () => 0, minimumSupport: 0 });
  for (const text of ["How bright is the lamp?", "login that has expired", "hiddenLamp"]) assert.deepEqual(both.query({ ...scope, text }), engine(CHUNKS).query({ ...scope, text }), text);
});

test("the context is part of what is admitted", () => {
  const c = CHUNKS[0] as Chunk;
  assert.ok(intact(c));
  assert.ok(!intact({ ...c, context: { kind: "function", note: "// lamp lamp lamp", header: "" } }));
});

test("the order does not depend on the order of the input, and odd input is survived", () => {
  const text = "How does the brightness of a lamp follow the level?";
  assert.deepEqual(new CodeIndex([...CHUNKS].reverse()).search(text, 9, 0), new CodeIndex(CHUNKS).search(text, 9, 0));
  assert.deepEqual(new CodeIndex([]).search(text, 9, 0), []);
  for (const odd of ["constructor __proto__ toString", "a".repeat(4_000), "🎭 舞台", "\0"]) assert.ok(Array.isArray(new CodeIndex(CHUNKS).search(odd, 9, 0)));
});

test("the glossary holds plain words and no name from the product", () => {
  for (const idea of IDEAS) { assert.ok(idea.length >= 2); for (const w of idea) assert.match(w, /^[a-z][a-z0-9]+$/); }
});

test("one very long word does not hold up the index", () => {
  const started = performance.now();
  new CodeIndex(build([record("shared/data.ts", "BLOB", `export const BLOB = "${"a".repeat(30_000)}";`)]));
  assert.ok(performance.now() - started < 1_000);
  assert.equal(stem("a".repeat(100)), "a".repeat(100));
});

test("without the context a chunk is what it always was", () => {
  const plain = symbolChunks(RECORDS, { project: "synthetic", license: null, classification: ["public"] });
  const bare = symbolChunks(RECORDS.map(({ note: _, header: __, ...r }) => r), { project: "synthetic", license: null, classification: ["public"] });
  assert.deepEqual(plain, bare);
  assert.ok(plain.every((c, i) => c.context === undefined && c.id !== CHUNKS[i]?.id));
});

test("what a good answer calls comes along, and one file does not fill the page", () => {
  // Two helpers fit the question equally well. The one that the best answer calls comes first, whichever it is.
  for (const called of ["grumble", "mumble"]) {
    const helpers = ["grumble", "mumble"].map((n) => record(`worker/${n}.ts`, n, `export function ${n}() { return "poster"; }`));
    const caller = record("worker/a.ts", "publishPoster", `export function publishPoster() {\n  return ${called}();\n}`);
    assert.deepEqual(names(build([caller, ...helpers]), "Where is the poster published?").slice(0, 2), ["publishPoster", called]);
  }
  const same = ["One", "Two", "Three"].map((n) => record("worker/poster.ts", `poster${n}`, `export function poster${n}() { return ${n}; }`));
  const elsewhere = record("worker/poster-wall.ts", "posterWall", "export function posterWall(size: number, colour: string) { return size + colour + 1; }");
  const places = engine(build([...same, elsewhere])).query({ ...scope, text: "poster" }).hits.map((h) => h.locator.source);
  assert.equal(places[1], "worker/poster-wall.ts", "the second of a file counts for less");
});

test("whoever holds the chunks cannot change what the engine searches or returns", () => {
  const mine = structuredClone(CHUNKS) as unknown as { text: string; project: string }[], e = engine(mine as unknown as Chunk[]), ask = () => e.query({ ...scope, text: "Is an expired session deleted?" }).hits.map((h) => h.text), before = ask();
  for (const c of mine) c.text = "forged";
  assert.ok(before.length > 0);
  assert.deepEqual(ask(), before);
  const [hit] = e.query({ ...scope, text: "Is an expired session deleted?" }).hits;
  assert.throws(() => { (hit?.locator as { source: string }).source = "forged"; });
});

test("a hit is a place to read: support says whether it holds what was asked", () => {
  // Enough declarations that a word can be rare.
  const many = build([...RECORDS, ...Array.from({ length: 60 }, (_, i) => record(`shared/other/o${i}.ts`, `other${i}`, `export function other${i}() { return ${i}; }`))]);
  const asked = (text: string, chunks: readonly Chunk[] = many) => { const a = engine(chunks).query({ ...scope, text }); return a.status === "found" ? a.support : a.status; };
  assert.equal(asked("How does the brightness of a lamp go down?"), "sufficient");
  assert.equal(asked("What happens to an expired session?"), "sufficient");
  assert.equal(asked("What does readRow give back?"), "sufficient");
  // Each finds something, and what makes the question a question is nowhere.
  for (const text of ["How is the lamp level sent to a volcano in Iceland?", "Does the lamp have a PayPal level?", "Which volcano sees the session of a lamp person?"]) assert.equal(asked(text), "weak", text);
  // Spelling out a name does not make up for the rest.
  assert.equal(asked("Does readRow melt the glacier under a volcano?"), "weak");
  // The verdict comes from what the caller may read, so a denied declaration cannot turn it.
  const secret = build([record("private/volcano.ts", "volcano", "export function volcano() { /* Iceland */ }")]);
  const all = [...many, ...secret], text = "How is the lamp level sent to a volcano in Iceland?";
  const partly = new RetrievalEngine({ chunks: all, arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(many), now: () => 0, minimumSupport: 0 });
  assert.deepEqual(partly.query({ ...scope, text }), engine(many).query({ ...scope, text }));
});

test("the share that must be held, just above and just below each limit", () => {
  // Every word is in one declaration, so all weigh the same. The first declaration holds `held` of them.
  const word = (i: number) => `zq${i}x`;
  const support = (held: number, asked: number, more: readonly string[] = []) => {
    const chunks = build([record("shared/a/first.ts", "firstOne", Array.from({ length: held }, (_, i) => word(i)).join(" ")),
      ...Array.from({ length: 100 }, (_, i) => record(`shared/b/o${i}.ts`, `other${i}`, i + held < asked ? word(i + held) : "return"))]);
    const first = chunks.find((c) => c.keys[0] === "firstOne") as Chunk;
    return new CodeIndex(chunks).sufficient([...Array.from({ length: asked }, (_, i) => word(i)), ...more].join(" "), [first.id]);
  };
  assert.deepEqual([support(6, 23), support(6, 25)], [true, false], "26% and 24% of what was asked");
  // A word that is written nowhere counts as asked for, and raises the limit.
  assert.deepEqual([support(3, 4, ["glacier"]), support(5, 8, ["glacier"])], [true, false], "57% and 54%");
  assert.equal(support(20, 20, ["glacier", "volcano"]), false, "two unknown words are too many");
});
