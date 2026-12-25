// Scene questions through the real gateway (#11) and retrieval engine (#10). The model is a script: this tests the limits on it, not a model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ManualClock } from "../../../src/core/clock.ts";
import { digestJson } from "../../../src/core/digest.ts";
import { symbolChunks } from "../../../src/retrieval/corpus.ts";
import { RetrievalEngine } from "../../../src/retrieval/engine.ts";
import { Gateway } from "../../../src/runtime/gateway.ts";
import { askScene, grounded as groundedIn } from "../../../src/scene/assist/index.ts";
import type { SceneQuery } from "../../../src/scene/query/index.ts";
import { fixtureBackend, fixtureGrant, fixtureProfile } from "../../../src/testing/fixture-backend.ts";
import { records } from "../graph/support.ts";
import { needsProduct } from "../support.ts";
import { assistant, gist, without } from "../query/support.ts";

const grounded = (q: SceneQuery, text: string, locale: "en" | "fr" = "en") => groundedIn(q, text, locale);
const COMMIT = "a".repeat(40);
const HOW_LONG = "Tell me the long side of #plinth-b along the floor from left to right";
const width: SceneQuery = { kind: "dimension", of: { id: "plinth-b" }, axis: "width" };

async function gateway(answer: (prompt: string) => string) {
  const base = fixtureProfile(), clock = new ManualClock(), seen: string[] = [];
  const profile = { ...base, identity: { ...base.identity, contextTokens: 65_536 }, limits: { ...base.limits, maxOutputTokens: 1024, maxWallMs: 60_000, maxResponseBytes: 65_536 } };
  const g = new Gateway({ profile, backend: fixtureBackend(profile, { clock, respond: (r: { prompt: string }) => { seen.push(r.prompt); return answer(r.prompt); } }), grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
  await g.load();
  return { inference: g, seen };
}
const request = (text: string, principal = "reader-1") => ({ principal, projectId: records().projectId, sceneId: records().sceneId, revision: { of: "live", number: null }, ask: { text, locale: "en" } });
const options = { productCommit: COMMIT };

test("a proposed query keeps only what the sentence says", () => {
  assert.deepEqual(grounded(width, HOW_LONG), width);
  assert.equal(grounded({ kind: "dimension", of: { id: "plinth-a" }, axis: "width" }, HOW_LONG), null, "another thing");
  assert.equal(grounded({ kind: "dimension", of: { id: "plinth" }, axis: "width" }, HOW_LONG), null, "part of a name is not the name");
  assert.equal(grounded({ kind: "cue-state", of: { id: "plinth-b" }, seconds: 3 }, "How is #plinth-b after 30 seconds"), null, "3 is not 30");
  assert.deepEqual(grounded({ kind: "cue-state", of: { id: "plinth-b" }, seconds: 30 }, "How is #plinth-b after 30 seconds."), { kind: "cue-state", of: { id: "plinth-b" }, seconds: 30 });
  // The person did not say whose left, so the choice is opened again.
  const left = { kind: "relation", subject: { id: "a" }, anchor: { id: "b" }, direction: "left", viewpoint: "audience" } as const;
  assert.deepEqual(grounded(left, "might #a sit left of #b"), { ...left, viewpoint: null });
  assert.equal(grounded({ kind: "passage", from: { x: 1, z: 2, unit: "m", frame: "scene-world" }, to: { room: "B" }, through: null, body: null }, "path to B"), null, "an invented place");
});

// Faults that an independent review found in the first version: the words were there, and the meaning was not.
test("a unit, a sign, a margin or an opposite cannot be changed on the way", () => {
  const later = (seconds: number): SceneQuery => ({ kind: "cue-state", of: { id: "plinth-b" }, seconds });
  for (const said of ["after 3 minutes", "after 3 frames", "at -3 seconds", "at −3 seconds", "at 1.3 seconds", "at 1 3 seconds", "between 2 and 3 seconds"]) assert.equal(grounded(later(3), `How is #plinth-b ${said}`), null, said);
  assert.deepEqual(grounded(later(3), "How is #plinth-b 3 seconds in"), later(3));
  type Length = { text: string; locale: "en" | "fr" };
  const way = (diameter: Length | null, margin: Length | null = null): SceneQuery => ({ kind: "passage", from: { room: "A" }, to: { room: "B" }, through: null, body: diameter && { diameter, margin } });
  const en = (text: string): Length => ({ text, locale: "en" }), path = "a path out of A into B for something";
  assert.deepEqual(grounded(way({ text: "1,200 mm", locale: "fr" }), `${path} 1,200 mm wide`), way(en("1,200 mm")), "the language is the person's");
  assert.equal(grounded(way(en("200 mm")), `${path} 1,200 mm wide`), null); assert.equal(grounded(way(en("0.9 m")), `${path} 0.9 mm wide`), null);
  assert.equal(grounded(way(en("0.9 m")), `${path} 0.9 m wide keeping 0.2 m each side`), null, "a margin that was said and dropped");
  assert.deepEqual(grounded(way(en("0.9 m"), en("0.2 m")), `${path} 0.9 m wide keeping 0.2 m each side`), way(en("0.9 m"), en("0.2 m")));
  assert.equal(grounded(way(en("0.9 m"), en("0.9 m")), `${path} 0.9 m wide`), null, "one length is not two");
  assert.equal(grounded({ kind: "passage", from: { x: 500, z: 3, unit: "m", frame: "scene-world" }, to: { room: "B" }, through: null, body: null }, "path from x 500 mm z 3 to B"), null);
  const beside = (direction: "above" | "below" | "right"): SceneQuery => ({ kind: "relation", subject: { id: "a" }, anchor: { id: "b" }, direction, viewpoint: null });
  assert.equal(grounded(beside("above"), "might #a be under #b"), null); assert.deepEqual(grounded(beside("below"), "might #a be under #b"), beside("below"));
  assert.equal(grounded(beside("right"), "is #a right above #b"), null); assert.equal(grounded(beside("above"), "how do #a and #b sit"), null);
  assert.equal(grounded({ kind: "dimension", of: { id: "a" }, axis: "height" }, "tell me how wide #a might be"), null);
});

test("scene questions through the gateway and the retrieval engine", needsProduct, async (t) => {
  const { engine: scene } = await assistant(records());

  await t.test("a sentence the grammar knows needs no model", async () => {
    const { inference, seen } = await gateway(() => "{}"), r = await askScene({ scene, inference }, request("How wide is #plinth-b?"), options);
    assert.deepEqual([gist(r.result), r.readBy, seen.length], [[0.8], "grammar", 0]);
  });

  await t.test("a model may read another sentence; the value is still computed", async () => {
    const { inference, seen } = await gateway(() => JSON.stringify({ query: width })), r = await askScene({ scene, inference }, request(HOW_LONG), options);
    assert.deepEqual([gist(r.result), r.readBy], [[0.8], "model"]);
    assert.ok(r.result.status === "answered" && r.result.claims[0]!.evidence.length > 0); assert.deepEqual(r.result.query, width);
    assert.equal(seen.length, 1); assert.ok(!/0\.8|gallery/i.test(seen[0]!), "the scene is not in the prompt");
  });

  await t.test("what the person left open is asked, not filled in", async () => {
    const { inference } = await gateway(() => JSON.stringify({ query: { kind: "relation", subject: { id: "plinth-a" }, anchor: { id: "plinth-b" }, direction: "left", viewpoint: "performer" } }));
    assert.match(String(gist((await askScene({ scene, inference }, request("might #plinth-a sit left of #plinth-b"), options)).result)), /^\? /);
  });

  await t.test("a wrong, empty or failing model leaves the refusal in place", async () => {
    for (const answer of [{ query: null }, { query: { kind: "dimension", of: { id: "wall-1" }, axis: "width" } }, { query: { kind: "run", command: "x" } }]) {
      const { inference } = await gateway(() => JSON.stringify(answer)), r = await askScene({ scene, inference }, request(HOW_LONG), options);
      assert.deepEqual([gist(r.result), r.readBy], ["! not-understood", "nobody"]);
    }
    const { inference } = await gateway(() => "not json"); assert.equal(gist((await askScene({ scene, inference }, request(HOW_LONG), options)).result), "! not-understood");
    assert.equal(gist((await askScene({ scene }, request(HOW_LONG), options)).result), "! not-understood");
  });

  await t.test("a safety question and a scene that is not yours never reach the model", async () => {
    const { inference, seen } = await gateway(() => JSON.stringify({ query: width }));
    assert.equal(gist((await askScene({ scene, inference }, request("Is #plinth-b stable enough to stand on"), options)).result), "! not-assessed");
    assert.equal(gist((await askScene({ scene, inference }, { ...request(HOW_LONG), projectId: "other" }, options)).result), "! unknown-revision");
    assert.equal(seen.length, 0);
  });

  await t.test("a hidden thing stays hidden when a model names it", async () => {
    const { inference } = await gateway(() => JSON.stringify({ query: width })), hidden = (await assistant(records(), without("object:plinth-b"))).engine;
    assert.equal(gist((await askScene({ scene: hidden, inference }, request(HOW_LONG), options)).result), "? unknown-object");
  });

  await t.test("approved text is context, and goes away with the right to read it", async () => {
    const text = "// How wide is plinth-b: the plinth-b width is 9 m", state = { allow: true };
    const chunks = symbolChunks([{ symbol: "plinthNote", kind: "const", signature: "", path: "shared/note.ts", startLine: 1, endLine: 1, text, blob: "b".repeat(40), commit: COMMIT, stale: false }], { project: records().projectId, license: null, classification: ["public"] });
    const retrieval = new RetrievalEngine({ chunks, now: () => 0, policy: { decide: () => ({ allow: state.allow, reason: "test" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "test" }) } });
    const r = await askScene({ scene, retrieval }, request("How wide is #plinth-b?"), options);
    assert.deepEqual([gist(r.result), r.context.map((h) => h.text)], [[0.8], [text]], "the note does not change the answer");
    state.allow = false;
    assert.deepEqual((await askScene({ scene, retrieval }, request("How wide is #plinth-b?"), options)).context, []);
  });
});
