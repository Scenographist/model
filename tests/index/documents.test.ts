import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOf, missingReferences, type SectionFormat, sectionRecords, sectionsOf } from "../../src/index/documents.ts";
import type { SymbolIndex } from "../../src/index/index.ts";
import { Refusal } from "../../src/product/index.ts";

const split = (format: SectionFormat, text: string) => sectionsOf(format, text.split("\n")).map((s) => `${s.title}@${s.startLine}-${s.endLine}`);

test("a document is cut at its headings and nowhere else", () => {
  assert.deepEqual(split("markdown", "intro\n\n# A\ntext\n\n## B ##\n```bash\n# not a heading\n~~~\n```\nmore\n### C\n## D\n"), ["@1-1", "A@3-4", "A > B@6-11", "A > B > C@12-12", "A > D@13-13"]);
  assert.deepEqual(split("markdown", "---\ntitle: x\n# comment\n---\n# A\n"), ["@1-4", "A@5-5"]);
  assert.deepEqual(split("markdown", "````\n```\n# no\n````\n### deep\n#hash\n"), ["@1-4", "deep@5-6"]);
  // A fence that never ends hides the rest, as it does for a reader.
  assert.deepEqual(split("markdown", "# A\n```\n# B"), ["A@1-3"]);
});

test("a workflow gives one section for each job, and text in a script is no key", () => {
  assert.deepEqual(split("yaml", "# About\nname: ci\non:\n  push:\njobs:\n  # why\n  build:\n    steps:\n      - run: |\n          jobs:\n  not: this\n  test:\n    needs: build\n"),
    ["name@1-2", "on@3-4", "jobs@5-5", "jobs > build@6-10", "jobs > not@11-11", "jobs > test@12-13"]);
  assert.deepEqual(split("yaml", "a: |\n  jobs:\n  b: 1\n\"c d\": 2\n"), ["a@1-3", "c d@4-4"]);
  assert.deepEqual(split("yaml", "jobs: |\n  fake: 1\n\n  more: 2\nnext: 1\n"), ["jobs@1-4", "next@5-5"]);
});

test("settings are cut at tables and keys, with the comment above them", () => {
  assert.deepEqual(split("toml", "name = \"x\"\n\n# Exports\n[[queues.producers]]\nqueue = \"q\"\n[vars] # here\nA = \"[no]\"\n"), ["@1-1", "queues.producers@3-5", "vars@6-7"]);
  assert.deepEqual(split("json", "{\n  \"scripts\": {\n    \"dev\": \"x\"\n  },\n  \"type\": \"module\"\n}"), ["@1-1", "scripts@2-4", "type@5-6"]);
  assert.deepEqual(split("json", "{\"a\":1}"), ["@1-1"]);
  assert.deepEqual(split("script", "#!/bin/sh\nset -e\n# Starts it\nstart() {\n  x\n}\n"), ["@1-2", "start@3-6"]);
  assert.deepEqual(split("toml", "\n \n"), []);
});

test("no line with text is left out, and none is in two sections", () => {
  const text = "x\n\n# A\n\n\n## B\n```\n\n```\ny\n# C\n", lines = text.split("\n");
  for (const format of ["markdown", "yaml", "toml", "json", "script"] as const) {
    const seen = sectionsOf(format, lines).flatMap((s) => Array.from({ length: s.endLine - s.startLine + 1 }, (_, i) => s.startLine + i));
    assert.equal(new Set(seen).size, seen.length);
    lines.forEach((l, i) => assert.ok(!l.trim() || seen.includes(i + 1), `${format} ${i + 1}`));
  }
});

test("a long file is cut in time", () => {
  const lines = Array.from({ length: 100_000 }, (_, i) => (i % 2 ? `${" ".repeat(60)}#` : `# ${"a ".repeat(30)}#`)), started = performance.now();
  for (const format of ["markdown", "yaml", "toml", "json", "script"] as const) sectionsOf(format, lines);
  assert.ok(performance.now() - started < 5_000);
});

