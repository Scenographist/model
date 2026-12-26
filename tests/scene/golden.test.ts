/**
 * The golden scenes (#21) through the whole chain: contract, graph (#20),
 * questions (#25), and the handoff papers (#33). Expected values are the hand
 * calculations stored with the fixtures; nothing here works them out again.
 * The scenes and answers are public, so this is a check of the code and no
 * measure of blind skill.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHandoff, handoffText } from "../../src/production/handoff/index.ts";
import { FIXTURES, reorder, removeEntity, rotateY, translate, type FixtureCase, type FixtureInput, type FixtureInvariant } from "../../src/scene/fixtures/index.ts";
import type { Result } from "../../src/scene/query/index.ts";
import { project, records } from "./graph/support.ts";
import { assistant, everything } from "./query/support.ts";
import { contract, needsProduct } from "./support.ts";

type SceneInput = Extract<FixtureInput, { kind: "scene" }>;
const all = FIXTURES.filter((c): c is FixtureCase & { input: SceneInput } => c.input.kind === "scene");
/** The product's own rules refuse this one, so there is no scene to ask about. */
const REFUSED = "stage-stair-too-short", scenes = all.filter((c) => c.manifest.caseId !== REFUSED);
const open = (input: FixtureInput) => { if (input.kind !== "scene") throw new Error("a plan has no scene"); const live = structuredClone(input.scene); return assistant(records({ projectId: live.projectId, sceneId: live.id, live })); };
type Asker = Awaited<ReturnType<typeof open>>;
const answered = (r: Result) => { assert.equal(r.status, "answered", JSON.stringify(r)); if (r.status !== "answered") throw new Error("unreachable"); assert.ok(r.claims.every((c) => c.evidence.length), "every claim names its record"); return r; };

/** What the query says about one stored answer, or null when it has no question for it. */
function ask({ query }: Asker, i: FixtureInvariant): number | null {
  const [a, b] = i.subjects as [string, string], one = (q: object) => answered(query(q)).claims[0]!.value, size = (id: string, axis: string) => one({ kind: "dimension", of: { id }, axis }) as number;
  switch (i.kind) {
    case "centre-distance": return one({ kind: "distance", between: [{ id: a }, { id: b }], measure: "centres" }) as number;
    case "clear-width": return one({ kind: "distance", between: [{ id: a }, { id: b }], measure: "clear-gap" }) as number;
    case "extent-y": return size(a, "height");
    // The query gives sizes, not volumes. A box without a hole is their product; a cut wall is not.
    case "net-volume": return i.subjects.length === 1 ? size(a, "width") * size(a, "depth") * size(a, "height") : null;
    case "horizontal-fov": return (one({ kind: "camera", of: { id: a }, subject: null }) as { horizontalDeg: number }).horizontalDeg;
    // What the lens keeps of the sensor, scaled by distance over focal length: two claims of one answer.
    case "frame-width": case "frame-height": {
      const [lens, , place] = answered(query({ kind: "camera", of: { id: a }, subject: { id: b } })).claims.map((c) => c.value) as [{ gateMm: [number, number]; focalLengthMm: number }, unknown, { depthM: number }];
      return (lens.gateMm[i.kind === "frame-width" ? 0 : 1] / lens.focalLengthMm) * place.depthM;
    }
    default: return null;
  }
}

test("the one golden scene that the product refuses is one that has to fail", needsProduct, async () => {
  const c = await contract(), refused = all.flatMap((x) => { const read = c.readScene(x.input.scene); return read.ok ? [] : [[x.manifest.caseId, x.manifest.expected.verdict, read.refusal.code]]; });
  assert.deepEqual(refused, [[REFUSED, "reject", "stair-geometry"]]);
});

test("questions about the golden scenes get the hand-worked answers", needsProduct, async (t) => {
  let right = 0; const domains = new Set<string>(), without: string[] = [];
  for (const c of scenes) {
    const asker = await open(c.input);
    for (const i of c.manifest.invariants) {
      const got = ask(asker, i);
      if (got === null) { without.push(`${i.kind} (${c.manifest.caseId})`); continue; }
      assert.ok(Math.abs(got - i.value) <= Math.max(i.tolerance, 1e-6), `${c.manifest.caseId} ${i.id}: ${got}, by hand ${i.value} (${i.derivation})`); right++; domains.add(c.manifest.domain);
    }
  }
  t.diagnostic(`${right} stored answers matched in ${scenes.length} scenes, ${domains.size} domains; no question for: ${without.join(", ")}`);
  assert.deepEqual([scenes.length, domains.size, right], [9, 5, 25]);
});

test("the camera question agrees with the film verdicts", needsProduct, async () => {
  for (const [id, value] of [["film-flat-in-frame", "yes"], ["film-flat-too-wide", "partial"]] as const) {
    const r = answered((await open(scenes.find((c) => c.manifest.caseId === id)!.input)).query({ kind: "camera", of: { id: "cam-a" }, subject: { id: "flat" } }));
    assert.ok(r.claims.some((x) => x.value === value), id);
    // 16:9 crops the 36 × 24 mm sensor to 36 × 20.25, so 2 atan(20.25 / 100) at 50 mm.
    assert.ok(Math.abs((r.claims[0]!.value as { verticalDeg: number }).verticalDeg - 22.89519253) < 1e-6, id);
  }
});

test("moving, turning and reordering a scene changes no answer", needsProduct, async () => {
  let compared = 0;
  for (const c of scenes) {
    const still = await open(c.input), kinds = c.manifest.invariants.filter((i) => ask(still, i) !== null);
    for (const [name, moved] of [["moved", translate(c.input, 3, -2)], ["turned", rotateY(c.input, 90)], ["reordered", reorder(c.input, 5)]] as const) {
      const asker = await open(moved);
      for (const i of kinds) { compared++; const got = ask(asker, i)!; assert.ok(Math.abs(got - i.value) <= 1e-5, `${c.manifest.caseId} ${name} ${i.id}: ${got}, ${i.value}`); }
    }
  }
  assert.equal(compared, 75, "25 answers, three ways");
});

test("a removed object is not answered from memory", needsProduct, async () => {
  for (const c of scenes) {
    const gone = c.input.scene.objects.find((o) => !c.input.scene.objects.some((x) => x.parentId === o.id))!.id, r = (await open(removeEntity(c.input, gone))).query({ kind: "position", of: { id: gone } });
    assert.notEqual(r.status, "answered", c.manifest.caseId);
  }
});

test("every golden scene gets papers that count its things and stay open", needsProduct, async (t) => {
  const found: string[] = [];
  for (const c of scenes) {
    const live = structuredClone(c.input.scene), d = buildHandoff(await contract(), await project(records({ projectId: live.projectId, sceneId: live.id, live })), live, everything, { purpose: "review", principal: "reader-1", formats: ["glb", "ifc", "usd"] });
    const count = c.manifest.invariants.find((i) => i.kind === "object-count"); if (count) assert.equal(d.inventory.rows.length, count.value);
    assert.equal(d.inventory.rows.length, live.objects.length); assert.equal(d.status, "for-review"); assert.ok(d.humanChecks.every((h) => h.state === "open")); assert.ok(handoffText(d).includes(d.digest));
    found.push(...d.findings.map((f) => `${c.manifest.caseId}: ${f.code} ${f.ids.join("+")}`));
  }
  t.diagnostic(found.join("; ") || "no findings");
  // The one fault that shows in the scene itself. The others depend on a requirement that only the fixture states.
  assert.deepEqual(found, ["architecture-door-past-wall-end: opening-outside-host door-1+wall-1"]);
});
