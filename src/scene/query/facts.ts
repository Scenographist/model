/**
 * Questions about one thing's own records: where it belongs, its surface, light,
 * camera, file, place in another frame, and cues. Everything is read from the
 * graph or computed here from what the graph holds. What the product does not
 * store is said to be unknown, not estimated.
 */
import { compare } from "../../product/index.ts";
import { convertPoint, frameChange, rotationXYZ, SCENE, transform, transpose, Z_UP_M, Z_UP_MM } from "../../spatial/geometry/frames.ts";
import type { Entity } from "../graph/index.ts";
import type { Answer, Claim, Evidence, Referent, SceneQuery } from "./types.ts";
import type { View } from "./view.ts";

interface Vec { readonly x: number; readonly y: number; readonly z: number }
type P3 = readonly [number, number, number];
type Body = Pick<Answer, "claims"> & Partial<Pick<Answer, "contradictions" | "uncertainty" | "invalidatedBy">>;
export type FactQuery = Extract<SceneQuery, { kind: "hierarchy" | "surface" | "lighting" | "camera" | "asset" | "in-frame" | "cue" | "cue-state" }>;
export interface PlaybackCode {
  sampleTracks(score: unknown, fires: readonly { cueId: string; tick: number; seq: number; pass: number }[], tick: number): { trackId: string; param: string; value: number }[];
}
/** What the caller lends: how a name becomes a thing, and how to stop or ask. */
export interface Kit {
  readonly view: View;
  readonly snapshot: unknown;
  readonly playback: PlaybackCode;
  referent(r: Referent, field: string, kinds?: readonly string[]): Entity;
  shape(o: Entity): Entity;
  claim(statement: string, value: unknown, ids: readonly string[], evidence: readonly Evidence[], more?: Partial<Claim>): Claim;
  record(e: Entity): Evidence;
  label(e: Entity): string;
  ask(about: string, field: string, choices?: readonly string[]): never;
  stop(reason: string, detail: string): never;
}

const at = (g: Entity): P3 => { const p = g.properties.position as Vec; return [p.x, p.y, p.z]; };
const minus = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: P3) => Math.hypot(...a);
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const tidy = (n: number, digits = 6) => Number(n.toFixed(digits)) + 0;
const rad = (d: number) => (d * Math.PI) / 180, deg = (r: number) => (r * 180) / Math.PI;
const rotationOf = (g: Entity) => { const r = g.properties.rotation as Vec; return rotationXYZ([r.x, r.y, r.z]); };
const point = (p: P3) => `x ${tidy(p[0])}, y ${tidy(p[1])}, z ${tidy(p[2])}`;
/** Lights and cameras are objects, and media are files. */
const TARGETS: Readonly<Record<string, string>> = { light: "object", camera: "object", media: "asset" };
const HOLDS = "seconds are places in the score, and the score stands still while a cue waits for the operator";
/** Directions closer than this to the edge of a beam or frame are not decided. */
const EDGE = 1e-9;

