// Questions about one thing's records (#25). Expected values are worked out by hand in the comments.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readQuestion, type Answer, type Result, type SceneQuery } from "../../../src/scene/query/index.ts";
import { resolveFact, type SourceRecords } from "../../../src/scene/graph/index.ts";
import { box, contract, needsProduct } from "../support.ts";
import { exhibition, records, S } from "../graph/support.ts";
import { assistant, gist, without } from "./support.ts";

const answered = (r: Result): Answer => { assert.equal(r.status, "answered", JSON.stringify(r)); return r as Answer; };
const near = (a: unknown, b: number, digits = 6) => assert.ok(typeof a === "number" && Math.abs(a - b) < 0.6 * 10 ** -digits, `${a} is not ${b}`);
const of = (id: string) => ({ id });

/** The exhibition with two cameras, a turned crate with a child, a file, and a cue nobody can time. */
const studio = (edit: (s: ReturnType<typeof exhibition>) => void = () => {}) => exhibition(4, (s) => {
  const lens = { sensorFormat: "Full frame 3:2", sensorWidth: 36, sensorHeight: 24, focalLength: 18, focusDistance: 4, aperture: 2.8, aspect: "16:9" };
  s.objects.push(
    box("cam-1", 5, 6, [0.3, 0.4, 0.3], { kind: "camera", name: "A camera", params: lens, position: { x: 5, y: 0.5, z: 6 } }),
    box("cam-2", 5, 6, [0.3, 0.4, 0.3], { kind: "camera", params: { ...lens, aspect: "4:3" }, position: { x: 5, y: 0.5, z: 6 }, rotation: { x: 0, y: 180, z: 0 } }),
    box("crate", -5, 4, [2, 1, 1], { rotation: { x: 0, y: 90, z: 0 }, asset: "users/u1/crate.glb" }),
    box("handle", -5, 3, [0.1, 0.1, 0.1], { parentId: "crate", position: { x: -5, y: 0.5, z: 3 } }),
  );
  const score = s.settings["playback-score"] as { tracks: unknown[]; cues: { changes: unknown[]; trigger: unknown }[] };
  score.tracks.push({ id: "track-2", target: { kind: "object", id: "plinth-a" }, param: "level", base: 0.25 });
  score.cues[0]!.changes = [{ trackId: "track-1", curve: "linear", points: [{ at: 0, value: 0 }, { at: 4 * S, value: 1 }] }];
  score.cues[1]!.changes = [{ trackId: "track-2", curve: "step", points: [{ at: 0, value: 1 }] }];
  edit(s);
});
const only = (live: unknown): SourceRecords => records({ live });

test("sentences for these questions become typed queries", () => {
  const reads: [string, SceneQuery][] = [
    ["What is the parent of #door-1?", { kind: "hierarchy", of: of("door-1") }], ["What does the handle belong to?", { kind: "hierarchy", of: { name: "handle" } }],
    ["What colour is the crate?", { kind: "surface", of: { name: "crate" } }], ["What is #crate made of?", { kind: "surface", of: of("crate") }],
    ["Which lights point at #plinth-b?", { kind: "lighting", of: of("plinth-b"), ask: "lit-by" }], ["Where does #lamp-1 point?", { kind: "lighting", of: of("lamp-1"), ask: "aim" }],
    ["How bright is #plinth-b?", { kind: "lighting", of: of("plinth-b"), ask: "level" }],
    ["What does #cam-1 see?", { kind: "camera", of: of("cam-1"), subject: null }], ["Is #plinth-b in frame of #cam-1?", { kind: "camera", of: of("cam-1"), subject: of("plinth-b") }],
    ["Which file does #crate use?", { kind: "asset", of: of("crate") }],
    ["Where is #plinth-b in Z-up millimetres?", { kind: "in-frame", of: of("plinth-b"), frame: "z-up-mm" }],
    ["Where is #handle relative to #crate?", { kind: "in-frame", of: of("handle"), frame: { relativeTo: of("crate"), axes: null } }],
    ["Where is #handle relative to #crate along its own axes?", { kind: "in-frame", of: of("handle"), frame: { relativeTo: of("crate"), axes: "own" } }],
    ["When does cue #cue-1 fire?", { kind: "cue", of: of("cue-1") }], ["What is the level of #plinth-b at 3 s?", { kind: "cue-state", of: of("plinth-b"), seconds: 3 }],
    ["Where is #plinth-b?", { kind: "position", of: of("plinth-b") }],
  ];
  for (const [text, want] of reads) assert.deepEqual(readQuestion(text, "en"), want, text);
});

