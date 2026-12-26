/**
 * What a scene and its files ask of the viewport, checked before anything is
 * drawn (#26). "unknown" means that a fact is missing. It never counts as met.
 * Nothing here says that a picture looks right: that needs a rendered image and
 * the comparison of `src/production/render`.
 */
import type { Scene } from "../contract/index.ts";
import type { LookFacts } from "./files.ts";
import { brightestGain, depthStepM, linearOf, shadowTexelM, upwardGain, VIEWPORT } from "./viewport.ts";

export type LookState = "met" | "not-met" | "unknown";
export interface LookResult { readonly check: string; readonly state: LookState; readonly ids: readonly string[]; readonly detail: string }
/** Read from the device that will draw, or decided by a person. Nothing is assumed when they are absent. */
export interface LookLimits { readonly maxTextureSize?: number; readonly triangles?: number; readonly drawCalls?: number; readonly textureBytes?: number; /** The smallest gap between two surfaces that has to stay visible. */ readonly separationM?: number }
export interface LookInput { readonly files?: Readonly<Record<string, LookFacts>>; readonly limits?: LookLimits; readonly sun?: boolean }

interface CameraParams { sensorWidth: number; sensorHeight: number; focalLength: number; aspect: string }
interface Material { id: string; color: string; roughness: number; metalness: number }
const ASPECT: Readonly<Record<string, number>> = { "2.39:1": 2.39, "1.85:1": 1.85, "16:9": 16 / 9, "4:3": 4 / 3 };
/** The angle through the part of the sensor that the picture format uses. */
export function lensAngles(p: CameraParams): { horizontal: number; vertical: number } | null {
  const a = Object.hasOwn(ASPECT, p.aspect) ? ASPECT[p.aspect]! : null;
  if (a === null) return null;
  const width = Math.min(p.sensorWidth, p.sensorHeight * a), angle = (mm: number) => (2 * Math.atan(mm / 2 / p.focalLength) * 180) / Math.PI;
  return { horizontal: angle(width), vertical: angle(width / a) };
}
/** Bytes of an uncompressed RGBA texture with all its smaller copies. */
export const textureBytes = (width: number, height: number): number => {
  let sum = 0;
  for (let w = width, h = height; ; w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) { sum += w * h * 4; if (w === 1 && h === 1) return sum; }
};
const round = (n: number, d = 4) => Number(n.toFixed(d));

