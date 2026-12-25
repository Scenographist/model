import assert from "node:assert/strict";
import { test } from "node:test";
import { noteAbove } from "../../src/index/retrieval-records.ts";

const above = (lines: string[], path = "a.ts") => noteAbove([...lines, "function g() {}"], lines.length + 1, path);

test("a note is the comment right above, whole", () => {
  assert.equal(above(["code();", "// one", "// two"]), "// one\n// two");
  assert.equal(above(["code();", "/**", " * Paths under /api/admin/*.", " */"]), "/**\n * Paths under /api/admin/*.\n */");
  assert.equal(above(["/** short */"]), "/** short */");
  assert.equal(above(["# why", "x"], "a.py"), "");
  assert.equal(above(["# why"], "a.py"), "# why");
  assert.equal(above(["-- why"], "a.sql"), "-- why");
  assert.equal(above([]), "");
});

test("a neighbour's code is never taken for a comment", () => {
  for (const lines of [["function denied() { payroll(); } /* x */"], ["#secretKey = loadBilling();"], ["--count;"], ["payroll();", "x */"], ["payroll(); /* a", " * b */"],
    ["/* a */ payroll(); /* b */"], ["/* a */ payroll(); /* b", " c */"], ["/* a", " * b */ payroll(); /* c */"]]) assert.equal(above(lines), "", lines.join("|"));
});

test("a file full of closing marks is read in time", () => {
  const lines = Array.from({ length: 50_000 }, (_, i) => `function f${i}() {} // */`), started = performance.now();
  for (let i = 1; i <= lines.length; i++) noteAbove(lines, i, "a.ts");
  assert.ok(performance.now() - started < 2_000);
});
