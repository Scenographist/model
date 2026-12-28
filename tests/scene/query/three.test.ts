// Answers about random scenes against three.js (#25): objects and cameras turned about all three axes.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Claim } from "../../../src/scene/query/index.ts";
import { records } from "../graph/support.ts";
import { box, sceneOf } from "../support.ts";
import { random, three, threeSkip } from "../three.ts";
import { assistant } from "./support.ts";

const SCENES = 300, BOUNDS = { width: 60, depth: 60, height: 30 }, SENSOR = { sensorWidth: 36, sensorHeight: 24 };
type Thing = ReturnType<typeof box> & { position: Record<"x" | "y" | "z", number>; rotation: Record<"x" | "y" | "z", number>; size: Record<"width" | "height" | "depth", number>; params: Record<string, any> };

function randomScene(r: ReturnType<typeof random>) {
  const at = (low = 10, high = 18) => ({ x: r.between(-8, 8), y: r.between(low, high), z: r.between(-8, 8) }), angle = () => r.pick([0, 0, 90, -90, 180, r.between(-180, 180), r.between(-180, 180)]), side = (max = 3) => r.between(0.05, max);
  const things = [
    ...[0, 1, 2].map((i) => box(`o${i}`, 0, 0, [side(i ? 3 : 9), side(), side()], { position: at(), rotation: { x: angle(), y: angle(), z: angle() } })),
    ...[0, 1].map((i) => box(`s${i}`, 0, 0, [side(), side(), side()], { position: at(), rotation: { x: 0, y: r.pick([0, 90, 180, -90]), z: 0 } })),
    box("cam", 0, 0, [0.3, 0.4, 0.3], { kind: "camera", position: at(), rotation: { x: angle(), y: angle(), z: angle() }, params: { sensorFormat: "Full frame 3:2", ...SENSOR, focalLength: r.between(12, 120), focusDistance: 4, aperture: 2.8, aspect: r.pick(["16:9", "4:3", "1.85:1", "2.39:1"]) } }),
    box("bar", 0, 0, [4, 0.1, 0.1], { kind: "lighting_position", group: "world", position: { x: 20, y: 28, z: 20 }, params: { type: "bar", label: "LX1", length: 4, height: 28 } }),
    box("lamp", 0, 0, [0.3, 0.3, 0.3], { kind: "fixture", position: at(12, 17), params: { type: "profile", mode: "8 bit", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "bar", offset: 0, focus: at(), beamAngle: r.between(5, 90) } }),
  ] as unknown as Thing[];
  return { things, scene: sceneOf(things, { bounds: BOUNDS }) };
}