test("facts about one thing", needsProduct, async (t) => {
  const live = studio(), a = await assistant(only(live)), first = (r: Result) => answered(r).claims[0]!, values = (r: Result) => answered(r).claims.map((c) => c.value);

  await t.test("hierarchy: parents, children and mounts are kept apart", () => {
    assert.deepEqual(values(a.query({ kind: "hierarchy", of: of("handle") })), [["crate"], []]);
    assert.deepEqual(values(a.query({ kind: "hierarchy", of: of("crate") })), [[], ["handle"]]);
    assert.deepEqual(values(a.query({ kind: "hierarchy", of: of("lamp-1") })), [[], [], "bar-1"], "a mount is not a parent");
    assert.deepEqual(values(a.query({ kind: "hierarchy", of: of("bar-1") })), [[], [], ["lamp-1"]]);
  });

  await t.test("surface: a stored material is quoted, an absent one is not guessed", () => {
    assert.deepEqual(first(a.query({ kind: "surface", of: of("plinth-a") })).value, { material: "mat-1", color: "#808080", roughness: 0.8, metalness: 0 });
    assert.match(first(a.query({ kind: "surface", of: of("crate") })).statement, /No material is stored/);
    assert.equal(first(a.query({ kind: "surface", of: of("plinth-b") })).value, null);
  });

  await t.test("light: aim, throw and circle by hand, and never a level", () => {
    // Lamp centre (1, 4.6, 0), focus (5, 1, 0): √(4² + 3.6²) = √28.96. Circle 2·d·tan 13°.
    const lamp = answered(a.query({ kind: "lighting", of: of("lamp-1"), ask: "aim" }));
    near(lamp.claims[1]!.value, 5.381450); near(lamp.claims[2]!.value, 2 * Math.sqrt(28.96) * Math.tan((13 * Math.PI) / 180));
    assert.equal((lamp.claims[0]!.value as { mountedOn: string }).mountedOn, "bar-1");
    // plinth-b centre (5, 0.5, 0): atan(4.1/4) − atan(3.6/4) = 45.707° − 41.987° = 3.720°, inside 13°.
    const lit = first(a.query({ kind: "lighting", of: of("plinth-b"), ask: "lit-by" }));
    assert.deepEqual([lit.value, lit.ids], ["yes", ["lamp-1", "plinth-b"]]); assert.match(lit.statement, /3\.72° off/);
    assert.deepEqual(values(a.query({ kind: "lighting", of: of("plinth-a"), ask: "lit-by" })), [[]]);
    assert.equal(gist(a.say("How bright is #plinth-b?")), "! no-photometry");
  });

  await t.test("a target exactly on the beam's edge, or a fixture aimed at itself, is unknown", async () => {
    // Straight down from (1, 4.6, 0) with 90°: at 45° stands anything as far out as below. 0.5 high is 4.1 below.
    const edge = await assistant(only(studio((s) => { const l = s.objects.find((o) => o.id === "lamp-1")!; (l.params as { focus: unknown; beamAngle: number }).focus = { x: 1, y: 0, z: 0 }; (l.params as { beamAngle: number }).beamAngle = 90; (s.objects.find((o) => o.id === "plinth-b")!.position as { x: number }).x = 5.1; })));
    assert.equal(first(edge.query({ kind: "lighting", of: of("plinth-b"), ask: "lit-by" })).value, "unknown");
    const nowhere = await assistant(only(studio((s) => { (s.objects.find((o) => o.id === "lamp-1")!.params as { focus: unknown }).focus = { x: 1, y: 4.6, z: 0 }; })));
    assert.equal(first(nowhere.query({ kind: "lighting", of: of("plinth-b"), ask: "lit-by" })).value, "unknown");
  });

  await t.test("camera: field of view, gate and framing by hand", () => {
    // 16:9 on 36 × 24: 36 × 20.25. With 18 mm: 2·atan(1) = 90°, 2·atan(0.5625) = 58.715507°.
    const v = first(a.query({ kind: "camera", of: of("cam-1"), subject: null })).value as Record<string, number | number[]>;
    near(v.horizontalDeg, 90); near(v.verticalDeg, 58.715507); assert.deepEqual(v.gateMm, [36, 20.25]);
    // 4:3 is narrower than 3:2, so the height stays: 32 × 24.
    assert.deepEqual((first(a.query({ kind: "camera", of: of("cam-2"), subject: null })).value as { gateMm: number[] }).gateMm, [32, 24]);
    // cam-1 at z 6 looks along −z at plinth-b on z 0; its nearest face is 5.6 m away, half as wide as 0.4 m.
    const seen = answered(a.query({ kind: "camera", of: of("cam-1"), subject: of("plinth-b") }));
    assert.deepEqual(seen.claims.slice(1).map((c) => c.value), ["yes", { depthM: 6, focusDistanceM: 4 }]);
    assert.equal(answered(a.query({ kind: "camera", of: of("cam-2"), subject: of("plinth-b") })).claims[1]!.value, "no", "it looks the other way");
    assert.equal(answered(a.query({ kind: "camera", of: of("cam-2"), subject: of("plinth-b") })).claims.length, 2, "and has no distance in front of the lens");
    assert.equal(gist(a.query({ kind: "camera", of: of("crate"), subject: null })), "! not-a-camera");
  });

  await t.test("camera: a box over the frame edge is partial, one past it is out, one touching it is undecided", async () => {
    // 90° across at z 6: at z 0.4, the near face, the frame reaches 5.6 m to each side, and 6.4 m at the far face.
    const framed = async (x: number, width = 0.8, focalLength = 18) => {
      const moved = studio((s) => {
        delete s.settings["authoring-requirements/v1"];
        const o = s.objects.find((k) => k.id === "plinth-b")!; (o.position as { x: number }).x = x; (o.size as { width: number }).width = width;
        (s.objects.find((k) => k.id === "cam-1")!.params as { focalLength: number }).focalLength = focalLength;
      });
      return answered((await assistant(only(moved))).query({ kind: "camera", of: of("cam-1"), subject: of("plinth-b") })).claims[1]!.value;
    };
    assert.equal(await framed(0), "yes"); // near face from x −0.4; the frame starts at −0.6
    assert.equal(await framed(-0.5), "partial"); assert.equal(await framed(-3), "no");
    assert.equal(await framed(0, 1.2), "unknown"); // near corner at exactly −0.6
    assert.equal(await framed(5, 8, 36), "partial"); // the frame is 2.2 to 7.8 and the box 1 to 9: every corner is outside, and it still fills the frame
  });

  await t.test("camera: turned +90° about Y it looks along world −x", async () => {
    const side = await assistant(only(studio((s) => { const c = s.objects.find((k) => k.id === "cam-1")!; c.position = { x: 10, y: 0.5, z: 0 }; c.rotation = { x: 0, y: 90, z: 0 }; })));
    // plinth-b is at (5, 0.5, 0), 5 m along that view.
    assert.deepEqual(answered(side.query({ kind: "camera", of: of("cam-1"), subject: of("plinth-b") })).claims.slice(1).map((c) => c.value), ["yes", { depthM: 5, focusDistanceM: 4 }]);
  });

  await t.test("a file is named and not judged", () => {
    const r = answered(a.query({ kind: "asset", of: of("crate") }));
    assert.equal(r.claims[0]!.value, "users/u1/crate.glb"); assert.ok(r.uncertainty.some((u) => /file was not opened/.test(u)));
    assert.equal(first(a.query({ kind: "asset", of: of("plinth-a") })).value, null);
  });

  await t.test("other frames: Z up, and another object's own axes", () => {
    const c = first(a.query({ kind: "in-frame", of: of("handle"), frame: "z-up-mm" }));
    assert.deepEqual([c.value, c.unit, c.frame], [{ x: -5000, y: -3000, z: 500 }, "mm", "z-up-mm"]); // (−5, 0.5, 3) → (x, −z, y)
    assert.deepEqual(first(a.query({ kind: "in-frame", of: of("handle"), frame: "z-up-m" })).value, { x: -5, y: -3, z: 0.5 });
    assert.deepEqual(a.query({ kind: "in-frame", of: of("handle"), frame: { relativeTo: of("crate"), axes: null } }), { status: "needs-answers", questions: [{ about: "unknown-axes", field: "frame.axes", choices: ["world", "own"] }] });
    // Crate at (−5, 0.5, 4), turned +90° about Y, which carries its own +x to world −z. The handle is 1 m along world −z.
    assert.deepEqual(first(a.query({ kind: "in-frame", of: of("handle"), frame: { relativeTo: of("crate"), axes: "world" } })).value, { x: 0, y: 0, z: -1 });
    assert.deepEqual(first(a.query({ kind: "in-frame", of: of("handle"), frame: { relativeTo: of("crate"), axes: "own" } })).value, { x: 1, y: 0, z: 0 });
  });

  await t.test("cues: seconds when timed, unknown when somebody has to walk in", () => {
    assert.deepEqual(first(a.say("When does cue #cue-1 fire?")).value, { trigger: "time", seconds: 2 });
    assert.deepEqual(first(a.say("When does cue #cue-2 fire?")).value, { trigger: "zone-entry", seconds: "unknown" });
    // cue-1 at 2 s ramps 0 → 1 over 4 s: 0 before, 0.25 at 3 s, 1 from 6 s.
    assert.deepEqual([1, 3, 6, 9].map((s) => first(a.query({ kind: "cue-state", of: of("plinth-b"), seconds: s })).value), [0, 0.25, 1, 1]);
    const loose = first(a.query({ kind: "cue-state", of: of("plinth-a"), seconds: 3 }));
    assert.equal(loose.value, "unknown"); assert.match(loose.statement, /depends on whether cue-2 fired.*0\.25/);
    assert.equal(gist(a.query({ kind: "cue-state", of: of("plinth-b"), seconds: 21 })), "! out-of-range");
    assert.deepEqual(values(a.query({ kind: "cue-state", of: of("wall-1"), seconds: 1 })), [null]);
  });

  await t.test("two cues on one track: by time, and at the same moment by order", async () => {
    const pair = async (second: number, orders: [number, number]) => {
      const r = await assistant(only(studio((s) => {
        const score = s.settings["playback-score"] as { cues: { id: string; order: number; trigger: unknown; changes: unknown[] }[] }, step = (value: number) => [{ trackId: "track-1", curve: "step", points: [{ at: 0, value }] }];
        score.cues[0]!.changes = step(0.2); score.cues[0]!.order = orders[0];
        score.cues[1] = { ...score.cues[1]!, order: orders[1], trigger: { type: "time", at: second * S }, changes: step(0.7) };
      })));
      const c = first(r.query({ kind: "cue-state", of: of("plinth-b"), seconds: 5 }));
      return [c.value, /set by (.+)\./.exec(c.statement)![1]];
    };
    assert.deepEqual(await pair(2, [0, 1]), [0.7, "cue-1, cue-2"]); assert.deepEqual(await pair(2, [1, 0]), [0.2, "cue-2, cue-1"]);
    assert.deepEqual(await pair(1, [0, 1]), [0.2, "cue-2, cue-1"], "the later one wins whatever its order");
  });

  await t.test("every cited record resolves, and nothing changes the graph", async () => {
    const c0 = await contract();
    const graph = a.workspace.revisions[0]!.graph, before = JSON.stringify(graph);
    const all: SceneQuery[] = [{ kind: "hierarchy", of: of("handle") }, { kind: "surface", of: of("plinth-a") }, { kind: "lighting", of: of("lamp-1"), ask: "aim" }, { kind: "camera", of: of("cam-1"), subject: of("plinth-b") }, { kind: "asset", of: of("crate") }, { kind: "cue", of: of("cue-1") }, { kind: "cue-state", of: of("plinth-b"), seconds: 3 }];
    for (const q of all) for (const c of answered(a.query(q)).claims) {
      assert.ok(c.evidence.length, c.statement);
      for (const e of c.evidence) if (e.kind === "record") assert.notEqual(resolveFact(c0, only(live), e.locator), undefined);
    }
    assert.equal(JSON.stringify(graph), before);
  });

  await t.test("the product computes the same field of view and the same framing", async () => {
    const c = await contract(), optics = await c.modules.load<{ cameraOptics(p: unknown): { horizontal: number; vertical: number }; inFrustum(o: unknown, p: unknown, at: unknown): boolean }>("shared/lens/film/optics.ts");
    for (const id of ["cam-1", "cam-2"]) {
      const cam = live.objects.find((o) => o.id === id)!, theirs = optics.cameraOptics(cam.params), ours = first(a.query({ kind: "camera", of: of(id), subject: null })).value as { horizontalDeg: number; verticalDeg: number };
      near(ours.horizontalDeg, theirs.horizontal); near(ours.verticalDeg, theirs.vertical);
      assert.equal(optics.inFrustum(cam, cam.params, { x: 5, y: 0.5, z: 0 }), id === "cam-1");
    }
  });
});