export function factsAbout(q: FactQuery, kit: Kit): Body {
  const { view, claim, record, label } = kit;
  const entity = (ref: string) => view.entities.get(ref)!;
  /** Anything of these kinds that exists and may not be read makes "there is none" untrue, so the question stops instead. */
  const complete = (o: Entity, ...kinds: string[]) => {
    if (view.graph.edges.some((e) => e.from === o.ref && kinds.includes(e.kind) && !view.edges.includes(e))) kit.stop("evidence-withheld", "the answer depends on something you may not read");
  };
  /** The same thing seen as a light or a camera. If that record exists and is hidden, "it is none" would be untrue. */
  const facet = (kind: string, o: Entity): Entity | undefined => view.one(kind, o.nativeKey) ?? (view.graph.entities.some((e) => e.kind === kind && e.nativeKey === o.nativeKey) ? kit.stop("evidence-withheld", "the answer depends on something you may not read") : undefined);
  const unseen = (...os: Entity[]) => os.filter((o) => o.properties.visible === false).map((o) => `${o.nativeKey} is marked invisible`);
  const issues = (...es: Entity[]) => es.flatMap((e) => e.issues.map((i) => `${e.nativeKey}: ${i}`));

  switch (q.kind) {
    case "hierarchy": {
      const o = kit.referent(q.of, "of"), above: Entity[] = [], claims: Claim[] = [];
      for (let here = o; ; ) {
        complete(here, "child-of", "mounted-on");
        const up = view.from(here.ref, "child-of")[0];
        if (!up) break;
        above.push((here = entity(up.to)));
      }
      const children = view.to(o.ref, "child-of").map((e) => entity(e.from)).sort((a, b) => compare(a.nativeKey, b.nativeKey));
      claims.push(claim(above.length ? `${label(o)} is a child of ${above.map(label).join(", itself a child of ")}.` : `${label(o)} has no parent; it stands directly in the scene.`, above.map((e) => e.nativeKey), [o, ...above].map((e) => e.nativeKey), [o, ...above].map(record)));
      claims.push(claim(children.length ? `Its children are ${children.map(label).join(", ")}.` : `No object you can read is a child of ${label(o)}.`, children.map((e) => e.nativeKey), [o, ...children].map((e) => e.nativeKey), [o, ...children].map(record)));
      const bar = view.from(o.ref, "mounted-on")[0], hung = view.to(o.ref, "mounted-on").map((e) => entity(e.from)).sort((a, b) => compare(a.nativeKey, b.nativeKey));
      if (bar) claims.push(claim(`It is mounted on ${label(entity(bar.to))}.`, bar.to === o.ref ? "unknown" : entity(bar.to).nativeKey, [o.nativeKey, entity(bar.to).nativeKey], [record(o), record(entity(bar.to))]));
      if (hung.length) claims.push(claim(`${hung.map(label).join(", ")} ${hung.length > 1 ? "are" : "is"} mounted on it.`, hung.map((e) => e.nativeKey), [o, ...hung].map((e) => e.nativeKey), [o, ...hung].map(record)));
      return { claims, uncertainty: ["every stored position is a world position, so a parent does not place its children"] };
    }
    case "surface": {
      const o = kit.referent(q.of, "of");
      complete(o, "assigned");
      const m = view.from(o.ref, "assigned")[0], light = facet("light", o);
      const shines = light ? [claim(`${label(o)} is a fixture; its light has the colour ${light.properties.colour}.`, { lightColour: light.properties.colour }, [o.nativeKey], [record(light)])] : [];
      if (!m) return { claims: [...shines, claim(`No material is stored for ${label(o)}.`, null, [o.nativeKey], [record(o)])], uncertainty: ["how it is drawn without a material is up to the program that draws it"] };
      const material = entity(m.to), p = material.properties as { color?: string; roughness?: number; metalness?: number }, known = p.color !== undefined, ids = [o.nativeKey, material.nativeKey];
      return {
        claims: [...shines, claim(known ? `${label(o)} has the material ${label(material)}: colour ${p.color}, roughness ${p.roughness}, metalness ${p.metalness}.` : `${label(o)} names the material ${material.nativeKey}, which the scene does not define.`, known ? { material: material.nativeKey, color: p.color, roughness: p.roughness, metalness: p.metalness } : "unknown", ids, [record(o), record(material)], m.derivation ? { algorithm: m.derivation.method } : {})],
        uncertainty: [...issues(material), "these are drawing parameters somebody entered, not a measurement of a real surface"],
      };
    }
    case "lighting": {
      const o = kit.referent(q.of, "of"), lights = [...view.entities.values()].filter((e) => e.kind === "light").sort((a, b) => compare(a.nativeKey, b.nativeKey));
      if (q.ask === "level") return kit.stop("no-photometry", "fixtures store a beam angle and a colour, and no light output, so no level can be worked out");
      const beam = (l: Entity) => {
        const p = l.properties as { focus: Vec; beamAngle: number; type: string; colour: string }, from = at(kit.shape(entity(view.from(l.ref, "is")[0]!.to)));
        const aim = minus([p.focus.x, p.focus.y, p.focus.z], from);
        return { ...p, from, aim, throwM: norm(aim) };
      };
      const own = facet("light", o), notes = ["the beam angle is taken as the full angle of a cone from the centre of the fixture's box", "brightness, spill, shadows and gobos are not considered"];
      if (q.ask === "aim") {
        if (!own) return kit.stop("not-a-fixture", `${o.nativeKey} is not a light, so no direction of light is stored for it`);
        complete(o, "mounted-on");
        const b = beam(own), g = kit.shape(o), bar = view.from(o.ref, "mounted-on")[0], width = 2 * b.throwM * Math.tan(rad(b.beamAngle / 2));
        return {
          claims: [
            claim(`${label(o)} is a ${b.type} with a ${b.beamAngle}° beam, colour ${b.colour}, focused on ${point([b.focus.x, b.focus.y, b.focus.z])} m${bar ? `, mounted on ${label(entity(bar.to))}` : ""}.`, { type: b.type, beamAngleDeg: b.beamAngle, colour: b.colour, focus: b.focus, mountedOn: bar ? entity(bar.to).nativeKey : null }, [o.nativeKey, ...(bar ? [entity(bar.to).nativeKey] : [])], [record(own), record(o)], { frame: "scene-world" }),
            claim(`It is ${tidy(b.throwM)} m from its focus point.`, tidy(b.throwM), [o.nativeKey], [record(own), record(g)], { unit: "m", frame: "scene-world" }),
            ...(b.throwM > 0 ? [claim(`Square to the beam, the lit circle there is ${tidy(width)} m across.`, tidy(width), [o.nativeKey], [record(own), record(g)], { unit: "m" })] : []),
          ],
          uncertainty: [...issues(own, g), ...unseen(o), ...notes],
        };
      }
      const g = kit.shape(o), target = at(g), found: Claim[] = [];
      for (const l of lights) if (l !== own) {
        const b = beam(l), to = minus(target, b.from), d = norm(to);
        if (!(b.throwM > 0) || !(d > 0)) { found.push(claim(`Whether ${label(l)} points at ${label(o)} cannot be said: it has no direction.`, "unknown", [l.nativeKey, o.nativeKey], [record(l), record(g)])); continue; }
        const off = deg(Math.acos(Math.min(1, Math.max(-1, (b.aim[0] * to[0] + b.aim[1] * to[1] + b.aim[2] * to[2]) / (b.throwM * d))))), half = b.beamAngle / 2;
        const value = Math.abs(off - half) <= 1e-6 ? "unknown" : off < half ? "yes" : "no";
        if (value !== "no") found.push(claim(`The centre of ${label(o)} is ${tidy(off, 3)}° off the axis of ${label(l)}, whose beam reaches ${half}° to each side${value === "yes" ? ", so it is inside the beam" : ": exactly at its edge"}.`, value, [l.nativeKey, o.nativeKey], [record(l), record(g)], { frame: "scene-world" }));
      }
      return { claims: found.length ? found : [claim(`The centre of ${label(o)} is in the beam of none of the ${lights.filter((l) => l !== own).length} fixtures you can read.`, [], [o.nativeKey], [record(g), ...lights.map(record)], { frame: "scene-world" })], uncertainty: [...notes, ...unseen(o, ...lights.map((l) => entity(view.from(l.ref, "is")[0]!.to))), "what stands between a fixture and the object is not checked"] };
    }
    case "camera": {
      const o = kit.referent(q.of, "of"), c = facet("camera", o) ?? kit.stop("not-a-camera", `${o.nativeKey} is not a camera`), g = kit.shape(o);
      const p = c.properties as { sensorWidth: number; sensorHeight: number; focalLength: number; focusDistance: number; aperture: number; aspect: string };
      const [w, h] = p.aspect.split(":").map(Number) as [number, number], ratio = w / h;
      if (!(ratio > 0)) return kit.stop("unsupported-aspect", `the aspect ${p.aspect} is not a ratio`);
      // The largest part of the sensor with the chosen shape.
      const gate = p.sensorWidth / p.sensorHeight > ratio ? [p.sensorHeight * ratio, p.sensorHeight] as const : [p.sensorWidth, p.sensorWidth / ratio] as const;
      const [fovH, fovV] = gate.map((x) => tidy(deg(2 * Math.atan(x / (2 * p.focalLength))))) as [number, number], model = "pinhole camera looking along its own −Z, +Y up";
      const claims = [claim(`${label(o)} has a ${p.focalLength} mm lens on a ${p.sensorWidth} × ${p.sensorHeight} mm sensor, framed ${p.aspect}. It sees ${fovH}° across and ${fovV}° high.`, { focalLengthMm: p.focalLength, sensorMm: [p.sensorWidth, p.sensorHeight], aspect: p.aspect, gateMm: gate.map((x) => tidy(x)), horizontalDeg: fovH, verticalDeg: fovV, aperture: p.aperture, focusDistanceM: p.focusDistance }, [o.nativeKey], [record(c)], { algorithm: `scene-query/v1; ${model}` })];
      if (q.subject) {
        const s = kit.referent(q.subject, "subject"), box = kit.shape(s), size = box.properties.size as { width: number; height: number; depth: number }, centre = at(box), turn = rotationOf(box), eye = at(g), back = transpose(rotationOf(g));
        const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z): P3 => { const c0 = transform(turn, [(x * size.width) / 2, (y * size.height) / 2, (z * size.depth) / 2]); return transform(back, minus([centre[0] + c0[0], centre[1] + c0[1], centre[2] + c0[2]], eye)); })));
        const local = transform(back, minus(centre, eye)), depth = -local[2];
        /** How far past the frame edge a corner is, as a slope. Zero is on the edge. */
        const past = corners.map(([x, y, z]) => (z >= -EDGE ? Infinity : Math.max(Math.abs(x) / -z - gate[0] / (2 * p.focalLength), Math.abs(y) / -z - gate[1] / (2 * p.focalLength))));
        const outside = past.filter((x) => x > EDGE).length, onEdge = past.some((x) => Math.abs(x) <= EDGE);
        // With every corner outside, a large box can still cross the frame. The frame is a cone of four rays from the lens. The two are
        // apart if a plane between them exists, and then one stands square to a side of either, or to an edge of each.
        const hx = gate[0] / (2 * p.focalLength), hy = gate[1] / (2 * p.focalLength), rays: P3[] = [[hx, hy, -1], [-hx, hy, -1], [-hx, -hy, -1], [hx, -hy, -1]];
        const sides = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as P3[]).map((a) => transform(back, transform(turn, a)));
        const planes = [...rays.map((a, i) => cross(a, rays[(i + 1) % 4]!)), ...sides, ...sides.flatMap((a) => rays.map((b) => cross(a, b)))].flatMap((n): P3[] => { const l = norm(n); return l < 1e-12 ? [] : [[n[0] / l, n[1] / l, n[2] / l], [-n[0] / l, -n[1] / l, -n[2] / l]]; });
        const apart = Math.max(-Infinity, ...planes.filter((n) => rays.every((k) => dot(n, k) <= 1e-12)).map((n) => Math.min(...corners.map((k) => dot(n, k)))));
        const value = apart > EDGE || corners.every(([, , z]) => z >= 0) ? "no" : outside === 0 ? (onEdge ? "unknown" : "yes") : apart >= -EDGE ? "unknown" : "partial";
        const words = { yes: "is wholly in frame", no: "is out of frame", partial: "is partly in frame, or its box crosses the frame edge", unknown: "touches the frame edge, which is not decided" }[value];
        claims.push(claim(`The box of ${label(s)} ${words}.`, value, [o.nativeKey, s.nativeKey], [record(c), record(g), record(box)], { frame: "scene-world", algorithm: `scene-query/v1; ${model}` }));
        if (depth > EDGE) claims.push(claim(`Its centre is ${tidy(depth)} m in front of the lens along the view; focus is set to ${p.focusDistance} m.`, { depthM: tidy(depth), focusDistanceM: p.focusDistance }, [o.nativeKey, s.nativeKey], [record(c), record(g), record(box)], { unit: "m", frame: "scene-world" }));
      }
      return { claims, uncertainty: [...issues(g), ...(q.subject ? unseen(kit.referent(q.subject, "subject")) : []), "lens distortion, breathing and depth of field are not modelled", ...(q.subject ? ["whether something stands in the way is not checked"] : [])] };
    }
    case "asset": {
      const o = kit.referent(q.of, "of"), g = kit.shape(o), key = g.properties.asset as string | null;
      if (key !== null && !view.mayName("asset", key)) return kit.stop("evidence-withheld", "the answer depends on something you may not read");
      return {
        claims: [claim(key === null ? `${label(o)} refers to no file; it is drawn from its own numbers.` : `${label(o)} refers to the file ${key}.`, key, [o.nativeKey], [record(g)])],
        uncertainty: [...issues(g), ...(key === null ? [] : ["the file was not opened: whether it exists, what it holds and who may use it are not established here"])],
      };
    }
    case "in-frame": {
      const o = kit.referent(q.of, "of"), g = kit.shape(o), p = at(g);
      if (typeof q.frame === "string") {
        const to = q.frame === "z-up-mm" ? Z_UP_MM : Z_UP_M, v = convertPoint(p, frameChange(SCENE, to)).map((x) => x + 0) as unknown as P3;
        return { claims: [claim(`The centre of ${label(o)} is at ${point(v)} ${to.unit} with Z up.`, { x: v[0], y: v[1], z: v[2] }, [o.nativeKey], [record(g)], { unit: to.unit as "m" | "mm", frame: q.frame, algorithm: "src/spatial/geometry/frames.ts: (x, y, z) → (x, −z, y)" })], uncertainty: [...issues(g), "a file's own axes and unit are its writer's choice; check them before comparing"] };
      }
      const from = kit.referent(q.frame.relativeTo, "frame.relativeTo"), base = kit.shape(from);
      if (from === o) return kit.ask("anchor-is-subject", "frame.relativeTo");
      if (q.frame.axes === null) return kit.ask("unknown-axes", "frame.axes", ["world", "own"]);
      const d = minus(p, at(base)), v = q.frame.axes === "world" ? d : transform(transpose(rotationOf(base)), d), value = { x: tidy(v[0]), y: tidy(v[1]), z: tidy(v[2]) };
      return { claims: [claim(`From the centre of ${label(from)}, along ${q.frame.axes === "world" ? "the scene's axes" : "its own axes"}, the centre of ${label(o)} is at ${point(v)} m.`, value, [o.nativeKey, from.nativeKey], [record(g), record(base)], { unit: "m", frame: q.frame.axes === "world" ? "scene-world" : "object-local", algorithm: "src/spatial/geometry/frames.ts: rotation X, then Y, then Z" })], uncertainty: issues(g, base) };
    }
    case "cue": {
      const c = kit.referent(q.of, "of", ["cue"]), clock = entity(view.from(c.ref, "in-score")[0]?.to ?? "") ?? kit.stop("evidence-withheld", "the answer depends on something you may not read");
      complete(c, "changes", "triggered-by-entry");
      const t = c.properties.trigger as { type: string; at?: number; after?: number }, tps = clock.properties.ticksPerSecond as number, seconds = (n: number) => tidy(n / tps);
      const zone = view.from(c.ref, "triggered-by-entry")[0], tracks = view.from(c.ref, "changes").map((e) => entity(e.to)).sort((a, b) => compare(a.nativeKey, b.nativeKey));
      const when = t.type === "time" ? `at ${seconds(t.at ?? 0)} s` : t.type === "zone-entry" ? `when somebody enters ${zone ? label(entity(zone.to)) : "its zone"}${t.after ? `, and not before ${seconds(t.after)} s` : ""}` : `when the operator says go${t.at === undefined ? "" : `, held at ${seconds(t.at)} s`}`;
      return {
        claims: [
          claim(`${label(c)} fires ${when}.`, t.type === "time" ? { trigger: t.type, seconds: seconds(t.at ?? 0) } : { trigger: t.type, seconds: "unknown" }, [c.nativeKey, ...(zone ? [entity(zone.to).nativeKey] : [])], [record(c), record(clock)]),
          claim(tracks.length ? `It changes ${tracks.map((x) => { const target = x.properties.target as { kind: string; id: string }; const kind = TARGETS[target.kind] ?? target.kind, gone = !view.graph.entities.some((e) => e.kind === kind && e.nativeKey === target.id); return `the ${x.properties.param} of ${view.mayName(kind, target.id) ? `${target.kind} ${target.id}` : `a ${target.kind}`}${gone ? ", which is not in this revision" : ""}`; }).join("; ")}.` : "It changes nothing that is stored.", tracks.map((x) => x.nativeKey), [c.nativeKey, ...tracks.map((x) => x.nativeKey)], [record(c), ...tracks.map(record)]),
        ],
        uncertainty: [...issues(c), ...(t.type === "time" ? [] : ["the moment is not known before it happens"]), HOLDS, ...((t.at ?? 0) >= (clock.properties.durationTicks as number) ? ["it stands at or after the end of the score, so the product never fires it"] : []), "this is what is stored, not what a console or a device did"],
      };
    }
    case "cue-state": {
      const o = kit.referent(q.of, "of", ["object", "zone"]), score = (kit.snapshot as { settings?: Record<string, unknown> }).settings?.["playback-score"] as { cues: { id: string; order: number; trigger: { type: string; at?: number; after?: number }; changes: { trackId: string }[] }[] } | undefined;
      const targets = [o, ...view.to(o.ref, "is").map((e) => entity(e.from))], tracks = [...new Set(targets.flatMap((t) => view.to(t.ref, "targets").map((e) => entity(e.from))))].sort((a, b) => compare(a.nativeKey, b.nativeKey));
      const clock = view.one("score", "playback-score");
      if (!score || !clock) return kit.stop("no-score", "this revision has no playback score you can read");
      // Half a microsecond of grace: answers print six digits, and a printed cue time has to find its cue.
      const tps = clock.properties.ticksPerSecond as number, tick = Math.floor(q.seconds * tps + 0.5e-6 * tps + 1e-6), end = clock.properties.durationTicks as number;
      if (tick > end) return kit.stop("out-of-range", `the score ends at ${tidy(end / tps)} s`);
      // The product never fires a cue that stands exactly at the end.
      const timed = score.cues.filter((c) => c.trigger.type === "time" && c.trigger.at! <= tick && c.trigger.at! < end).sort((a, b) => a.trigger.at! - b.trigger.at! || a.order - b.order || compare(a.id, b.id));
      const values = new Map(kit.playback.sampleTracks(score, timed.map((c, seq) => ({ cueId: c.id, tick: c.trigger.at!, seq, pass: 0 })), tick).map((v) => [v.trackId, v.value]));
      const claims = tracks.map((track) => {
        const touching = score.cues.filter((c) => c.changes.some((x) => x.trackId === track.nativeKey)), hidden = touching.some((c) => !view.one("cue", c.id));
        if (hidden) return kit.stop("evidence-withheld", "the answer depends on something you may not read");
        // A held cue cannot go before its moment, nor a zone cue before its delay.
        const loose = touching.filter((c) => c.trigger.type !== "time" && (c.trigger.at ?? c.trigger.after ?? 0) <= tick), fired = timed.filter((c) => touching.includes(c)), v = values.get(track.nativeKey)!, proof = [track, clock, ...touching.map((c) => view.one("cue", c.id)!)].map(record);
        const by = fired.length ? `set by ${fired.map((c) => c.id).join(", ")}` : "its starting value";
        return loose.length
          ? claim(`The ${track.properties.param} of ${label(o)} at ${q.seconds} s depends on whether ${loose.map((c) => c.id).join(", ")} fired. With timed cues only it is ${tidy(v)}, ${by}.`, "unknown", [o.nativeKey, track.nativeKey, ...touching.map((c) => c.id)], proof, { algorithm: "shared/playback/engine.ts#sampleTracks" })
          : claim(`The ${track.properties.param} of ${label(o)} at ${q.seconds} s is ${tidy(v)}, ${by}.`, tidy(v), [o.nativeKey, track.nativeKey, ...touching.map((c) => c.id)], proof, { algorithm: "shared/playback/engine.ts#sampleTracks" });
      });
      return { claims: claims.length ? claims : [claim(`No cue track you can read drives ${label(o)}.`, null, [o.nativeKey], [record(o)])], uncertainty: ["played once from the start, with no seek, loop or pause", HOLDS, "this is a calculation from the score, not what a console or a device did"] };
    }
  }
}
