/**
 * The three-room exhibition with the real geometry checks (#24) and the
 * exhibition fixture (#5). Both belong to other sessions; without them this is
 * reported as blocked.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { type PlanEvidence, type PlanScene } from "../../../src/scene/query/index.ts";
import { accepted, contract, needsProduct } from "../support.ts";
import { records, take } from "../graph/support.ts";
import { assistant, gist, without } from "./support.ts";

const routes = new URL("../../../src/spatial/routes/index.ts", import.meta.url), fixtures = new URL("../../../src/scene/fixtures/index.ts", import.meta.url);
const missing = [...(existsSync(routes) ? [] : ["src/spatial/routes (#24)"]), ...(existsSync(fixtures) ? [] : ["src/scene/fixtures (#5)"])];
interface Fixtures { threeRoomPlan(): { inputRevision: number }; noScalePlan(): object; sceneFromPlan(plan: unknown): { scene: { id: string; projectId: string; revision: number; objects: { id: string; name: string; position: { x: number; z: number } }[] } } }

test("the blocked doorway of the three-room exhibition", { skip: missing.length ? `blocked: needs ${missing.join(" and ")}` : needsProduct.skip }, async (t) => {
  const { assess, fromSpatialPlan } = (await import(routes.href)) as { assess: PlanEvidence["assess"]; fromSpatialPlan(p: unknown): PlanScene };
  const { threeRoomPlan, noScalePlan, sceneFromPlan } = (await import(fixtures.href)) as Fixtures;
  const c = await contract(), plan = threeRoomPlan(), live = sceneFromPlan(plan).scene, sceneDigest = c.digest(accepted(c.readScene(live)));
  const base = records({ projectId: live.projectId, sceneId: live.id, live });
  // The fixture's scene is centred on the plan, and cuts 0.1 m off two wall ends away from any opening.
  const evidence = (p: unknown = plan, digest = sceneDigest): PlanEvidence => ({ assess, plan: fromSpatialPlan(p), sceneDigest: digest, origin: { x: -8, z: -5 }, knownDifferences: ["w-ab-n", "w-cd"].map((id) => ({ id, reason: "0.1 m shorter in the scene, away from any opening" })) });
  const a = await assistant(base, undefined, evidence());

  await t.test("names the obstacle, the opening and the revision", () => {
    const r = a.say("Why is the doorway between B and C blocked for a 0.9 m wide body?");
    assert.equal(r.status, "answered", JSON.stringify(r));
    if (r.status !== "answered") return;
    for (const claim of r.claims) t.diagnostic(claim.statement);
    assert.equal(r.source.revision, 7);
    assert.deepEqual(r.contradictions, []);
    const of = (door: string) => r.claims.filter((x) => x.ids[0] === door).map((x) => x.value);
    // By hand: 0.3 m between the plinth and the wall line, 0.9 m needed. op-bc2 is 1.0 m wide.
    assert.deepEqual([of("op-bc"), of("op-bc2"), r.claims[0]!.value], [["no", "plinth"], ["yes"], "yes"]);
    const e = r.claims.find((x) => x.value === "plinth")!.evidence;
    assert.ok(e.some((x) => x.kind === "witness" && x.revision === 7) && e.some((x) => x.kind === "record" && x.locator.digest === sceneDigest));
  });

  await t.test("other widths, wording and units", () => {
    assert.deepEqual(gist(a.say("Can visitors get from A to C through op-ac for a 90 cm wide body?")), ["yes", "no"], "op-ac is 0.6 m");
    assert.deepEqual(gist(a.say("Can visitors get from A to C through op-ac for a 0,5 m wide body?", "fr")), ["yes", "yes"]);
    assert.deepEqual(gist(a.say("Can visitors get from A to B for a 1.3 m wide body?")), ["no", "no"], "op-ab is 1.0 m");
    assert.equal(gist(a.say("Is the way from B to C safe for a wheelchair?")), "! not-assessed");
  });

  await t.test("without the scale, or with the plinth moved in the scene, there is no verdict", async () => {
    const drawn = await assistant(base, undefined, evidence(noScalePlan()));
    assert.equal(gist(drawn.say("Why is the doorway between B and C blocked for a 0.9 m wide body?")), "! missing-scale");
    const moved = structuredClone(live);
    moved.objects.find((o) => o.id === "plinth")!.position.x -= 1;
    const read = c.digest(accepted(c.readScene(moved)));
    const r = (await assistant({ ...base, live: moved }, undefined, evidence(plan, read))).say("Why is the doorway between B and C blocked for a 0.9 m wide body?");
    assert.ok(r.status === "answered" && r.claims.every((x) => x.value === "unknown") && r.contradictions.some((x) => x.ids[0] === "plinth"));
    const stale = await assistant({ ...base, live: { ...moved, revision: 8 }, takes: [take("before", live, { sceneId: live.id })] }, undefined, evidence());
    assert.equal(gist(stale.say("Why is the doorway between B and C blocked for a 0.9 m wide body?")), "! stale-plan");
  });

  await t.test("a malformed plan is refused, not thrown", async () => {
    const good = evidence(), door = good.plan.portals[0]!, bad = { ...good, plan: { ...good.plan, portals: [...good.plan.portals, door] } };
    assert.equal(gist((await assistant(base, undefined, bad)).say("Why is the doorway between B and C blocked for a 0.9 m wide body?")), "! plan-refused");
  });

  await t.test("a reader who may not see the plinth is not told about it", async () => {
    const r = (await assistant(base, without("object:plinth"), evidence())).say("Why is the doorway between B and C blocked for a 0.9 m wide body?");
    assert.equal(gist(r), "! evidence-withheld");
    assert.equal(JSON.stringify(r).includes("plinth"), false);
  });

  await t.test("sight past objects of unknown height stays unknown", () => {
    const r = a.query({ kind: "visibility", target: { id: "bench" }, eye: { x: 1, y: 1.6, z: -2, unit: "m", frame: "scene-world" } });
    assert.ok(r.status === "answered" && ["unknown", "no"].includes(r.claims[0]!.value as string));
    if (r.status === "answered") t.diagnostic(`${r.claims[0]!.statement} ${r.uncertainty.filter((u) => /^UNKNOWN/.test(u)).join("; ")}`);
  });
});