test("hidden things stop an answer that would be wrong without them", needsProduct, async () => {
  const live = only(studio()), say = async (hidden: string, q: SceneQuery) => (await assistant(live, without(hidden))).query(q);
  assert.equal(gist(await say("object:crate", { kind: "hierarchy", of: of("handle") })), "! evidence-withheld", "not 'it has no parent'");
  assert.equal(gist(await say("object:bar-1", { kind: "lighting", of: of("lamp-1"), ask: "aim" })), "! evidence-withheld");
  assert.equal(gist(await say("material:mat-1", { kind: "surface", of: of("plinth-a") })), "! evidence-withheld", "not 'no material'");
  assert.equal(gist(await say("cue:cue-1", { kind: "cue-state", of: of("plinth-b"), seconds: 3 })), "! evidence-withheld");
  assert.equal(gist(await say("object:plinth-b", { kind: "camera", of: of("cam-1"), subject: of("plinth-b") })), "? unknown-object");
  const child = answered(await say("object:handle", { kind: "hierarchy", of: of("crate") }));
  assert.deepEqual(child.claims[1]!.value, []); assert.match(child.claims[1]!.statement, /No object you can read/); assert.ok(!JSON.stringify(child).includes("handle"));
  const lamp = answered(await say("object:lamp-1", { kind: "lighting", of: of("plinth-b"), ask: "lit-by" }));
  assert.ok(!JSON.stringify(lamp).includes("lamp-1")); assert.match(lamp.claims[0]!.statement, /none of the 0 fixtures you can read/);
});

