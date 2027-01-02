import assert from "node:assert/strict";
import { test } from "node:test";
import { chain, linksFrom, partsOf, type Link, type Links } from "../../src/retrieval/chain.ts";
import type { Evidence, NativeAnswer } from "../../src/retrieval/native.ts";
import { SHA } from "./fixtures.ts";

const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
/** A search that gives fixed scores for each text it is asked. `hidden` can't be read and is never among its hits. */
function world(scores: Record<string, Record<string, number>>, { hidden = [], weak = [], named = [] }: { hidden?: string[]; weak?: string[]; named?: string[] } = {}) {
  const gone = new Set(hidden), asked: string[] = [], state = { withdrawn: false, stale: false, onSearch: (_: string) => {} };
  const read = (id: string) => (gone.has(id) || state.withdrawn ? null : { id, text: `text of ${id}`, locator: { source: `${id}.ts`, startLine: 1, endLine: 1, revision: SHA }, version: SHA });
  return {
    gone, asked, state,
    search: {
      of: { project: "p", principal: "me", commit: SHA }, read,
      still: async () => { if (state.withdrawn) throw Object.assign(new Error("gone"), { code: "access-withdrawn" }); if (state.stale) throw Object.assign(new Error("old"), { code: "stale-commit" }); },
      search: async (text: string): Promise<NativeAnswer> => {
        asked.push(text);
        const hits = Object.entries(scores[text] ?? {}).filter(([id]) => read(id)).sort(([, a], [, b]) => b - a).map(([id, lexical], i) => ({ ...read(id)!, rank: i + 1, named: named.includes(id), differs: [], lexical, cosine: null }));
        state.onSearch(text);
        return { support: weak.includes(text) ? "weak" : "sufficient", barred: null, hits, evidence: {} as Evidence, named: 0, unknownNames: 0 };
      },
    },
  };
}
const links = (...edges: [string, string, string][]): Links => linksFrom(edges.map(([from, kind, to]): Link => ({ from, kind, to })), SHA);
const ids = (a: { hits: readonly { id: string }[] }) => a.hits.map((h) => h.id);

test("a question is taken apart only where it has several parts that say something", () => {
  assert.deepEqual(partsOf("What sets the beam angle? Where is the dimmer level clamped?"), ["What sets the beam angle?", "Where is the dimmer level clamped?"]);
  assert.deepEqual(partsOf("How is the cue delayed and what happens after a failed delivery?"), ["How is the cue delayed", "what happens after a failed delivery?"]);
  for (const one of ["How is a length turned into feet?", "Why? And how?", ""]) assert.deepEqual(partsOf(one), [], one);
});

test("a hit found by a link says by which one, and keeps its own citation", async () => {
  const w = world({ "how is a cue delayed": { cue: 4, lamp: 2 } }), a = await chain(w.search, links(["cue", "uses", "clock"], ["tick", "column-of", "clock"]), "how is a cue delayed");
  assert.deepEqual(ids(a), ["cue", "lamp", "clock"]);
  assert.deepEqual(a.hits[2]!.why, { by: "link", path: [{ from: "cue", kind: "uses", to: "clock" }] });
  assert.deepEqual([a.hits[2]!.locator.source, a.hits[2]!.version], ["clock.ts", SHA]);
  const far = await chain(w.search, links(["cue", "uses", "clock"], ["tick", "column-of", "clock"]), "how is a cue delayed", { hops: 2 });
  assert.deepEqual(far.hits.at(-1)!.why, { by: "link", path: [{ from: "cue", kind: "uses", to: "clock" }, { from: "tick", kind: "column-of", to: "clock" }] });
});

test("relations of a scene are followed in the same way", async () => {
  const w = world({ "what does the lamp on the truss light": { "lamp-1": 3 } });
  const a = await chain(w.search, links(["lamp-1", "hangs-on", "truss-1"], ["lamp-1", "lights", "pillar-1"], ["cue-4", "drives", "lamp-1"]), "what does the lamp on the truss light");
  assert.deepEqual(new Set(ids(a)), new Set(["lamp-1", "truss-1", "pillar-1", "cue-4"]));
});

