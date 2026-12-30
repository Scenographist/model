import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS, compareGraphs, inputDigestOf, projectExperience, readGraph, resolveFact, staleReasons, timeline, type ExperienceGraph } from "../../../src/scene/graph/index.ts";
import { contract, box, needsProduct } from "../support.ts";
import { exhibition, full, productReaders, project, publication, records, ref, reference, take } from "./support.ts";

const code = (expected: string) => (error: { code?: string }) => { assert.equal(error.code, expected); return true; };
const entity = (g: ExperienceGraph, kind: string, key: string) => { const e = g.entities.find((x) => x.ref === ref(kind, key)); assert.ok(e, `${kind} ${key}`); return e; };
const edge = (g: ExperienceGraph, kind: string, from: string, to?: string) => { const e = g.edges.find((x) => x.kind === kind && x.from === from && (!to || x.to === to)); assert.ok(e, `${from} ${kind}`); return e; };
const area = (g: ExperienceGraph, name: string) => g.areas.find((a) => a.area === name)!;

test("all fourteen areas carry facts when the records exist", needsProduct, async () => {
  const g = await project(full(), "take-1");
  assert.equal(g.areas.length, 14);
  for (const name of AREAS) assert.ok(area(g, name).entities > 0, name);
  assert.equal(edge(g, "constrains", ref("requirement", "rule-1")).to, ref("object", "plinth-a"));
  assert.equal(entity(g, "evaluation", "rule-1").properties.actual, 10);
  assert.deepEqual(entity(g, "evaluation", "rule-1").derivation!.inputs, [ref("requirement", "rule-1"), ref("geometry", "plinth-a"), ref("geometry", "plinth-b")]);
  assert.match(edge(g, "contradicts", ref("reference", "ref-a")).issues[0]!, /width is 2 m and 3 m/);
  assert.equal(edge(g, "opens", ref("object", "door-1")).to, ref("object", "wall-1"));
  assert.equal(edge(g, "mounted-on", ref("object", "lamp-1")).to, ref("object", "bar-1"));
  assert.equal(entity(g, "light", "lamp-1").properties.luminousFlux, null);
  assert.deepEqual(g.edges.filter((e) => e.kind === "visits").map((e) => [e.to, e.order]), [[ref("stop", "stop-1"), 0], [ref("stop", "stop-2"), 1]]);
  assert.equal(entity(g, "route", "route-1").properties.traversable, "not-evaluated");
  assert.equal(edge(g, "targets", ref("track", "track-1")).status, "valid");
  assert.equal(entity(g, "score", "playback-score").properties.ticksPerSecond, 48_000);
  assert.deepEqual((entity(g, "rehearsal", "rehearsal-1").properties.occurrences as { cue: string }[]).map((o) => o.cue), ["cue-1"]);
  assert.equal(edge(g, "approves", ref("review-decision", "dec-1")).to, ref("take", "take-1"));
  assert.equal(edge(g, "derived-from", ref("package", "pkg-1")).to, ref("take", "take-1"));
  assert.deepEqual(entity(g, "publication", publication("take-1", 3).publicationId).properties.proxies, ["plinth-a"]);
});

test("a scene without those records reports what is missing in every area it lacks", needsProduct, async () => {
  const g = await project(records({ live: exhibition(3, (s) => { s.settings = {}; s.objects[2]!.material = "Oak"; }) }));
  const empty = ["intent", "references", "visitor-experience", "environment", "time", "sensors", "constraints", "simulation", "revisions-approvals", "deliverables"];
  for (const name of empty) { assert.equal(area(g, name).entities, 0, name); assert.ok(area(g, name).gaps.length > 0, name); }
  assert.equal(area(g, "sensors").mapping, "missing");
  assert.equal(entity(g, "material", "Oak").status, "unresolved", "a named material without a palette entry is unknown, not guessed");
});

test("every fact resolves to the record and revision it was read from", needsProduct, async () => {
  const input = full(), c = await contract();
  for (const which of ["live", "take-1"]) {
    const g = await project(input, which);
    for (const fact of [...g.entities, ...g.edges]) assert.notEqual(resolveFact(c, input, fact.source), undefined);
    for (const e of g.entities) assert.ok(e.kind && e.nativeKey && e.projectId === "project-1" && e.sceneId === "scene-1" && /^[0-9a-f]{64}$/.test(e.digest) && e.validator);
  }
  const g = await project(input, "take-1");
  assert.equal((resolveFact(c, input, entity(g, "zone", "zone-b").source) as { name: string }).name, "Gallery");
  const edited = { ...input, takes: input.takes!.map((t) => ({ ...t, snapshot: exhibition(3, (s) => { s.title = "Other"; }) })) };
  assert.throws(() => resolveFact(c, edited, entity(g, "zone", "zone-b").source), code("stale-source"));
});