// Faults that an independent review found in the first version.
test("each sentence gets the answer to its own question", needsProduct, async () => {
  const a = await assistant(only(studio())), said = (text: string) => a.say(text), first = (r: Result) => answered(r).claims[0]!;
  assert.equal(gist(said("Where does #cam-1 point?")), "! not-a-fixture"); assert.match(first(said("Where does #lamp-1 point?")).statement, /focused on x 5/);
  assert.match(first(said("Which lights point at #lamp-1?")).statement, /none of the 0 fixtures/, "a lamp does not light itself");
  assert.equal(gist(said("Which lights are on #bar-1?")), "! not-understood", "mounted or shining"); assert.deepEqual((gist(said("What hangs on #bar-1?")) as unknown[])[2], ["lamp-1"]);
  assert.deepEqual(first(said("What colour is #lamp-1?")).value, { lightColour: "#ffffff" });
});

test("a slanted beam past the corner of the frame is out, and one that touches it is undecided", needsProduct, async () => {
  const seen = async (x: number, y: number) => {
    const live = studio((s) => {
      delete s.settings["authoring-requirements/v1"]; const c = s.objects.find((o) => o.id === "cam-1")!; c.position = { x: 0, y: 10, z: 6 }; (c.params as { aspect: string }).aspect = "4:3";
      s.bounds = { ...(s.bounds as object), height: 30 } as never;
      s.objects.push(box("beam", 0, 0, [10, 0.1, 0.1], { kind: "fixture", group: "lights", params: structuredClone(s.objects.find((o) => o.id === "lamp-1")!.params), position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: -45 } }));
    });
    return answered((await assistant(only(live))).query({ kind: "camera", of: of("cam-1"), subject: of("beam") })).claims[1]!.value;
  };
  // 32 × 24 on 18 mm: at the far face, 6.05 m away, the frame's corner is at (5.378, 4.033) from its centre, 6.654 along the diagonal x + y.
  // The beam runs square to that diagonal. Its near side is 0.05 m closer than its centre: (x + y − 10)/√2 − 0.05.
  const off = (d: number) => { const k = (6.05 * (16 + 12)) / 18 + (0.05 + d) * Math.SQRT2; return seen(k / 2 + 0.672222, 10 + k / 2 - 0.672222); };
  assert.equal(await seen(7.6, 15.8), "no"); assert.equal(await off(0.01), "no"); assert.equal(await off(-0.01), "partial"); assert.equal(await off(0), "unknown");
});