test("a hidden text is as if it did not exist: no path, no weight, no count", async () => {
  const edges: [string, string, string][] = [["cue", "uses", "clock"], ["cue", "uses", "secret"], ["secret", "uses", "far"], ["clock", "uses", "secret"]], q = "how is a cue delayed", scores = { [q]: { cue: 4, lamp: 0.2, secret: 9 } };
  const hidden = await chain(world(scores, { hidden: ["secret"] }).search, links(...edges), q, { hops: 3, degree: 1 });
  const never = await chain(world({ [q]: { cue: 4, lamp: 0.2 } }).search, links(["cue", "uses", "clock"]), q, { hops: 3, degree: 1 });
  assert.deepEqual(hidden, never);
  assert.ok(!JSON.stringify(hidden).includes("secret") && !ids(hidden).includes("far"));
});

test("a right that ends on the way ends the answer", async () => {
  const q = "What sets the beam angle? Where is the dimmer level clamped?", scores = { [q]: { cue: 4, lamp: 2 } };
  const all = world(scores);
  all.state.onSearch = (text) => { if (text.startsWith("Where")) all.state.withdrawn = true; };
  await assert.rejects(chain(all.search, links(["cue", "uses", "clock"]), q), code("access-withdrawn"));
  // The texts may still be read, but the commit is no longer the head.
  const old = world(scores);
  old.state.onSearch = () => { old.state.stale = true; };
  await assert.rejects(chain(old.search, links(["cue", "uses", "clock"]), q), code("stale-commit"));
  const one = world(scores);
  one.state.onSearch = (text) => { if (text.startsWith("Where")) one.gone.add("cue"); };
  await assert.rejects(chain(one.search, links(["cue", "uses", "clock"]), q), code("access-withdrawn"));
});

test("links of another commit are refused before anything is asked", async () => {
  const w = world({});
  await assert.rejects(chain(w.search, { ...links(), version: "b".repeat(40) }, "how is a cue delayed"), code("stale-links"));
  assert.deepEqual(w.asked, []);
});

test("a link never makes an answer sufficient, and one weak part keeps a question weak", async () => {
  const q = "What sets the beam angle? Where is the dimmer level clamped?", [one, two] = partsOf(q) as [string, string], scores = { [q]: { cue: 1 }, [one]: { cue: 1 }, [two]: { lamp: 1 } };
  const support = async (weak: string[], over = {}) => (await chain(world(scores, { weak }).search, links(["cue", "uses", "clock"]), q, over)).support;
  assert.deepEqual([await support([]), await support([q]), await support([q, two]), await support([q], { parts: 1 }), await support([q], { parts: 0 })], ["sufficient", "sufficient", "weak", "weak", "weak"]);
  assert.equal((await chain(world({ x: { cue: 1 } }, { weak: ["x"] }).search, links(["cue", "uses", "clock"]), "x")).support, "weak");
});

test("every limit holds, and what it leaves out is said", async () => {
  const q = "how is a cue delayed", many = Array.from({ length: 40 }, (_, i): [string, string, string] => ["cue", "uses", `t${i}`]);
  const w = () => world({ [q]: { cue: 4 } }).search;
  const few = await chain(w(), links(...many), q, { limit: 200, texts: 10 });
  assert.deepEqual([few.hits.length, few.cut], [10, true]);
  assert.equal((await chain(w(), links(...many), q, { limit: 200 })).hits.length, 41);
  // Too many point at `hub`, so nobody is led there. A circle ends.
  assert.deepEqual(ids(await chain(w(), links(["cue", "uses", "hub"], ...many.map(([, k], i): [string, string, string] => [`u${i}`, k, "hub"])), q)), ["cue"]);
  assert.deepEqual(ids(await chain(w(), links(["cue", "uses", "a"], ["a", "uses", "b"], ["b", "uses", "cue"]), q, { hops: 3 })).sort(), ["a", "b", "cue"]);
  const long = world({}), five = "What sets the angle? Where is the level clamped? How is the cue delayed? Which clock ticks? Who reads the plan?";
  assert.deepEqual([(await chain(long.search, links(), five)).cut, long.asked.length], [true, 5]);
  for (const bad of [{ hops: 4 }, { parts: 9 }, { seeds: -1 }, { texts: 1.5 }, { limit: 0 }]) await assert.rejects(chain(w(), links(), q, bad), code("invalid-limit"));
});

test("a named declaration stays in front, and the order of the links changes nothing", async () => {
  const q = "how is a cue delayed", edges: [string, string, string][] = [["cue", "uses", "a"], ["cue", "uses", "b"], ["lamp", "uses", "b"]];
  const one = await chain(world({ [q]: { cue: 4, lamp: 3 } }, { named: ["lamp"] }).search, links(...edges), q), two = await chain(world({ [q]: { cue: 4, lamp: 3 } }, { named: ["lamp"] }).search, links(...edges.toReversed()), q);
  assert.deepEqual([ids(one)[0], one], ["lamp", two]);
});