export function checkLook(scene: Scene, materials: readonly Material[], input: LookInput = {}): LookResult[] {
  const out: LookResult[] = [], objects = scene.objects.filter((o) => o.visible), limits = input.limits ?? {}, files = input.files ?? {};
  const say = (check: string, state: LookState, ids: readonly string[], detail: string) => { out.push({ check, state, ids: [...ids].sort(), detail }); };
  const none = (check: string, ids: readonly string[], wrong: string, right: string) => say(check, ids.length ? "not-met" : "met", ids, ids.length ? wrong : right);

  // ---- files that are read, and those that are not
  const uses = new Map<string, string[]>();
  for (const o of objects) if (o.asset !== null) uses.set(o.asset, [...(uses.get(o.asset) ?? []), o.id]);
  const has = (f: string): boolean => Object.hasOwn(files, f), read = [...uses].filter(([f]) => has(f)).map(([f, ids]) => ({ ids, facts: files[f]! })), missing = [...uses].filter(([f]) => !has(f)).flatMap(([, ids]) => ids);
  if (missing.length) say("files", "unknown", missing, "the file was not read, so its materials, textures and size are not known");
  const which = (test: (f: LookFacts) => boolean) => read.filter((r) => test(r.facts)).flatMap((r) => r.ids), withFile = [...uses.values()].flat();

  // ---- colour and exposure. A thing with a file is drawn with the materials of the file.
  const lights = objects.filter((o) => o.kind === "fixture"), lit = lights.map((o) => o.id), gain = brightestGain(input.sun === true);
  const past = (by: number) => materials.filter((m) => linearOf(m.color).some((c) => c * (1 - m.metalness) * by > 1)).map((m) => m.id), over = input.sun ? [] : past(upwardGain), may = past(gain);
  if (over.length) say("highlights", "not-met", over, `an upward face is brighter than white and loses detail: the viewport has no tone mapping and gives ${round(upwardGain)} of its colour`);
  else if (may.length) say("highlights", "unknown", may, `a face turned to the light can leave ${round(gain)} of its colour, which is brighter than white${input.sun ? "; it depends on the height of the sun" : ""}`);
  else if (lit.length || withFile.length) say("highlights", "unknown", [...lit, ...withFile], "stage lights add light, and the colours, glow and pictures in files are not judged");
  else say("highlights", "met", [], "no matt face passes white; gloss is not judged");
  const metal = (test: (m: number) => boolean, map: boolean) => which((f) => f.materials.some((m) => !m.unlit && m.metalMap === map && test(m.metalness)));
  const metals = [...materials.filter((m) => m.metalness > 0.5).map((m) => m.id), ...metal((m) => m > 0.5, false)], partly = [...materials.filter((m) => m.metalness > 0).map((m) => m.id), ...metal((m) => m > 0, false), ...metal((m) => m > 0, true), ...missing];
  if (metals.length) say("metals", "not-met", metals, "a metal shows its surroundings, and the viewport has none, so it is drawn too dark");
  else say("metals", partly.length ? "unknown" : "met", partly, partly.length ? "partly metal, metal where a picture says so, or a file that was not read: that share is drawn too dark" : "no metals");

  // ---- light and shadow
  if (lit.length) {
    say("light-levels", "unknown", lit, `every light is drawn at ${VIEWPORT.fixture.candela} cd, and the scene stores no light output`);
    say("light-shadows", "not-met", lit, "stage lights cast no shadow in the viewport, so spill through walls is not real");
    const aim = lights.filter((o) => { const f = (o.params as { focus: { x: number; y: number; z: number } }).focus; return Math.hypot(f.x - o.position.x, f.y - o.position.y, f.z - o.position.z) < 1e-6; });
    none("light-aim", aim.map((o) => o.id), "the light aims at itself, so it has no direction", "every light has a direction");
  }
  const texel = shadowTexelM(scene.bounds);
  if (input.sun) none("sun-shadows", objects.filter((o) => Math.min(o.size.width, o.size.height, o.size.depth) < texel).map((o) => o.id), `thinner than one shadow cell of ${round(texel * 1000, 1)} mm, so the shadow may be broken or absent`, `one shadow cell is ${round(texel * 1000, 1)} mm`);

  // ---- cameras
  for (const o of objects) if (o.kind === "camera") {
    const a = lensAngles(o.params as unknown as CameraParams);
    say("projection", a ? "met" : "unknown", [o.id], a ? `${round(a.horizontal)}° wide, ${round(a.vertical)}° high; the lens is ideal, with no distortion or blur` : "the picture format is not known");
  }
  const { width: w, depth: d, height: h } = scene.bounds, far = Math.hypot(1.5 * w, 1.3 * h, 1.5 * d), step = depthStepM(far);
  say("depth", limits.separationM === undefined ? "unknown" : step <= limits.separationM ? "met" : "not-met", [], `from the opening view, surfaces nearer than ${round(step * 1000, 2)} mm to each other can flicker at the far corner, ${round(far, 1)} m away; ${limits.separationM === undefined ? "no smallest gap was given" : `smallest gap ${limits.separationM} m`}`);

  // ---- what the files say
  if (read.length) {
    none("file-values", which((f) => f.problems.length > 0), [...new Set(read.flatMap((r) => r.facts.problems))].join("; "), "values are in range and every picture exists");
    none("colour-space", which((f) => f.textures.some((t) => t.usedAs.length > 1)), "one picture is used both as colour and as plain numbers; one of the two is wrong", "each picture has one meaning");
    none("texture-coordinates", which((f) => f.materials.some((m) => m.missingUv)), "a textured mesh has no texture coordinates", "every textured mesh has coordinates");
    const profile = which((f) => f.textures.some((t) => t.ownProfile && t.usedAs.includes("srgb"))); if (profile.length) say("colour-profile", "not-met", profile, "a picture carries its own colour profile, which glTF tells a renderer to ignore: colours may shift");
    const blend = which((f) => f.materials.some((m) => m.blend)); if (blend.length) say("transparency", "unknown", blend, "see-through surfaces depend on drawing order; only a picture can settle it");
    const more = which((f) => f.extensions.length > 0 || f.outside.length > 0); if (more.length) say("file-features", "unknown", more, `not judged: ${[...new Set(read.flatMap((r) => [...r.facts.extensions, ...r.facts.outside.map((x) => `picture outside the file: ${x}`)]))].sort().join(", ")}`);
  }
  // ---- how much there is to draw. A file used twice is drawn twice and stored once.
  const complete = !missing.length, sized = read.every((r) => r.facts.textures.every((t) => t.width !== null)), built = objects.filter((o) => o.asset === null && o.kind !== "world").length, sun = input.sun === true;
  const total = (check: string, value: number, limit: number | undefined, known: boolean, unit: string) => say(check, value > (limit ?? Infinity) ? "not-met" : limit === undefined || !known ? "unknown" : "met", [], `${known ? "" : "at least "}${value} ${unit}; ${limit === undefined ? "no limit was given" : `limit ${limit}`}`);
  // What the viewport builds itself is not counted, so it can only make a total larger.
  const own = built ? `, and ${built} things that the viewport builds` : "";
  total("triangles", read.reduce((n, r) => n + (r.facts.triangles + (sun ? r.facts.shadowTriangles : 0)) * r.ids.length, 0), limits.triangles, complete && !built, `triangles in files${own}`);
  total("draw-calls", read.reduce((n, r) => n + (r.facts.drawCalls + (sun ? r.facts.shadowCalls : 0)) * r.ids.length, 0), limits.drawCalls, complete && !built, `draw calls for files, without the viewport's own grid and helpers${own}`);
  total("texture-memory", read.reduce((n, r) => n + r.facts.textures.reduce((m, t) => m + (t.width === null ? 0 : textureBytes(t.width, t.height!)), 0), 0), limits.textureBytes, complete && sized, "bytes, uncompressed");
  const largest = Math.max(0, ...read.flatMap((r) => r.facts.textures.map((t) => Math.max(t.width ?? 0, t.height ?? 0))));
  total("texture-size", largest, limits.maxTextureSize, complete && sized, "pixels on the longest side");
  return out;
}