test("hidden records do not come out by another way", needsProduct, async () => {
  const gone = studio((s) => { (s.settings["playback-score"] as { tracks: { target: { id: string } }[] }).tracks[0]!.target.id = "secret-gone"; });
  const cue = answered((await assistant(only(gone), without("object:secret-gone"))).query({ kind: "cue", of: of("cue-1") })); assert.ok(!JSON.stringify(cue).includes("secret")); assert.match(cue.claims[1]!.statement, /not in this revision/);
  assert.match(answered((await assistant(only(gone))).query({ kind: "cue", of: of("cue-1") })).claims[1]!.statement, /object secret-gone, which is not in this revision/);
  const say = async (hidden: string, q: SceneQuery, live = studio()) => gist((await assistant(only(live), without(hidden))).query(q));
  assert.equal(await say("asset:users/u1/crate.glb", { kind: "asset", of: of("crate") }), "! evidence-withheld");
  assert.equal(await say("camera:cam-1", { kind: "camera", of: of("cam-1"), subject: null }), "! evidence-withheld", "not 'it is no camera'");
  assert.equal(await say("light:lamp-1", { kind: "lighting", of: of("lamp-1"), ask: "aim" }), "! evidence-withheld");
  // A part without a material of its own takes its parent's.
  const parts = studio((s) => { (s.objects.find((o) => o.id === "crate")!)["material"] = "mat-1"; s.objects.push(box("lid", -5, 4, [0.2, 0.2, 0.2], { kind: "part", parentId: "crate", params: { name: "lid", meshRef: null, source: "manual", confidence: null, hidden: false, materialId: null } })); });
  assert.equal(((await say("object:none", { kind: "surface", of: of("lid") }, parts)) as { material: string }[])[0]!.material, "mat-1"); assert.equal(await say("object:crate", { kind: "surface", of: of("lid") }, parts), "! evidence-withheld");
});