test("positions, distances, frames and beams in random scenes agree with three.js", { skip: threeSkip }, async () => {
  const T = await three(), r = random(25), seen = { scenes: 0, yes: 0, no: 0, partial: 0, lit: 0, wrongOrder: 0 };
  const vector = (p: { x: number; y: number; z: number }) => new T.Vector3(p.x, p.y, p.z), matrix = (o: Thing, order = "ZYX") => new T.Matrix4().makeRotationFromEuler(new T.Euler(...["x", "y", "z"].map((k) => T.MathUtils.degToRad(o.rotation[k as "x"])), order)).setPosition(vector(o.position));
  const solid = ({ size: s }: Thing) => new T.Box3(new T.Vector3(-s.width / 2, -s.height / 2, -s.depth / 2), new T.Vector3(s.width / 2, s.height / 2, s.depth / 2));
  const near = (a: unknown, b: number, what: string, within = 2e-6) => assert.ok(typeof a === "number" && Math.abs(a - b) <= within, `${what}: ${a}, three.js has ${b}`);
  for (let tries = 0; seen.scenes < SCENES; tries++) {
    assert.ok(tries < 3 * SCENES, "too many random scenes were refused");
    const { things, scene } = randomScene(r), get = (id: string) => things.find((o) => o.id === id)!;
    // The product refuses scenes whose boxes overlap. No other refusal is expected here.
    const a = await assistant(records({ live: scene })).catch((e: Error) => { assert.match(e.message, /^overlap:/); return null; });
    if (!a) continue;
    seen.scenes++;
    const ask = (query: unknown): readonly Claim[] => { const x = a.query(query); assert.equal(x.status, "answered", JSON.stringify(x)); return (x as { claims: readonly Claim[] }).claims; };
    const cam = get("cam"), lamp = get("lamp"), one = get(`o${r.int(3)}`), of = (o: Thing) => ({ id: o.id }), where = `scene ${tries}`;

    const own = vector(one.position).applyMatrix4(matrix(cam).invert()), told = ask({ kind: "in-frame", of: of(one), frame: { relativeTo: of(cam), axes: "own" } })[0]!.value as Record<string, number>;
    for (const k of ["x", "y", "z"]) near(told[k], own[k], `${where}: ${one.id} ${k} on the camera's axes`);
    // The other reading of three angles has to give other numbers, or this test could not tell them apart.
    if (own.distanceTo(vector(one.position).applyMatrix4(matrix(cam, "XYZ").invert())) > 0.01) seen.wrongOrder++;
    near(ask({ kind: "distance", between: [of(one), of(cam)], measure: "centres" })[0]!.value, vector(one.position).distanceTo(vector(cam.position)), `${where}: centres`);
    // Going back and forth between two upright boxes ends at their nearest points.
    const [p, q] = ["s0", "s1"].map((id) => solid(get(id)).applyMatrix4(matrix(get(id))));
    let point = vector(get("s0").position);
    for (let i = 0; i < 40; i++) point = q.clampPoint(p.clampPoint(point, new T.Vector3()), new T.Vector3());
    near(ask({ kind: "distance", between: [{ id: "s0" }, { id: "s1" }], measure: "clear-gap" })[0]!.value, p.distanceToPoint(point), `${where}: clear gap`, 1e-5);

    const aim = vector(lamp.params["focus"]).sub(vector(lamp.position)), off = T.MathUtils.radToDeg(aim.angleTo(vector(one.position).sub(vector(lamp.position)))), half = lamp.params["beamAngle"] / 2;
    near(ask({ kind: "lighting", of: of(lamp), ask: "aim" })[1]!.value, aim.length(), `${where}: throw`);
    if (Math.abs(off - half) > 1e-5) { assert.equal(ask({ kind: "lighting", of: of(one), ask: "lit-by" })[0]!.value === "yes", off < half, `${where}: ${off}° off, ${half}° to each side`); if (off < half) seen.lit++; }

    const [w, h] = cam.params["aspect"].split(":").map(Number), up = Math.min(SENSOR.sensorHeight, (SENSOR.sensorWidth * h) / w) / (2 * cam.params["focalLength"]), across = (up * w) / h, view = matrix(cam).invert();
    // How far a point in front of the lens lies inside each side of the frame. Below zero is outside.
    const sides = [(v: any) => across * -v.z - v.x, (v: any) => across * -v.z + v.x, (v: any) => up * -v.z - v.y, (v: any) => up * -v.z + v.y];
    for (const o of things.filter((x) => /^[os]\d$/.test(x.id))) {
      const place = view.clone().multiply(matrix(o)), { width, height, depth } = o.size, corner = (i: number) => new T.Vector3((i & 1 ? width : -width) / 2, (i & 2 ? height : -height) / 2, (i & 4 ? depth : -depth) / 2).applyMatrix4(place);
      // The frame has no end, so a box in it always has a face in it. Cut every face at the four sides and see what is left.
      const left = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]].some((face) => sides.reduce((ring: any[], side) => ring.flatMap((v, i) => {
        const next = ring[(i + 1) % ring.length], d = side(v), e = side(next), cut = d * e < 0 ? [v.clone().lerp(next, d / (d - e))] : [];
        return d >= 0 ? [v, ...cut] : cut;
      }), face.map(corner)).length > 0);
      const slack = Math.min(...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => sides.map((s) => s(corner(i))))), want = slack >= 0 ? "yes" : left ? "partial" : "no";
      assert.equal(ask({ kind: "camera", of: of(cam), subject: of(o) })[1]!.value, want, `${where}: ${o.id} in the frame`);
      seen[want]++;
    }
  }
  assert.ok(seen.yes >= 5 && seen.partial >= 30 && seen.no >= 500 && seen.lit >= 10 && seen.wrongOrder >= 100, JSON.stringify(seen));
});
