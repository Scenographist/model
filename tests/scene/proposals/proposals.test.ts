import assert from "node:assert/strict";
import { test } from "node:test";
import { canonical, digestOf } from "../../../src/product/index.ts";
import { sign, signatureMatches } from "../../../src/service/contract.ts";
import { openProposer, REQUEST_CONTRACT, type Draft, type Proposal, type ProposalAuthority } from "../../../src/scene/proposals/index.ts";
import { accepted, box, cad, contract, input, needsProduct, sceneOf } from "../support.ts";
import { exhibition, project, records, ref } from "../graph/support.ts";

type Raw = ReturnType<typeof sceneOf>;
const granted: ProposalAuthority = { mayPropose: () => ({ allowed: true, reference: "grant-1" }) };
const metres = (text: string, locale = "en") => ({ text, locale, evidence: "designer-supplied" });
const move = (subject: string, more: Record<string, unknown> = {}) => ({ kind: "move", instruction: {
  original: { text: "move it", locale: "en" }, subject, basis: "stated", plusMinus: null, kind: "offset", distance: { text: "1 m", locale: "en" }, direction: "right", observer: "audience", anchor: null, measure: null, ...more,
} });
const op = (value: Record<string, unknown>) => ({ kind: "operation", op: value, units: { length: "m", angle: "deg" } });