test("a cue that cannot have fired yet leaves the value known", needsProduct, async () => {
  const at = async (trigger: object, seconds: number) => answered((await assistant(only(studio((s) => { (s.settings["playback-score"] as { cues: { trigger: unknown }[] }).cues[1]!.trigger = trigger; })))).query({ kind: "cue-state", of: of("plinth-a"), seconds })).claims[0]!.value;
  const held = { type: "manual", at: 10 * S }; assert.deepEqual([await at(held, 3), await at(held, 10), await at(held, 12)], [0.25, "unknown", "unknown"]);
});

// The next three come from a second review, by the session that owns the evaluation work.
test("a printed cue time finds its cue, a cue at the end never fires, and holds are mentioned", needsProduct, async () => {
  const run = async (at: number) => assistant(only(studio((s) => { const score = s.settings["playback-score"] as { cues: { trigger: unknown; changes: unknown }[] }; score.cues[0]!.trigger = { type: "time", at }; score.cues[0]!.changes = [{ trackId: "track-1", curve: "step", points: [{ at: 0, value: 0.4 }] }]; })));
  const state = (a: Awaited<ReturnType<typeof run>>, seconds: number) => answered(a.query({ kind: "cue-state", of: of("plinth-b"), seconds })).claims[0]!.value, S1 = S;
  // One frame at 23.976 fps is 2,002 ticks: 0.041708333… s, printed as 0.041708.
  const a = await run(2002), when = answered(a.query({ kind: "cue", of: of("cue-1") })), printed = (when.claims[0]!.value as { seconds: number }).seconds;
  assert.equal(S1, 48000); assert.equal(printed, 0.041708); assert.deepEqual([state(a, printed), state(a, 0.0417)], [0.4, 0]); assert.ok(when.uncertainty.some((u) => /stands still while a cue waits/.test(u)));
  const end = await run(20 * S); assert.equal(state(end, 20), 0); assert.ok(answered(end.query({ kind: "cue", of: of("cue-1") })).uncertainty.some((u) => /never fires/.test(u)));
});

test("an invisible thing is said to be invisible", needsProduct, async () => {
  const a = await assistant(only(studio((s) => { (s.objects.find((o) => o.id === "plinth-b")!)["visible"] = false; })));
  assert.ok(answered(a.query({ kind: "camera", of: of("cam-1"), subject: of("plinth-b") })).uncertainty.includes("plinth-b is marked invisible")); assert.ok(answered(a.query({ kind: "lighting", of: of("plinth-b"), ask: "lit-by" })).uncertainty.includes("plinth-b is marked invisible"));
});
