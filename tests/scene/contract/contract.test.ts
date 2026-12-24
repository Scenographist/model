import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonical } from "../../../src/product/index.ts";
import type { Scene } from "../../../src/scene/contract/index.ts";
import { accepted, attempt, box, contract, input, needsProduct, sceneOf } from "../support.ts";

const refused = async (code: string, serverStatus: number | null, raw: unknown, ops: unknown[], envelope = {}, base?: number) => {
  const outcome = await attempt(raw, ops, envelope, base);
  assert.equal(outcome.ok, false, `expected ${code}`);
  if (!outcome.ok) { assert.equal(outcome.refusal.code, code); assert.equal(outcome.refusal.serverStatus, serverStatus); }
  // The same input gives the same refusal, word for word.
  assert.deepEqual(await attempt(raw, ops, envelope, base), outcome);
  return outcome.ok ? null : outcome.refusal;
};
const digest = "a".repeat(64);
const cad = box("cad", 5, 5, [1, 1, 1], {
  kind: "native-cad",
  params: { contract: "scenographist.saved-cad/v1", recipe: {
    version: 1, units: "m", name: "Block", source: { kind: "explicit-dimensions", phrase: "", assumed: false },
    components: [{ id: "c", name: "Body", position: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 1, height: 1 }, material: null, subtract: [] }],
    maximumSize: { width: 1, depth: 1, height: 1 }, minimumFeature: 0.001,
  }, recipeSha256: digest, meshSha256: digest, featureIds: ["f"], evaluator: "e", operationId: "op", volumeM3: 1, displayCenterM: [0, 0, 0], units: "m", fidelity: "unreviewed", provenance: "authored" },
});