test("rebuilding, in any input order, gives the same bytes and changes no input", needsProduct, async () => {
  const input = full(), before = JSON.stringify(input);
  const a = await project(input), b = await project(input);
  const reversed = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v])) as unknown as typeof input;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(await project(reversed)), JSON.stringify(a));
  assert.equal(JSON.stringify(input), before);
  assert.throws(() => { (a.entities as unknown[]).push({}); }, TypeError);
});

test("two edits are compared by id: rename, move, removal, dangling cue and stale verdict", needsProduct, async () => {
  const input = full(), first = await project(input, "take-1"), second = await project(input, "take-2");
  const moved = compareGraphs(first, second);
  assert.deepEqual(moved.changed.find((c) => c.ref === ref("object", "plinth-a"))!.renamed, { from: "Plinth", to: "Plinth, moved" });
  assert.deepEqual(moved.changed.find((c) => c.ref === ref("geometry", "plinth-a"))!.fields, ["properties.position"]);
  assert.ok(moved.invalidated.some((i) => i.ref === ref("evaluation", "rule-1") && i.because[0]!.includes("properties.position")));
  assert.deepEqual(moved.tombstones, []);

  const removed = await project(records({ live: exhibition(5, (s) => {
    s.objects = s.objects.filter((o) => o.id !== "plinth-b");
    const plan = s.settings["lens-experience"] as { zones: { objectIds: string[] }[]; pointsOfInterest: unknown[] };
    plan.zones[1]!.objectIds = []; plan.pointsOfInterest = []; delete s.settings["authoring-requirements/v1"];
  }) }));
  const delta = compareGraphs(second, removed);
  const stone = delta.tombstones.find((t) => t.ref === ref("object", "plinth-b"))!;
  assert.deepEqual([stone.lastRevision, stone.removedBy], [4, 5]);
  assert.deepEqual(stone.danglingFrom, [ref("track", "track-1")], "the score still targets it");
  assert.equal(edge(removed, "targets", ref("track", "track-1")).status, "unresolved");
  assert.ok(delta.notSupplied.includes(ref("package", "pkg-1")), "a package that was not supplied is not a deleted package");
  assert.ok(!delta.tombstones.some((t) => t.kind === "package"));
  assert.throws(() => compareGraphs(removed, second), code("wrong-order"));
});

test("validity intervals close on change, removal and return", needsProduct, async () => {
  const at = (revision: number, x: number | null) => project(records({ live: exhibition(revision, (s) => { s.settings = {}; s.objects[2]!.material = null; if (x !== null) s.objects.push(box("extra", x, 5)); }) }));
  const history = timeline([await at(1, 1), await at(2, 1), await at(4, 2), await at(5, null), await at(6, 2)]);
  assert.deepEqual(history.get(ref("geometry", "extra"))!.map((i) => [i.from, i.to]), [[1, 4], [4, 5], [6, null]]);
  assert.deepEqual(history.get(ref("object", "extra"))!.map((i) => [i.from, i.to]), [[1, 5], [6, null]]);
});

test("identical labels stay two objects, and equal ids in two tenants never meet", needsProduct, async () => {
  const mine = await project(records());
  assert.deepEqual(mine.entities.filter((e) => e.label === "Plinth" && e.kind === "object").map((e) => e.nativeKey), ["plinth-a", "plinth-b"]);
  const theirs = await projectExperience(await contract(), await productReaders(), { ...records({ live: exhibition(3, (s) => { Object.assign(s, { projectId: "project-2" }); }) }), projectId: "project-2" }, { revisionOf: "live" });
  const refs = new Set(mine.entities.map((e) => e.ref));
  assert.ok(theirs.entities.every((e) => !refs.has(e.ref)));
  assert.throws(() => compareGraphs(mine, theirs), code("scope-mismatch"));
  await assert.rejects(project(records({ live: exhibition(3, (s) => { Object.assign(s, { projectId: "project-2" }); }) })), code("scope-mismatch"));
});

test("a parent cycle is refused by the product's validator, a take cycle here", needsProduct, async () => {
  await assert.rejects(project(records({ live: exhibition(3, (s) => { s.objects[2]!.parentId = "plinth-b"; s.objects[3]!.parentId = "plinth-a"; }) })), code("parent-cycle"));
  await assert.rejects(project(records({ takes: [take("a", exhibition(1), { parentTakeId: "b" }), take("b", exhibition(2), { parentTakeId: "a" })] })), code("take-cycle"));
});

test("a sensor without calibration and a reading without a time stay unresolved; a wrong unit is refused", needsProduct, async () => {
  const input = full(), g = await project(input);
  assert.deepEqual(entity(g, "sensor-proposal", "sensor-1").issues, ["no calibration was supplied"]);
  assert.equal(entity(g, "sensor-proposal", "sensor-1").properties.physicalAuthority, "none");
  assert.equal(edge(g, "would-fire", ref("sensor-proposal", "sensor-1")).to, ref("cue", "cue-2"));
  assert.equal(entity(g, "observation", "lux-1").status, "unresolved");
  await assert.rejects(project({ ...input, environment: [{ ...input.environment![0]!, unit: "footcandle" }] }), code("invalid-units"));
});

