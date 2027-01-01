import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Scene } from "../../../src/scene/contract/index.ts";
import { openProposer, type Draft } from "../../../src/scene/proposals/index.ts";
import { accepted, contract, needsProduct } from "../support.ts";

const fixture = (path: string): unknown => JSON.parse(readFileSync(new URL(`../../../contracts/experience/design/${path}`, import.meta.url), "utf8"));

test("the gallery template instantiates, fits and reverses through the Product proposal validator", needsProduct, async () => {
  const c = await contract();
  const original = accepted(c.readScene(fixture("art_direction/two-room.scene.v1.json")));
  const requests = fixture("templates/gallery.request.v1.json") as Record<string, unknown>;
  const proposer = await openProposer(c, { mayPropose: () => ({ allowed: true, reference: "synthetic fixture authority" }) });
  const apply = (request: unknown, scene: Scene): { draft: Draft; next: Scene } => {
    const draft = proposer.propose(request, scene);
    assert.ok(draft.status === "draft", JSON.stringify(draft));
    assert.equal(proposer.revalidate(draft, scene).status, "ready-for-review");
    return { draft, next: accepted(c.dryRun(scene, draft.envelope, draft.batch)).scene };
  };
  const reverse = (draft: Draft, next: Scene, expected: Scene): void => {
    assert.ok(draft.compensation.status === "verified");
    const undo = accepted(c.dryRun(next, c.bind(next), draft.compensation.batch)).scene;
    assert.deepEqual({ ...undo, revision: expected.revision }, expected);
  };
  const fitted = apply(requests.placement, original);
  assert.deepEqual(fitted.draft.changes.map(({ target, field }) => [target, field]), [["clay-west", "position"]]);
  assert.deepEqual(fitted.next.objects.find((o) => o.id === "clay-west")!.position, { x: -7.35, y: 0.5, z: -2.2 });
  const style = apply(requests.styleAfterPlacement, fitted.next);
  assert.deepEqual(style.draft.changes.map(({ target, field }) => [target, field]), [["clay-west", "material"]]);
  assert.deepEqual(style.next.settings, original.settings);
  reverse(style.draft, style.next, fitted.next);
  reverse(fitted.draft, fitted.next, original);
  const stale = proposer.propose(requests.placement, fitted.next);
  assert.ok(stale.status === "refused" && stale.refusal.code === "stale-revision");

  const instance = apply(requests.newInstance, original);
  assert.equal(instance.next.objects.length, original.objects.length + 1);
  assert.deepEqual(instance.next.objects.slice(0, original.objects.length), original.objects);
  const newBox = instance.next.objects.at(-1)!;
  assert.match(newBox.id, /^template-[a-f0-9]{32}$/);
  assert.deepEqual(newBox.size, { width: 1, height: 1, depth: 1 });
  reverse(instance.draft, instance.next, original);
});
