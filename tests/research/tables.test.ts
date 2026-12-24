import assert from "node:assert/strict";
import { test } from "node:test";
import { readArchive } from "../../src/research/archive.ts";
import { parseTable } from "../../src/research/tables.ts";
import { zip } from "./fixtures.ts";

const parse = (format: Parameters<typeof parseTable>[0], text: string) => parseTable(format, Buffer.from(text));
const refuses = (fn: () => unknown, code: string) => assert.throws(fn, { code });

test("quoted separators, quotes and line breaks stay inside one cell and keep the starting line", () => {
  const t = parse("csv", 'id,note\r\nA,"one, ""two""\nthree"\r\n\r\nB,last');
  assert.deepEqual(t.rows, [{ line: 2, cells: ["A", 'one, "two"\nthree'], malformed: null }, { line: 5, cells: ["B", "last"], malformed: null }]);
});

test("a bad row is kept with its reason and the rows around it survive", () => {
  const t = parse("tsv", 'id\tnote\nA\tok\nB\nC\t=SUM(A1)\nD\tx"y\nE\tok\n');
  assert.deepEqual(t.rows.map((r) => [r.cells[0], r.malformed]), [["A", null], ["B", "column-count"], ["C", "formula-cell"], ["D", "stray-quote"], ["E", null]]);
});

test("a table whose structure is unclear is refused whole", () => {
  refuses(() => parse("tsv", ""), "ambiguous-header");
  refuses(() => parse("tsv", "id\tid\nA\tB"), "ambiguous-header");
  refuses(() => parse("csv", 'id\n"open'), "unterminated-quote");
  refuses(() => parseTable("tsv", Buffer.from([0x69, 0xff])), "not-utf8");
  refuses(() => parse("text", "PK\0\x03"), "binary-content");
  refuses(() => parseTable("text", Buffer.alloc(4 * 1024 ** 2 + 1, 97)), "source-too-large");
});

test("a byte order mark does not become part of the first column name", () => {
  assert.deepEqual(parse("tsv", "\ufeffid\nA").header, ["id"]);
});

test("JSON rows must be flat and complete", () => {
  const t = parse("json", '[{"id":"A","n":1},{"id":"B"},{"id":"C","n":{"x":1}},7]');
  assert.deepEqual(t.rows.map((r) => r.malformed), [null, "missing-field", "nested-value", "not-an-object"]);
  assert.deepEqual(t.rows[0]?.cells, ["A", "1"]);
  refuses(() => parse("json", '{"id":1}'), "json-not-a-list");
  refuses(() => parse("json", "[{]"), "json-syntax");
});

test("Markdown takes exactly one table, outside code fences", () => {
  const one = "# T\n\n| id | note |\n| --- | --- |\n| A | a \\| b |\n| B |\n\nend\n";
  assert.deepEqual(parse("markdown", one).rows, [{ line: 5, cells: ["A", "a | b"], malformed: null }, { line: 6, cells: ["B"], malformed: "column-count" }]);
  refuses(() => parse("markdown", `${one}\n| x | y |\n|---|---|\n`), "ambiguous-table");
  refuses(() => parse("markdown", "```\n| x | y |\n|---|---|\n```\n"), "no-table");
});

test("document text becomes paragraphs with their first line", () => {
  assert.deepEqual(parse("text", "\none\ntwo\n\n=not a formula\n").rows.map((r) => [r.line, r.cells[0], r.malformed]), [[2, "one\ntwo", null], [5, "=not a formula", null]]);
});

test("archives: a good member is read, unsafe or damaged ones are refused", () => {
  const data = Buffer.from("id\nA\n");
  assert.equal(readArchive(zip({ "dir/a.tsv": data })).get("dir/a.tsv")?.read().toString(), "id\nA\n");
  for (const name of ["../a", "/a", "a/../b", "a\\b", "C:/a", ".hidden"]) refuses(() => readArchive(zip({ [name]: data })), "archive-unsafe-path");
  refuses(() => readArchive(zip({ "a.tsv": data, "A.tsv": data })), "archive-duplicate-member");
  refuses(() => readArchive(zip({ a: [data, { mode: 0o120777 }] })), "archive-special-file");
  refuses(() => readArchive(zip({ a: [data, { flags: 1 }] })), "archive-encrypted");
  refuses(() => readArchive(zip({ a: [data, { method: 12 }] })), "archive-method");
  refuses(() => readArchive(zip({ a: [data, { localName: "b" }] })), "archive-malformed");
  refuses(() => readArchive(zip({ a: Buffer.alloc(1_000_000) })), "archive-expansion");
  refuses(() => readArchive(zip({ a: [data, { corrupt: true }] })).get("a")?.read(), "archive-corrupt-member");
  refuses(() => readArchive(zip({ a: [data, { claimedSize: 3 }] })).get("a")?.read(), "archive-corrupt-member");
  // A second member hidden inside the first one's stored bytes.
  const inner = zip({ b: data });
  refuses(() => readArchive(zip({ a: [inner, { method: 0 }], b: [data, { offset: 31 }] })), "archive-overlap");
  const good = zip({ a: data });
  refuses(() => readArchive(good.subarray(0, good.length - 1)), "archive-malformed");
  refuses(() => readArchive(Buffer.from("not a zip")), "archive-malformed");
});