test("a revoked export keeps its place and loses its content", needsProduct, async () => {
  const input = full(), pub = publication("take-1", 3), before = await project(input, "take-1");
  const revoked = { ...input, grants: [{ record: "publication" as const, id: pub.publicationId, status: "revoked" as const, reference: "decision-9" }] };
  const after = await project(revoked, "take-1"), node = entity(after, "publication", pub.publicationId);
  assert.equal(node.status, "withheld");
  assert.deepEqual(node.properties, {});
  assert.ok(!JSON.stringify(after).includes("secret-name"), "file names go with the content");
  assert.ok(JSON.stringify(before).includes("secret-name"));
  assert.deepEqual(compareGraphs(before, after).changed.find((c) => c.ref === node.ref)!.rights, { from: "unknown", to: "revoked" });
  const state = { revision: before.revision, sceneDigest: before.sceneDigest, productCommit: before.productCommit, registrationDigest: before.registrationDigest };
  assert.deepEqual(staleReasons(before, { ...state, inputDigest: inputDigestOf(revoked) }), ["input-records-or-rights"], "the older graph may no longer be used");
  assert.deepEqual(staleReasons(before, { ...state, inputDigest: inputDigestOf(input) }), []);
  const c = await contract(), source = entity(before, "publication", pub.publicationId).source;
  assert.deepEqual(resolveFact(c, input, source), pub.manifest);
  assert.throws(() => resolveFact(c, revoked, source), code("access-withdrawn"));
  assert.throws(() => resolveFact(c, revoked, node.source), code("access-withdrawn"));
  const closed = { ...input, grants: [{ record: "scene", id: "scene-1", status: "denied", reference: "decision-1" }] } as const;
  assert.throws(() => resolveFact(c, closed, source), code("access-withdrawn"));
  await assert.rejects(project(closed, "take-1"), code("access-withdrawn"));
});

test("an approval stops counting when its link is revoked or expires, or a later decision replaces it", needsProduct, async () => {
  const input = full(), link = input.reviewLinks![0]!, first = input.reviewDecisions![0]!;
  const status = async (more: Partial<typeof input>) => edge(await project({ ...input, ...more }, "take-1"), "approves", ref("review-decision", "dec-1"));
  assert.equal((await status({})).status, "valid");
  assert.match((await status({ reviewLinks: [{ ...link, revokedAt: "2026-12-05T00:00:00Z" }] })).issues[0]!, /revoked/);
  const expires = { reviewLinks: [{ ...link, expiresAt: "2026-12-20T00:00:00Z" }] };
  assert.match((await status(expires)).issues[0]!, /expired/);
  assert.equal((await status({ ...expires, asOf: "2026-12-10T00:00:00Z" })).status, "valid");
  assert.notEqual(inputDigestOf({ ...input, ...expires }), inputDigestOf({ ...input, ...expires, asOf: "2026-12-10T00:00:00Z" }), "expiry alone makes a graph stale");
  assert.match((await status({ reviewDecisions: [first, { ...first, id: "dec-2", decision: "changes_requested", createdAt: "2026-12-04T10:00:00Z" }] })).issues[0]!, /replaced by decision dec-2/);
});

test("ambiguous, forged and unknown inputs are refused", needsProduct, async () => {
  const input = full(), pub = input.publications![0]!;
  await assert.rejects(project({ ...input, publications: [{ ...pub, digest: "0".repeat(64) }] }), code("digest-mismatch"));
  await assert.rejects(project({ ...input, takes: [input.takes![0]!, input.takes![0]!] }), code("ambiguous-identity"));
  await assert.rejects(project({ ...input, takes: [take("take-1", exhibition(3), { sceneRevision: 9 })] }, "take-1"), code("revision-mismatch"));
  await assert.rejects(project(input, "take-9"), code("unknown-take"));
  await assert.rejects(project({ ...input, references: [reference("ref-a", 2, { extra: true })] }), code("invalid-reference"));
  await assert.rejects(project({ ...input, rehearsals: [{ ...input.rehearsals![0]!, journal: { ...(input.rehearsals![0]!.journal as object), planDigest: "0".repeat(64) } }] }), code("invalid-rehearsal"));
  const g = await project(input);
  assert.throws(() => readGraph({ ...g, contract: "scenographist-model.experience-graph/v9" }), code("unknown-graph-version"));
  assert.throws(() => readGraph({ ...g, revision: 99 }), code("digest-mismatch"));
  assert.throws(() => compareGraphs(g, { ...g, sceneDigest: "x" } as ExperienceGraph), code("digest-mismatch"));
  const twin = await project(records({ live: exhibition(4) }));
  assert.throws(() => compareGraphs(g, twin), code("conflicting-revision"));
});

test("a stored setting nobody interprets is kept as unsupported, by digest", needsProduct, async () => {
  const setting = entity(await project(records()), "setting", "lens-stage");
  assert.equal(setting.status, "unsupported");
  assert.match(setting.properties.valueDigest as string, /^[0-9a-f]{64}$/);
});