test("scene contract at the locked revision", needsProduct, async (t) => {
  const c = await contract();
  const base = sceneOf([box("a", 0, 0), box("b", 3, 0), box("child", 5, 0, [1, 1, 1], { parentId: "a" })]);

  await t.test("the committed compatibility report matches the product", () => {
    const committed = JSON.parse(readFileSync(new URL("../../../contracts/scene-compatibility.json", import.meta.url), "utf8"));
    assert.deepEqual(JSON.parse(JSON.stringify(c.compatibility())), committed);
    assert.ok(committed.operations.every((o: { status: string }) => o.status === "mapped" || o.status === "refused"));
    assert.deepEqual([c.limits.objects, c.limits.sceneBytes, c.limits.minOps, c.limits.maxOps], [500, 1_000_000, 1, 1000]);
  });
  await t.test("the digest equals the product's own canonical digest", async () => {
    const m = await c.modules.load<{ canonicalJson(v: unknown): string; sha256Hex(v: string): Promise<string> }>("shared/export/take-publication.ts");
    const scene = accepted(c.readScene(base));
    assert.equal(canonical(scene), m.canonicalJson(scene));
    assert.equal(c.digest(scene), await m.sha256Hex(m.canonicalJson(scene)));
    const reordered = accepted(c.readScene(Object.fromEntries(Object.entries(base).reverse())));
    assert.equal(c.digest(reordered), c.digest(scene));
  });
  await t.test("a scene round-trips unchanged and frozen", () => {
    const scene = accepted(c.readScene(base));
    assert.deepEqual(JSON.parse(canonical(scene)), base);
    assert.equal(canonical(accepted(c.readScene(JSON.parse(canonical(scene))))), canonical(scene));
    assert.throws(() => { (scene.objects[0]!.position as { x: number }).x = 9; }, TypeError);
  });
  await t.test("display units never change stored metres", async () => {
    const units = await c.modules.load<{ lengthInput(v: number, u: string): string; parseLength(v: string, u: string): number | null; displayUnitsFor(s: unknown): string }>("shared/units.ts");
    const arch = (u: string) => sceneOf([box("a", 1.2345, 0)], { settings: { "lens-arch": { units: u, minRouteWidth: 0.9, clearances: {}, sun: null } } });
    for (const u of ["metric", "imperial"]) {
      const scene = accepted(c.readScene(arch(u)));
      assert.equal(units.displayUnitsFor(scene), u);
      assert.equal(scene.objects[0]!.position.x, 1.2345);
      assert.ok(Math.abs(units.parseLength(units.lengthInput(1.2345, u), u)! - 1.2345) < 1e-12);
    }
  });
  await t.test("compound rotation is degrees about X, then Y, then Z", () => {
    // By hand: a 1 x 2 x 4 m (width, depth, height) box. X 90 lays height along z; Y 90 then swaps x and z.
    const at = (rotation: object) => c.product.objectBox({ position: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 2, height: 4 }, rotation: rotation as Scene["objects"][number]["rotation"] });
    const span = (b: ReturnType<typeof at>) => (["x", "y", "z"] as const).map((k) => Math.round((b.max[k] - b.min[k]) * 1e9) / 1e9);
    assert.deepEqual(span(at({ x: 90, y: 0, z: 0 })), [1, 2, 4]);
    assert.deepEqual(span(at({ x: 90, y: 90, z: 0 })), [4, 2, 1]);
    assert.deepEqual(span(at({ x: 90, y: 90, z: 90 })), [2, 4, 1]);
  });

  await t.test("a legal batch predicts the next state and touches nothing else", async () => {
    const before = canonical(base);
    const p = accepted(await attempt(base, [{ type: "move", id: "a", position: { x: -3, y: 0.5, z: 1 } }]));
    assert.equal(canonical(base), before);
    assert.equal(p.status, "predicted");
    assert.deepEqual([p.baseRevision, p.predictedRevision], [3, 4]);
    assert.deepEqual(p.scene.objects[0]!.position, { x: -3, y: 0.5, z: 1 });
    assert.deepEqual(p.scene.objects.slice(1), base.objects.slice(1));
    assert.ok(p.notEvaluated.length > 0);
  });
  await t.test("reparenting keeps world coordinates", async () => {
    const p = accepted(await attempt(base, [{ type: "reparent", id: "b", parentId: "a" }]));
    const { parentId, ...rest } = p.scene.objects[1]!;
    const { parentId: _old, ...was } = base.objects[1]!;
    assert.equal(parentId, "a");
    assert.deepEqual(rest, was);
  });

  await t.test("refuses stale, foreign and rewritten bases", async () => {
    const move = [{ type: "move", id: "a", position: { x: -3, y: 0.5, z: 0 } }];
    assert.match((await refused("stale-revision", 409, base, move, {}, 2))!.message, /revision 2; the scene is at revision 3/);
    await refused("stale-revision", 409, base, move, { baseRevision: 2 });
    await refused("snapshot-mismatch", null, base, move, { sceneDigest: "0".repeat(64) });
    await refused("scene-mismatch", null, base, move, { sceneId: "scene-2" });
    await refused("scene-mismatch", null, base, move, { projectId: "project-2" });
    await refused("registration-mismatch", null, base, move, { registrationDigest: "0".repeat(64) });
    await refused("registration-mismatch", null, base, move, { productCommit: "0".repeat(40) });
  });
  await t.test("refuses missing or foreign units", async () => {
    const op = [{ type: "rename", id: "a", name: "x" }];
    for (const units of [undefined, { length: "ft", angle: "deg", frame: "world-y-up-right-handed" }, { length: "m", angle: "rad", frame: "world-y-up-right-handed" }, { length: "m", angle: "deg", frame: "z-up" }])
      await refused("invalid-units", null, base, op, { units });
  });
  await t.test("refuses hierarchy, identity, size and lock errors with the product's reasons", async () => {
    await refused("missing-parent", 422, base, [{ type: "reparent", id: "b", parentId: "ghost" }]);
    await refused("parent-cycle", 422, base, [{ type: "reparent", id: "a", parentId: "child" }]);
    await refused("duplicate-id", 422, base, [{ type: "add", object: input(box("a", -5, 0)) }]);
    await refused("non-positive-size", 422, base, [{ type: "resize", id: "a", size: { width: 0, depth: 1, height: 1 } }]);
    await refused("out-of-bounds", 422, base, [{ type: "move", id: "a", position: { x: 40, y: 0.5, z: 0 } }]);
    await refused("overlap", 422, base, [{ type: "move", id: "a", position: { x: 3.2, y: 0.5, z: 0 } }]);
    await refused("invalid-operation", 422, base, [{ type: "remove", id: "ghost" }]);
    const locked = sceneOf([box("a", 0, 0, [1, 1, 1], { locked: true })]);
    for (const op of [{ type: "move", id: "a", position: { x: 1, y: 0.5, z: 0 } }, { type: "reparent", id: "a", parentId: null }, { type: "remove", id: "a" }])
      await refused("object-locked", 422, locked, [op]);
    assert.ok((await attempt(locked, [{ type: "rename", id: "a", name: "still allowed" }])).ok);
    await refused("structure-locked", 422, sceneOf([box("a", 0, 0)], { settings: { blockout: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } } }), [{ type: "move", id: "a", position: { x: 1, y: 0.5, z: 0 } }]);
  });
  await t.test("refuses malformed, oversized and unknown batches", async () => {
    await refused("batch-operation-count", 400, base, []);
    await refused("batch-operation-count", 400, base, Array.from({ length: 1001 }, () => ({ type: "rename", id: "a", name: "x" })));
    assert.ok((await attempt(base, Array.from({ length: 1000 }, () => ({ type: "rename", id: "a", name: "x" })))).ok);
    await refused("invalid-batch", 400, base, [{ type: "teleport", id: "a" }]);
    await refused("invalid-batch", 400, base, [{ type: "rename", id: "a", name: "x", why: "unknown field" }]);
    await refused("batch-too-large", 413, base, Array.from({ length: 1000 }, () => ({ type: "set notes", id: "a", notes: "n".repeat(2000) })));
    await refused("not-json", 400, base, [{ type: "move", id: "a", position: { x: NaN, y: 0, z: 0 } }]);
    await refused("invalid-operation", 400, base, [{ type: "set scene setting", key: "unknown", value: 1 }]);
    await refused("invalid-operation", 400, base, [{ type: "set params", id: "a", params: { surprise: 1 } }]);
  });
  await t.test("one bad operation refuses the whole batch", async () => {
    const before = canonical(base);
    await refused("invalid-operation", 422, base, [{ type: "rename", id: "a", name: "changed" }, { type: "remove", id: "ghost" }]);
    assert.equal(canonical(base), before);
  });
  await t.test("refuses edits to authored CAD outside CAD Apply", async () => {
    const withCad = sceneOf([cad]);
    await refused("cad-apply-required", 409, base, [{ type: "add", object: input(cad) }]);
    await refused("cad-apply-required", 409, withCad, [{ type: "resize", id: "cad", size: { width: 2, depth: 1, height: 1 } }]);
    await refused("cad-apply-required", 409, withCad, [{ type: "set params", id: "cad", params: cad.params }]);
    await refused("cad-apply-required", 409, withCad, [{ type: "set asset", id: "cad", asset: null }]);
    assert.ok((await attempt(withCad, [{ type: "move", id: "cad", position: { x: 1, y: 0.5, z: 1 } }])).ok);
    assert.equal(cad.kind, c.cadKind);
  });
  await t.test("refuses moving a lighting bar without the fixtures it carries", async () => {
    const bar = box("bar", 0, 0, [4, 0.1, 0.1], { kind: "lighting_position", group: "lights", position: { x: 0, y: 4, z: 0 }, params: { type: "bar", label: "LX1", length: 4, height: 4 } });
    const lamp = box("lamp", 0, 0, [0.3, 0.3, 0.3], {
      kind: "fixture", group: "lights", position: { x: 0, y: 3.75, z: 0 },
      params: { type: "profile", mode: "basic", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "bar", offset: 2, focus: { x: 0, y: 0, z: 0 }, beamAngle: 20 },
    });
    const rig = sceneOf([bar, lamp]);
    const ops = [{ type: "move", id: "bar", position: { x: 1, y: 4, z: 0 } }];
    await refused("invalid-operation", 422, rig, ops);
    const carried = c.carryMounted(accepted(c.readScene(rig)), ops);
    assert.deepEqual(accepted(await attempt(rig, [...carried])).scene.objects[1]!.position, { x: 1, y: 3.75, z: 0 });
  });
  await t.test("enforces object and byte limits at the boundary", () => {
    const many = (n: number) => sceneOf(Array.from({ length: n }, (_, i) => box(`o${i}`, 0, 0, [1, 1, 1], { kind: "volume" })));
    assert.ok(c.readScene(many(500)).ok);
    const over = c.readScene(many(501));
    assert.equal(!over.ok && over.refusal.code, "object-count");
    const heavy = c.readScene(sceneOf(Array.from({ length: 499 }, (_, i) => box(`o${i}`, 0, 0, [1, 1, 1], { kind: "volume", notes: "n".repeat(2000) }))));
    assert.equal(!heavy.ok && heavy.refusal.code, "document-size");
  });
  await t.test("refuses unknown fields, kinds and settings in a scene", () => {
    for (const bad of [{ ...base, extra: 1 }, sceneOf([box("a", 0, 0, [1, 1, 1], { kind: "hologram" })]), sceneOf([], { settings: { nope: {} } }), sceneOf([], { revision: -1 }), null, "scene"]) {
      const outcome = c.readScene(bad);
      assert.equal(!outcome.ok && outcome.refusal.code, "invalid-scene");
    }
  });
});
