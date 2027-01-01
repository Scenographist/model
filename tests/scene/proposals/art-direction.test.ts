import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { openProposer } from "../../../src/scene/proposals/index.ts";
import { accepted, contract, needsProduct } from "../support.ts";

test("the two-room direction changes only its intended appearance and is reversible", needsProduct, async () => {
  const root = new URL("../../../contracts/experience/design/art_direction/", import.meta.url);
  const scene: unknown = JSON.parse(readFileSync(new URL("two-room.scene.v1.json", root), "utf8"));
  const plans = JSON.parse(readFileSync(new URL("two-room.review.v1.json", root), "utf8")) as Record<string, { sceneEditRequest: unknown }>;
  const c = await contract();
  const original = accepted(c.readScene(scene));
  const proposer = await openProposer(c, { mayPropose: () => ({ allowed: true, reference: "synthetic fixture authority" }) });
  const expected = {
    "west-aperture": ["clay-west.material"],
    "west-alt": ["clay-west.material"],
    "east-aperture": ["clay-east.material", "lamp-east.params"],
    "east-day": ["clay-east.material"],
  };
  assert.equal(plans["east-audio"]!.sceneEditRequest, null);
  for (const [view, fields] of Object.entries(expected)) {
    const draft = proposer.propose(plans[view]!.sceneEditRequest, scene);
    assert.ok(draft.status === "draft", JSON.stringify(draft));
    assert.deepEqual(draft.changes.map((change) => `${change.target}.${change.field}`), fields);
    assert.equal(proposer.revalidate(draft, scene).status, "ready-for-review");
    assert.ok(draft.compensation.status === "verified");
    const predicted = accepted(c.dryRun(original, draft.envelope, draft.batch)).scene;
    for (const id of ["wall-west", "wall-east", "mark-west", "mark-east"]) {
      assert.deepEqual(predicted.objects.find((o) => o.id === id), original.objects.find((o) => o.id === id));
    }
    assert.deepEqual(predicted.settings, original.settings);
    const inverse = accepted(c.dryRun(predicted, c.bind(predicted), draft.compensation.batch)).scene;
    assert.deepEqual({ ...inverse, revision: original.revision }, original);
  }

  type PortfolioRow = { scene: string; plan: { view: { id: string; medium: string }; sceneEditRequest: unknown } };
  const portfolio = JSON.parse(readFileSync(new URL("two-room.portfolio.v1.json", root), "utf8")) as { deliverables: PortfolioRow[] };
  const companion = { ...(scene as object), id: "tideline-study", title: "Tide and Clay companion study", revision: 0 };
  assert.deepEqual(portfolio.deliverables.map(({ scene: source, plan }) => [source, plan.view.medium]), [
    ["tideline", "still"], ["tideline", "still"], ["tideline", "video"], ["tideline", "sound"], ["tideline-study", "video"],
  ]);
  for (const { scene: source, plan } of portfolio.deliverables) {
    if (plan.view.medium === "sound") {
      assert.equal(plan.sceneEditRequest, null);
      continue;
    }
    const input = source === "tideline-study" ? companion : scene;
    const before = accepted(c.readScene(input));
    const draft = proposer.propose(plan.sceneEditRequest, input);
    assert.ok(draft.status === "draft", JSON.stringify(draft));
    const view = plan.view.id as keyof typeof expected;
    assert.deepEqual(draft.changes.map((change) => `${change.target}.${change.field}`), expected[view]);
    assert.ok(draft.compensation.status === "verified");
    if (source === "tideline-study") assert.notEqual(proposer.propose(plan.sceneEditRequest, scene).status, "draft");
    const predicted = accepted(c.dryRun(before, draft.envelope, draft.batch)).scene;
    assert.equal(predicted.objects.length, before.objects.length);
    for (const object of before.objects) {
      const updated = predicted.objects.find((item) => item.id === object.id)!;
      const fields = expected[view];
      assert.deepEqual(updated, {
        ...object,
        ...(fields.includes(`${object.id}.material`) ? { material: updated.material } : {}),
        ...(fields.includes(`${object.id}.params`) ? { params: updated.params } : {}),
      });
    }
    assert.deepEqual(predicted.settings, before.settings);
    const inverse = accepted(c.dryRun(predicted, c.bind(predicted), draft.compensation.batch)).scene;
    assert.deepEqual({ ...inverse, revision: before.revision }, before);
  }
});