test("draft edits on a frozen scene", needsProduct, async (t) => {
  const c = await contract(), proposer = await openProposer(c, granted);
  const scene = () => sceneOf([box("a", 0, 0), box("b", 4, 0), box("child", 7, 0, [1, 1, 1], { parentId: "a" }), box("fixed", -5, 0, [1, 1, 1], { locked: true })]);
  const request = (raw: Raw, mayChange: Record<string, string[]>, actions: unknown[], more: Record<string, unknown> = {}) => ({
    contract: REQUEST_CONTRACT, sceneId: raw.id, projectId: raw.projectId, baseRevision: raw.revision, sceneDigest: c.digest(accepted(c.readScene(raw))), intent: "synthetic request", mayChange,
    body: { kind: "edit", actions, openQuestions: [] }, ...more,
  });
  /** Proposes, and checks every time that the input did not change by a byte. */
  const run = (raw: Raw, mayChange: Record<string, string[]>, actions: unknown[], more = {}, by = proposer): Proposal => {
    const req = request(raw, mayChange, actions, more), before = JSON.stringify(raw), asked = JSON.stringify(req);
    const result = by.propose(req, raw);
    assert.equal(JSON.stringify(raw), before);
    assert.equal(JSON.stringify(req), asked);
    return result;
  };
  const draft = (p: Proposal): Draft => { assert.equal(p.status, "draft", JSON.stringify(p)); return p as Draft; };
  const code = (p: Proposal) => (p.status === "refused" ? p.refusal.code : p.status);
  const about = (p: Proposal) => (p.status === "needs-answers" ? p.questions.map((q) => q.about) : p.status);

  await t.test("move changes one field, in metres, and never claims a commit", () => {
    const d = draft(run(scene(), { a: ["position"] }, [move("a")]));
    assert.deepEqual(d.changes, [{ target: "a", field: "position", before: { x: 0, y: 0.5, z: 0 }, after: { x: 1, y: 0.5, z: 0 }, unit: "m" }]);
    assert.deepEqual(d.batch, { baseRevision: 3, ops: [{ type: "move", id: "a", position: { x: 1, y: 0.5, z: 0 } }] }, "the product's own batch shape");
    assert.deepEqual([d.committed, d.predicted.revision, d.protected.lockedObjects], [false, 4, ["fixed"]]);
    assert.ok(d.unresolved.some((u) => /children do not follow.*child/.test(u)));
    assert.ok(d.notEvaluated.some((n) => n.startsWith("clearance")));
  });

  await t.test("rename and reparent", () => {
    const named = draft(run(scene(), { a: ["name"] }, [{ kind: "rename", target: "a", name: "Plinth" }]));
    assert.deepEqual([named.changes.map((x) => `${x.target}.${x.field}`), named.geometry], [["a.name"], []]);
    const child = draft(run(scene(), { child: ["parentId"] }, [{ kind: "reparent", target: "child", parentId: "b" }]));
    assert.deepEqual(child.changes.map((x) => [x.field, x.before, x.after]), [["parentId", "a", "b"]], "the child stays where it is in the world");
    assert.equal(child.compensation.status, "verified", JSON.stringify(child.compensation));
  });

  await t.test("resize reads the unit, in another language too", () => {
    const d = draft(run(scene(), { a: ["size"] }, [{ kind: "resize", target: "a", axis: "width", mode: "absolute", quantity: metres("1,5 m", "fr") }]));
    assert.deepEqual(d.changes[0]!.after, { width: 1.5, depth: 1, height: 1 });
  });

  await t.test("missing scale, missing point of view, estimates and unknown objects are asked about", () => {
    const s = scene();
    assert.deepEqual(about(run(s, { a: ["position"] }, [move("a", { distance: { text: "2", locale: "en" } })])), ["missing-unit"]);
    assert.deepEqual(about(run(s, { a: ["position"] }, [move("a", { observer: null })])), ["unknown-observer"]);
    assert.deepEqual(about(run(s, { a: ["position"] }, [move("a", { basis: "estimated" })])), ["estimated-length"]);
    assert.deepEqual(about(run(s, { a: ["position"] }, [{ ...op({ type: "move", id: "a", position: { x: 1, y: 0.5, z: 0 } }), units: null }])), ["missing-unit"]);
    assert.deepEqual(about(run(s, { zz: ["name"] }, [{ kind: "rename", target: "zz", name: "x" }])), ["unknown-object"]);
    assert.deepEqual(about(run(s, { a: ["position"], b: ["position"] }, [move("a", { anchor: "b", measure: "centres" }), move("b")])), ["the object it is measured from also changes in this request"]);
    assert.deepEqual(run(s, {}, [], { body: { kind: "abstain", reason: "no object fits" } }), { status: "abstained", reason: "no object fits" });
  });

  await t.test("locks hold, and cannot be lifted on the way", () => {
    const s = scene();
    const locked = run(s, { fixed: ["position"] }, [move("fixed")]);
    assert.ok(locked.status === "refused" && locked.refusal.code === "object-locked" && locked.refusal.violations[0]!.objectIds!.includes("fixed"));
    assert.equal(code(run(s, { fixed: ["locked", "position"] }, [op({ type: "set locked", id: "fixed", locked: false }), move("fixed")])), "lock-change");
    assert.equal(code(run(s, { a: ["position"] }, [move("a")], {}, { ...proposer })), "draft");
  });

  await t.test("the product's refusals pass through with their codes", async () => {
    const s = scene();
    assert.equal(code(run(s, { a: ["parentId"] }, [{ kind: "reparent", target: "a", parentId: "child" }])), "parent-cycle");
    assert.equal(code(run(s, { a: ["*"] }, [op({ type: "add", object: input(box("a", 8, 8)) })])), "duplicate-id");
    const withCad = sceneOf([cad]);
    assert.equal(code(run(withCad, { cad: ["size"] }, [op({ type: "resize", id: "cad", size: { width: 2, depth: 1, height: 1 } })])), "cad-apply-required");
    const painted = sceneOf([box("a", 0, 0, [1, 1, 1], { material: "m1" })], { settings: { "parts-materials": { materials: [{ id: "m1", name: "Paint", color: "#112233", roughness: 1, metalness: 0 }], locked: false } } });
    assert.equal(code(run(painted, { "setting:parts-materials": ["*"] }, [op({ type: "set scene setting", key: "parts-materials", value: { materials: [], locked: false } })])), "material-in-use");
  });

  await t.test("one bad operation refuses the whole batch", () => {
    const s = scene();
    const partial = run(s, { a: ["name"], b: ["position"] }, [{ kind: "rename", target: "a", name: "ok" }, op({ type: "move", id: "b", position: { x: 0.2, y: 0.5, z: 0 } })]);
    assert.equal(partial.status, "refused");
    assert.equal("batch" in partial, false);
    assert.equal(code(run(s, { a: ["name"] }, [{ kind: "rename", target: "a", name: "x" }, { kind: "rename", target: "a", name: "y" }])), "conflicting-actions");
  });

  await t.test("a change nobody asked for refuses the draft", () => {
    const s = scene();
    const p = run(s, { a: ["name"] }, [{ kind: "rename", target: "a", name: "x" }, move("b")]);
    assert.ok(p.status === "refused" && p.refusal.code === "unintended-change" && /b\.position/.test(p.refusal.message));
    assert.equal(code(run(s, { a: ["name"] }, [{ kind: "rename", target: "a", name: "a" }])), "no-change");
    const unmet = draft(run(s, { a: ["name"], b: ["name"] }, [{ kind: "rename", target: "a", name: "x" }]));
    assert.ok(unmet.unresolved.some((u) => /^b \(name\) was named but does not change/.test(u)));
  });

  await t.test("stale bases, other scenes, swapped content and missing rights are refused", async () => {
    const s = scene(), a = [move("a")], f = { a: ["position"] };
    const stale = run(s, f, a, { baseRevision: 2 });
    assert.ok(stale.status === "refused" && stale.refusal.code === "stale-revision" && stale.refusal.serverStatus === 409);
    assert.equal(code(run(s, f, a, { sceneDigest: "0".repeat(64) })), "snapshot-mismatch");
    assert.equal(code(run(s, f, a, { projectId: "other" })), "scene-mismatch");
    assert.equal(code(run(s, f, a, { extra: 1 })), "invalid-request");
    const denied = await openProposer(c, { mayPropose: ({ objectIds }) => ({ allowed: !objectIds.includes("a"), reference: "grant-2" }) });
    assert.equal(code(run(s, f, a, {}, denied)), "not-permitted");
  });

  await t.test("undo is verified by content, and refused when content cannot come back", () => {
    const s = scene(), d = draft(run(s, { a: ["position", "name"] }, [move("a"), { kind: "rename", target: "a", name: "x" }]));
    assert.equal(d.compensation.status, "verified");
    if (d.compensation.status !== "verified") return;
    // Played forward and back by hand, without the proposer.
    const start = accepted(c.readScene(s)), after = accepted(c.dryRun(start, d.envelope, d.batch)).scene;
    assert.equal(c.digest(after), d.predicted.sceneDigest);
    assert.deepEqual(d.compensation.validFor, { revision: 4, sceneDigest: c.digest(after) });
    const back = accepted(c.dryRun(after, c.bind(after), d.compensation.batch)).scene;
    assert.equal(canonical({ ...back, revision: 0 }), canonical({ ...start, revision: 0 }));
    const later = { ...structuredClone(after), title: "Later edit" };
    const wrong = c.dryRun(accepted(c.readScene(later)), c.bind(after), d.compensation.batch);
    assert.ok(!wrong.ok && wrong.refusal.code === "snapshot-mismatch", "a later edit invalidates the inverse");

    const removed = draft(run(s, { b: ["*"] }, [op({ type: "remove", id: "b" })]));
    assert.ok(removed.compensation.status === "verified" && removed.compensation.reordersObjects);
    const picture = sceneOf([box("a", 0, 0), box("b", 4, 0, [1, 1, 1], { provenance: "visual only" })]);
    const lost = draft(run(picture, { b: ["*"] }, [op({ type: "remove", id: "b" })]));
    assert.ok(lost.compensation.status === "unsupported" && /does not restore b\.provenance/.test(lost.compensation.reason), JSON.stringify(lost.compensation));
    const setting = draft(run(s, { "setting:lens-arch": ["*"] }, [op({ type: "set scene setting", key: "lens-arch", value: { units: "metric", minRouteWidth: 1, clearances: {}, sun: null } })]));
    assert.ok(setting.compensation.status === "unsupported" && /no operation removes a setting/.test(setting.compensation.reason));
    const lock = draft(run(s, { a: ["position", "locked"] }, [move("a"), op({ type: "set locked", id: "a", locked: true })]));
    assert.ok(lock.compensation.status === "unsupported" && /locked: move refused/.test(lock.compensation.reason), "undo may not lift a lock either");
  });

  await t.test("handoff checks the live scene again and never rebases", () => {
    const s = scene(), d = draft(run(s, { a: ["position"] }, [move("a")]));
    assert.deepEqual(proposer.revalidate(d, s), { status: "ready-for-review", draftDigest: d.digest, rights: "grant-1" });
    const again = (raw: unknown, x: Draft = d) => { const r = proposer.revalidate(x, raw); return r.status === "refused" ? r.refusal.code : r.status; };
    assert.equal(again({ ...s, revision: 4 }), "stale-revision");
    assert.equal(again({ ...s, title: "Other" }), "snapshot-mismatch");
    const forged = structuredClone(d) as unknown as { batch: { ops: { position: { x: number } }[] }; digest?: string };
    forged.batch.ops[0]!.position.x = 2;
    assert.equal(again(s, forged as unknown as Draft), "proposal-altered");
    const { digest: _, ...body } = forged;
    assert.equal(again(s, { ...body, digest: digestOf(body) } as unknown as Draft), "proposal-altered", "a new digest does not make it the same draft");
  });

  await t.test("a signed fixture keeps the reviewed batch, which still needs the current snapshot", () => {
    const raw = scene(), before = canonical(raw), d = draft(run(raw, { a: ["name"] }, [{ kind: "rename", target: "a", name: "Gallery plinth" }]));
    const key = new Uint8Array(32).fill(22), path = "/fixture/scene-preview";
    const metadata = { keyId: "fixture", timestampMs: "1000", nonce: "scene-preview-fixture" };
    const body = canonical(d), envelope = { ...metadata, signature: sign(key, "response", path, metadata, body) };
    assert.ok(signatureMatches(key, "response", path, envelope, body));
    const received = JSON.parse(body) as Draft;
    const changed = canonical({ ...received, batch: { ...received.batch, ops: [{ type: "rename", id: "a", name: "Other" }] } });
    assert.equal(signatureMatches(key, "response", path, envelope, changed), false);
    assert.equal(proposer.revalidate(received, raw).status, "ready-for-review");
    const after = accepted(c.dryRun(accepted(c.readScene(raw)), received.envelope, received.batch)).scene;
    assert.deepEqual(received.changes, [{ target: "a", field: "name", before: "a", after: "Gallery plinth", unit: null }]);
    assert.equal(c.digest(after), received.predicted.sceneDigest);
    const stale = proposer.revalidate(received, after);
    assert.ok(stale.status === "refused" && stale.refusal.code === "stale-revision");
    assert.equal(canonical(raw), before);
  });

  await t.test("rights are asked for again at handoff", async () => {
    let open = true;
    const p = await openProposer(c, { mayPropose: () => ({ allowed: open, reference: "grant-3" }) }), s = scene();
    const d = draft(run(s, { a: ["name"] }, [{ kind: "rename", target: "a", name: "x" }], {}, p));
    open = false;
    const r = p.revalidate(d, s);
    assert.ok(r.status === "refused" && r.refusal.code === "not-permitted");
  });
});

