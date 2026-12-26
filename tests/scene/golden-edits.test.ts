/**
 * Draft edits (#22) on the golden scenes (#21): what a move changes, what it leaves
 * alone, and that its undo brings the scene back. The blocked exhibition route is
 * followed through: the draft frees it, and the undo blocks it again.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonical } from "../../src/product/index.ts";
import { FIXTURES } from "../../src/scene/fixtures/index.ts";
import type { Scene } from "../../src/scene/fixtures/scene-type.ts";
import { walksThrough } from "../../src/scene/fixtures/witnesses.ts";
import { openProposer, REQUEST_CONTRACT, type Draft } from "../../src/scene/proposals/index.ts";
import { accepted, contract, needsProduct } from "./support.ts";

// The product refuses the stair case as a scene, so there is nothing to edit (see golden.test.ts).
const scenes = FIXTURES.flatMap((c) => (c.input.kind === "scene" && c.manifest.caseId !== "stage-stair-too-short" ? [{ id: c.manifest.caseId, scene: c.input.scene }] : []));
const plain = (s: unknown) => canonical({ ...(s as object), revision: 0 });

async function bench() {
  const c = await contract(), proposer = await openProposer(c, { mayPropose: () => ({ allowed: true, reference: "grant-1" }) });
  const ask = (scene: Scene, id: string, by: { x: number; z: number }, base = scene.revision) => {
    const o = scene.objects.find((x) => x.id === id)!, position = { x: o.position.x + by.x, y: o.position.y, z: o.position.z + by.z };
    return proposer.propose({
      contract: REQUEST_CONTRACT, sceneId: scene.id, projectId: scene.projectId, baseRevision: base, sceneDigest: c.digest(accepted(c.readScene(scene))), intent: "synthetic move", mayChange: { [id]: ["position"] },
      body: { kind: "edit", actions: [{ kind: "operation", op: { type: "move", id, position }, units: { length: "m", angle: "deg" } }], openQuestions: [] },
    }, scene);
  };
  const play = (d: Draft, from: Scene) => accepted(c.dryRun(accepted(c.readScene(from)), d.envelope, d.batch)).scene;
  const undo = (d: Draft, after: ReturnType<typeof play>) => { assert.equal(d.compensation.status, "verified", JSON.stringify(d.compensation)); if (d.compensation.status !== "verified") throw new Error("unreachable"); return accepted(c.dryRun(after, c.bind(after), d.compensation.batch)).scene; };
  return { c, ask, play, undo };
}

test("one move changes one field of one thing in every golden scene that can be edited, and its undo gives the scene back", needsProduct, async (t) => {
  const { c, ask, play, undo } = await bench();
  for (const { id, scene } of scenes) {
    const before = JSON.stringify(scene), start = accepted(c.readScene(scene)), subject = scene.objects.find((o) => !o.locked && o.parentId === null && o.group !== "cameras")!;
    // One centimetre: enough to be a change, too little to push a thing out of its scene.
    const d = ask(scene, subject.id, { x: 0.01, z: 0 });
    if (d.status !== "draft") { assert.fail(`${id}: ${JSON.stringify(d)}`); }
    assert.deepEqual(d.changes.map((x) => [x.target, x.field, x.unit]), [[subject.id, "position", "m"]], id);
    assert.deepEqual([d.collateral, d.committed, d.predicted.revision], [[], false, scene.revision + 1], id);
    const after = play(d, scene), ids = (s: { objects: readonly { id: string }[] }) => s.objects.map((o) => o.id);
    assert.deepEqual(ids(after), ids(scene), `${id}: every id stays, in its place`);
    assert.equal(plain({ ...after, objects: after.objects.filter((o) => o.id !== subject.id) }), plain({ ...start, objects: start.objects.filter((o) => o.id !== subject.id) }), `${id}: the rest is untouched`);
    assert.equal(plain(undo(d, after)), plain(start), id);
    const stale = ask(scene, subject.id, { x: 0.01, z: 0 }, scene.revision - 1);
    assert.ok(stale.status === "refused" && stale.refusal.code === "stale-revision", id);
    assert.equal(JSON.stringify(scene), before, `${id}: the frozen input did not change`);
  }
  t.diagnostic(`${scenes.length} scenes`);
});

test("an old draft and an old undo are refused once the scene has moved on", needsProduct, async () => {
  const { c, ask, play } = await bench(), { scene } = scenes.find((s) => s.id === "exhibition-scene-main-route")!;
  const first = ask(scene, "plinth", { x: 1, z: 0 }), second = ask(scene, "bench", { x: 0.5, z: 0 });
  if (first.status !== "draft" || second.status !== "draft" || first.compensation.status !== "verified") { assert.fail(JSON.stringify([first, second])); }
  const later = play(second, scene), code = (r: unknown) => JSON.stringify(r).includes("stale-revision");
  // The draft was made for the scene before the bench moved.
  assert.ok(code(c.dryRun(later, first.envelope, first.batch)), "draft");
  // The undo was made for the scene right after the plinth moved. Then the bench moves as well.
  const moved = play(first, scene), bench2 = ask(moved as unknown as Scene, "bench", { x: 0.5, z: 0 });
  if (bench2.status !== "draft") { assert.fail(JSON.stringify(bench2)); }
  const both = play(bench2, moved as unknown as Scene);
  assert.ok(code(c.dryRun(both, c.bind(moved), first.compensation.batch)), "undo");
  assert.ok(!code(c.dryRun(moved, c.bind(moved), first.compensation.batch)), "in time it is taken");
});

test("moving the plinth 1 m aside frees the main route, and undo blocks it again", needsProduct, async () => {
  const { ask, play, undo } = await bench(), { scene } = scenes.find((s) => s.id === "exhibition-scene-main-route")!;
  assert.deepEqual([walksThrough(scene, "op-bc"), walksThrough(scene, "op-bc2")], [false, true]);
  // The plinth then spans x 10.6 to 11.4 of the plan. Its near corner (10.6, 5.7) is |3·1.6 − 2.7|/√10 = 0.664 m
  // from the leg (9, 3) → (10, 6), and 0.45 m is needed.
  const d = ask(scene, "plinth", { x: 1, z: 0 });
  if (d.status !== "draft") { assert.fail(JSON.stringify(d)); }
  assert.ok(d.notEvaluated.some((n) => n.startsWith("clearance")), "the draft itself does not say that the way is free");
  const after = play(d, scene);
  assert.equal(walksThrough(after as unknown as Scene, "op-bc"), true);
  assert.equal(walksThrough(undo(d, after) as unknown as Scene, "op-bc"), false);
  // 0.1 m is a legal edit too, and does not help.
  const little = ask(scene, "plinth", { x: 0.1, z: 0 });
  if (little.status !== "draft") { assert.fail(JSON.stringify(little)); }
  assert.equal(walksThrough(play(little, scene) as unknown as Scene, "op-bc"), false);
  const locked = ask(scene, "ex-locked", { x: 0.1, z: 0 });
  assert.ok(locked.status === "refused" && locked.refusal.code === "object-locked");
});