test("every traversal hop checks current authority before reading neighboring evidence", async () => {
  const q = "how is a cue delayed";
  const w = world({ [q]: { cue: 4 } });
  let checks = 0;
  const search = { ...w.search, still: async () => {
    if (++checks === 2) throw Object.assign(new Error("withdrawn between hops"), { code: "access-withdrawn" });
  } };
  const graph = links(["cue", "uses", "clock"], ["clock", "uses", "tick"]);
  const expanded: string[] = [];
  await assert.rejects(chain(search, { ...graph, of: (id) => {
    expanded.push(id);
    return graph.of(id);
  } }, q, { hops: 2 }), code("access-withdrawn"));
  assert.equal(checks, 2);
  assert.deepEqual(expanded, ["cue", "clock"]);
});

test("a budget that returns no citations cannot support an answer", async () => {
  const q = "how is a cue delayed";
  const answer = await chain(world({ [q]: { cue: 4 } }).search, links(), q, { texts: 0 });
  assert.equal(answer.support, "weak");
  assert.deepEqual(answer.hits, []);
  assert.equal(answer.cut, true);
});

test("an index of a hub keeps every incident link and ignores self-links", () => {
  const edges = Array.from({ length: 3_000 }, (_, i): Link => ({ from: "hub", kind: "uses", to: `leaf-${i}` }));
  const built = linksFrom([...edges.toReversed(), { from: "hub", kind: "uses", to: "hub" }], SHA);
  assert.equal(built.of("hub").length, edges.length);
  assert.deepEqual(built.of("leaf-3"), [edges[3]]);
  assert.deepEqual(built.of("hub"), linksFrom(edges, SHA).of("hub"));
});

test("every recognized part must retain the evidence the search judged", async () => {
  const q = "What fixes the beam angle? How does the dimmer clamp the level?";
  const [angle, dimmer] = partsOf(q) as [string, string];
  const scores = { [q]: { geometry: 4 }, [angle]: { geometry: 4 }, [dimmer]: { lighting: 4 } };
  const graph = links(["geometry", "uses", "lighting"]);
  const both = await chain(world(scores).search, graph, q, { limit: 2 });
  assert.equal(both.support, "sufficient");
  assert.deepEqual(ids(both), ["geometry", "lighting"]);
  const clipped = await chain(world(scores).search, graph, q, { limit: 1 });
  assert.equal(clipped.support, "weak");
  assert.deepEqual(ids(clipped), ["geometry"]);

  // A related source found by a link does not replace a missing part's direct evidence.
  const missing = await chain(world({ ...scores, [dimmer]: {} }).search, graph, q);
  assert.deepEqual(ids(missing), ["geometry", "lighting"]);
  assert.equal(missing.support, "weak");
  assert.equal((await chain(world(scores, { weak: [dimmer] }).search, graph, q)).support, "weak");
});

test("reranked or truncated citations cannot substitute for the whole question's judged hits", async () => {
  const q = "What sets the cue clock?";
  const w = world({ [q]: { cue: 4, clock: 3, hardware: 2 } });
  const result = await chain(w.search, links(), q, { limit: 2 });
  assert.deepEqual(ids(result), ["cue", "clock"]);
  assert.equal(result.support, "weak");
  assert.equal((await chain(w.search, links(), q, { limit: 3 })).support, "sufficient");
});

test("hub rejection stops after enough authorized incident links", async () => {
  const q = "How is a cue delayed?", w = world({ [q]: { cue: 4 } }, { hidden: ["hidden"] });
  const leaves = Array.from({ length: 1_000 }, (_, i): [string, string, string] => ["hub", "uses", `leaf-${i}`]);
  const read: string[] = [];
  const answer = await chain({ ...w.search, read: (id) => { read.push(id); return w.search.read(id); } },
    links(["cue", "uses", "hub"], ["hidden", "uses", "hub"], ...leaves), q, { degree: 2 });
  assert.deepEqual(ids(answer), ["cue"]);
  // Only three visible neighbors are needed to prove that the configured limit of two is exceeded.
  assert.deepEqual(read, ["hub", "cue", "hidden", "leaf-0", "leaf-1", "cue"]);
});