test("effects on a full exhibition: fixtures, rules, overlaps and the records that point here", needsProduct, async () => {
  const c = await contract(), proposer = await openProposer(c, granted), raw = exhibition();
  const graph = await project(records({ live: raw })), sceneDigest = c.digest(accepted(c.readScene(raw)));
  const ask = (mayChange: Record<string, string[]>, actions: unknown[], g = graph) => {
    const p = proposer.propose({ contract: REQUEST_CONTRACT, sceneId: raw.id, projectId: raw.projectId, baseRevision: raw.revision, sceneDigest, intent: "synthetic", mayChange, body: { kind: "edit", actions, openQuestions: ["is the plinth fragile?"] } }, raw, { graph: g });
    assert.equal(p.status, "draft", JSON.stringify(p));
    return p as Draft;
  };
  const left = (text: string) => [move("plinth-b", { direction: "left", distance: { text, locale: "en" } })];
  const plinth = ask({ "plinth-b": ["position"] }, left("3 m"));
  assert.deepEqual(plinth.rules.map((r) => [r.ruleId, r.before, r.after, r.actual]), [["rule-1", "satisfied", "satisfied", 7]]);
  assert.throws(() => ask({ "plinth-b": ["position"] }, left("6 m")), /rule-1: Keep the plinths apart requires 5 m; proposed 4 m/, "the product refuses an edit that breaks an authored rule");
  const uses = plinth.dependents!.map((d) => `${d.relation} ${d.from.split("#")[1]}`);
  for (const expected of ["targets track:track-1", "contains zone:zone-b", "about point-of-interest:poi-1", "constrains requirement:rule-1"]) assert.ok(uses.includes(expected), expected);
  assert.ok(plinth.unresolved.includes("asked by the proposer: is the plinth fragile?"));

  const bar = ask({ "bar-1": ["position"] }, [move("bar-1")]);
  assert.ok(bar.collateral.some((x) => x.target === "lamp-1" && x.field === "position"), "the hanging lamp moves with its bar");
  assert.ok(bar.changes.every((x) => x.target === "bar-1") && bar.unresolved.some((u) => /1 mounted fixture/.test(u)));
  assert.equal(bar.compensation.status, "verified");
  const barOnly = await openProposer(c, {
    mayPropose: ({ objectIds }) => ({ allowed: objectIds.every((id) => id === "bar-1"), reference: "grant-bar" }),
  });
  const before = canonical(raw);
  const denied = barOnly.propose(bar.request, raw, { graph });
  assert.ok(denied.status === "refused" && denied.refusal.code === "not-permitted");
  assert.equal(canonical(raw), before);
  const revoked = barOnly.revalidate(bar, raw);
  assert.ok(revoked.status === "refused" && revoked.refusal.code === "not-permitted");

  const old = await project(records({ live: exhibition(2) }));
  const stale = proposer.propose({ contract: REQUEST_CONTRACT, sceneId: raw.id, projectId: raw.projectId, baseRevision: raw.revision, sceneDigest, intent: "x", mayChange: { "plinth-a": ["name"] }, body: { kind: "edit", actions: [{ kind: "rename", target: "plinth-a", name: "y" }], openQuestions: [] } }, raw, { graph: old });
  assert.ok(stale.status === "refused" && stale.refusal.code === "stale-graph");
  assert.ok(graph.entities.some((e) => e.ref === ref("object", "plinth-b")));
});