const COMMIT = "a".repeat(40);
const FILES: Record<string, { text: string; role?: string; mode?: string; names?: string[] }> = {
  ".gitignore": { text: "dist\n/deployment/*.local.json\n!deployment/keep.local.json\nworker/out/\n" },
  "package.json": { text: "{\n  \"scripts\": { \"test:unit\": \"x\" }\n}" },
  "package-lock.json": { text: "{}" },
  "worker/a.ts": { text: "one\ntwo", names: ["go"] },
  "deployment/b.toml": { text: "[a]" },
  "docs/link.md": { text: "docs/x.md", mode: "120000" },
  "docs/broken.md": { text: "\0" },
  "tests/f/data.json": { text: "{}", role: "fixture" },
  "docs/long.md": { text: `# Long\n${"x".repeat(33_000)}\n# Short\ny` },
  "docs/x.md": { text: [
    "# X", "`worker/a.ts` `worker/a.ts:2` `worker/a.ts#go` `worker/` `npm run test:unit`", "`worker/b.ts` `worker/a.ts:9` `worker/a.ts#gone`",
    "npm run test:gone and `npm run test:*`, `npm run <name>`", "`other/c.ts` `worker/*.ts` `deployment/mine.local.json` `worker/out/log.txt` `dist/x.js` `worker/name`",
  ].join("\n") },
};
const index = {
  commit: COMMIT, inventory: { files: Object.entries(FILES).map(([path, f]) => ({ path, blob: "b".repeat(40), mode: f.mode ?? "100644", role: f.role ?? "documentation", content: f.names ? "indexed" : "metadata-only" })) },
  linesOf(path: string) { const { text } = FILES[path]!; if (text === "\0") throw new Refusal("not-utf8", path); return text.split("\n"); },
  lookup: ({ name, path }: { name: string; path?: string }) => (FILES[path!]?.names?.includes(name) ? { status: "found" } : { status: "missing" }),
} as unknown as SymbolIndex;

test("what is left out is named with its reason", () => {
  const { records, omitted } = sectionRecords(index);
  assert.deepEqual(records.map((r) => `${r.path}:${r.startLine} ${r.title}`), ["deployment/b.toml:1 a", "docs/long.md:3 Long".replace("Long", "Short"), "docs/x.md:1 X", "package.json:1 ", "package.json:2 scripts"]);
  assert.deepEqual(omitted, [
    { path: "docs/broken.md", line: null, reason: "not-utf8" }, { path: "docs/link.md", line: null, reason: "not a regular file" },
    { path: "docs/long.md", line: 1, reason: "longer than 32768 characters" }, { path: "package-lock.json", line: null, reason: "generated" },
  ]);
  assert.ok(records.every((r) => r.commit === COMMIT && index.linesOf(r.path).slice(r.startLine - 1, r.endLine).join("\n") === r.text));
  assert.deepEqual(sectionRecords(index, (p) => p.startsWith("deployment/")).records.map((r) => r.path), ["deployment/b.toml"]);
  assert.deepEqual(["a.md", "b.yaml", "gpu/Dockerfile.cpu", "c.ts", "Dockerfiles/x"].map(formatOf), ["markdown", "yaml", "script", null, null]);
});

test("a name that isn't there is told with its line, and a file made by hand isn't one", () => {
  const { checked, missing } = missingReferences(index, sectionRecords(index).records);
  assert.deepEqual(missing.map((m) => `${m.path}:${m.line} ${m.names} ${m.missing}`).sort(), [
    "docs/x.md:3 worker/a.ts#gone symbol", "docs/x.md:3 worker/a.ts:9 line", "docs/x.md:3 worker/b.ts file", "docs/x.md:4 npm run test:gone script",
  ]);
  assert.ok(checked >= 9);
});
