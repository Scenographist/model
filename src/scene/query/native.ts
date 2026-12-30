/**
 * What one reader may see of one scene, as columns for the native program (#224),
 * and its answers read back. The product's document stays the only scene format:
 * this is written from the graph's view (#20, #25), one way, and never read back in.
 */
import { compare, Refusal } from "../../product/index.ts";
import { digestJson } from "../../core/digest.ts";
import type { Entity } from "../graph/index.ts";
import type { View } from "./view.ts";

type P3 = readonly [number, number, number];
export interface NativeSection { readonly tag: number; readonly kind: "text" | "f64" | "u32" | "u64"; readonly data: ArrayBufferView }
/** Which scene, and as whom. Both sides compare all of it before anything is answered. */
export interface SceneAsked { readonly projectId: string; readonly sceneId: string; readonly revision: number; readonly sceneDigest: string; readonly viewDigest: string }
export const QUESTIONS = ["world", "local", "relative", "bounds", "ancestors", "children", "centre-distance", "clear-gap", "relation", "lit-by", "cues", "in-frame", "on-line", "rule", "rules"] as const;
export interface SceneQuestion { readonly ask: (typeof QUESTIONS)[number]; readonly of: string; readonly to?: string }

const NONE = 0xffffffff, WITHHELD = 0xfffffffe;
interface Vec { readonly x: number; readonly y: number; readonly z: number }
const vec = (v: Vec) => [v.x, v.y, v.z];
/** Digest of everything this reader may see, and whether something was left out. */
export const viewDigest = (view: View): string => digestJson({
  source: [view.graph.projectId, view.graph.sceneId, view.graph.takeId, view.graph.revision, view.graph.sceneDigest], partial: view.partial,
  entities: [...view.entities.values()].map((e) => [e.ref, e.digest]).sort((a, b) => compare(a[0]!, b[0]!)),
  edges: view.edges.map((e) => [e.kind, e.from, e.to].join(" ")).sort(compare),
});
export const askedOf = (view: View): SceneAsked => ({ projectId: view.graph.projectId, sceneId: view.graph.sceneId, revision: view.graph.revision, sceneDigest: view.graph.sceneDigest, viewDigest: viewDigest(view) });

const u32 = (tag: number, xs: readonly number[]): NativeSection => ({ tag, kind: "u32", data: Uint32Array.from(xs) });
const asRows = (questions: readonly SceneQuestion[], text: (s: string) => number): number[] => questions.flatMap((q) => [QUESTIONS.indexOf(q.ask) + 1, text(q.of), q.to === undefined ? NONE : text(q.to)]);
function asText(texts: Iterable<string>): NativeSection[] {
  const encoded = [...texts].map((s) => { if (!s.isWellFormed()) throw new Refusal("invalid-text", "an id is no well-formed text"); return Buffer.from(s, "utf8"); });
  let end = 0;
  return [{ tag: 10, kind: "text", data: Buffer.concat(encoded) }, u32(11, encoded.map((b) => (end += b.length)))];
}
/** Only the questions, for a scene that the process holds already (src/native/buffer-session.ts). They bring the names they use. */
export function sceneQuestions(questions: readonly SceneQuestion[]): NativeSection[] {
  const texts = new Map<string, number>(), rows = asRows(questions, (s) => { let i = texts.get(s); if (i === undefined) texts.set(s, (i = texts.size)); return i; });
  return [...asText(texts.keys()), u32(23, rows)];
}

/** The columns of a view and the questions about it. `asked` is what the reader is looking at; it can be older than the view. */
export function nativeScene(view: View, questions: readonly SceneQuestion[], asked: SceneAsked = askedOf(view)): NativeSection[] {
  const texts = new Map<string, number>(), text = (s: string) => { let i = texts.get(s); if (i === undefined) texts.set(s, (i = texts.size)); return i; };
  const { graph } = view, now = askedOf(view), all = [...view.entities.values()], of = (kind: string) => all.filter((e) => e.kind === kind);
  // Edges by where they start, once for what may be seen and once for what is there.
  const group = (edges: View["edges"]) => { const m = new Map<string, View["edges"][number][]>(); for (const e of edges) { const k = `${e.kind} ${e.from}`, l = m.get(k); if (l) l.push(e); else m.set(k, [e]); } return m; };
  const seen = group(view.edges), stored = group(graph.edges);
  const link = (from: string, kind: string): number => {
    const to = seen.get(`${kind} ${from}`)?.[0]?.to;
    return to !== undefined ? text(view.entities.get(to)!.nativeKey) : stored.has(`${kind} ${from}`) ? WITHHELD : NONE;
  };
  const names = [now.projectId, now.sceneId, now.sceneDigest, now.viewDigest, asked.projectId, asked.sceneId, asked.sceneDigest, asked.viewDigest].map(text);

  const objects: number[] = [], places: number[] = [];
  for (const o of of("object")) {
    const p = o.properties as { kind: string; visible: boolean; locked: boolean; provenance: string }, shape = view.one("geometry", o.nativeKey)?.properties as { position: Vec; size: { width: number; height: number; depth: number }; rotation: Vec } | undefined;
    objects.push(text(o.nativeKey), text(p.kind), link(o.ref, "child-of"), link(o.ref, "assigned"), (p.visible ? 1 : 0) | (p.locked ? 2 : 0) | (p.provenance === "exact" ? 4 : 0) | (shape ? 24 : 0));
    places.push(...(shape ? [...vec(shape.position), ...vec(shape.rotation), 1, 1, 1, shape.size.width, shape.size.height, shape.size.depth] : new Array<number>(12).fill(0)));
  }
  const lights: number[] = [], beams: number[] = [], cameras: number[] = [], optics: number[] = [];
  const objectRef = (e: Entity) => seen.get(`is ${e.ref}`)![0]!.to;
  for (const l of of("light")) { const p = l.properties as { beamAngle: number; focus: Vec }; lights.push(text(l.nativeKey), link(objectRef(l), "mounted-on")); beams.push(p.beamAngle, ...vec(p.focus)); }
  for (const c of of("camera")) {
    const p = c.properties as { sensorWidth: number; sensorHeight: number; focalLength: number; aspect: string }, [w, h] = p.aspect.split(":").map(Number) as [number, number], ratio = w / h;
    // Without a shape that can be read it has no frame, and the native side says so.
    if (!(ratio > 0 && ratio < Infinity)) continue;
    cameras.push(text(c.nativeKey));
    // The largest part of the sensor with the chosen shape, as in facts.ts.
    if (p.sensorWidth / p.sensorHeight > ratio) optics.push(p.sensorHeight * ratio, p.sensorHeight, p.focalLength); else optics.push(p.sensorWidth, p.sensorWidth / ratio, p.focalLength);
  }
  const cues: number[] = [], ticks: bigint[] = [], targets: number[] = [];
  for (const c of of("cue")) {
    const p = c.properties as { order: number; trigger: { type: string; at?: number } };
    for (const { to: track } of stored.get(`changes ${c.ref}`) ?? []) {
      const record = view.entities.get(track)?.properties.target as { kind: string; id: string } | undefined;
      // A target that the graph reports as missing is still a name in the score, if this reader may know it.
      if (!record || !seen.has(`changes ${c.ref}`)) targets.push(WITHHELD);
      else if (["object", "light", "camera"].includes(record.kind)) targets.push(view.mayName("object", record.id) ? text(record.id) : WITHHELD);
    }
    cues.push(text(c.nativeKey), p.order, p.trigger.type === "time" ? 0 : 1, targets.length);
    ticks.push(BigInt(p.trigger.type === "time" ? p.trigger.at ?? 0 : 0));
  }
  const rules: number[] = [], needed: number[] = [];
  for (const r of of("requirement")) {
    // The objects of a rule in the order in which it names them. One that was removed since is still a name in the rule.
    const all = (stored.get(`constrains ${r.ref}`) ?? []).toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((e) => {
      const key = view.entities.get(e.to)?.nativeKey ?? decodeURIComponent(e.to.slice(e.to.indexOf("#object:") + 8));
      return view.mayName("object", key) ? text(key) : WITHHELD;
    });
    const p = r.properties as { rule: string; required: number }, kind = ["minimum-centre-distance", "minimum-width"].indexOf(p.rule);
    if (kind < 0 || all.length !== 2 - kind) throw new Refusal("unsupported-rule", `${p.rule} is no rule that the native scene knows`);
    rules.push(text(r.nativeKey), kind, all[0]!, all[1] ?? NONE); needed.push(p.required);
  }
  const rows = asRows(questions, text);

  const f64 = (tag: number, xs: readonly number[]): NativeSection => ({ tag, kind: "f64", data: Float64Array.from(xs) });
  return [
    ...asText(texts.keys()), u32(12, names),
    { tag: 13, kind: "u64", data: BigUint64Array.from([now.revision, asked.revision, view.partial ? 1 : 0, 0].map(BigInt)) },
    u32(14, objects), f64(15, places), u32(16, lights), f64(17, beams), u32(18, cameras), f64(19, optics), u32(20, cues), { tag: 21, kind: "u64", data: BigUint64Array.from(ticks) }, u32(22, targets), u32(23, rows), u32(24, rules), f64(25, needed),
  ];
}

export type NativeFact =
  | { readonly is: "refused"; readonly code: string; readonly detail: string }
  | { readonly is: "transform"; readonly linear: readonly [P3, P3, P3]; readonly origin: P3 }
  | { readonly is: "box"; readonly min: P3; readonly max: P3 }
  | { readonly is: "objects"; readonly ids: readonly string[] }
  | { readonly is: "metres"; readonly metres: number }
  | { readonly is: "contact"; readonly overlapping: boolean }
  | { readonly is: "relation"; readonly boxes: "disjoint" | "touching" | "overlapping"; readonly offset: P3 }
  | { readonly is: "lights"; readonly lights: readonly { readonly id: string; readonly inside: boolean | "undecided"; readonly degrees: number | null }[] }
  | { readonly is: "cues"; readonly cues: readonly { readonly id: string; readonly tick: number | null }[] }
  | { readonly is: "frame"; readonly box: "outside" | "partly" | "whole" | "undecided"; /** Of its middle in front of the lens. */ readonly depth: number }
  /** What the authors of the scene wrote down, as it stands. `unknown`: an object is not there, has no size or may not be seen. */
  | { readonly is: "rules"; readonly rules: readonly { readonly id: string; readonly kept: boolean | "unknown"; readonly needed: number; readonly actual: number | null }[] }
  /** Boxes on the straight line, nearest first. What is not here is not on it; what is here can still be free, because a box is larger than the thing in it. */
  | { readonly is: "line"; readonly boxes: readonly { readonly id: string; readonly crosses: true | "undecided"; readonly metres: number }[] };
/** `complete` is false when something was left out for this reader. */
export interface NativeAnswer { readonly fact: NativeFact; readonly witnesses: readonly string[]; readonly complete: boolean }

export function readAnswers(sections: ReadonlyMap<number, { readonly bytes: Buffer }>): NativeAnswer[] {
  const bytes = (tag: number) => { const s = sections.get(tag); if (!s) throw new Refusal("native-answer", `section ${tag} is missing`); return s.bytes; };
  const text = bytes(1), ends = bytes(2), numbers = bytes(3), rows = bytes(4);
  const name = (i: number) => text.toString("utf8", i ? ends.readUInt32LE(4 * (i - 1)) : 0, ends.readUInt32LE(4 * i)), row = (i: number, k: number) => rows.readUInt32LE(20 * i + 4 * k);
  const span = <T>(from: number, to: number, read: (i: number) => T) => Array.from({ length: to - from }, (_, i) => read(from + i));
  return Array.from({ length: rows.length / 20 }, (_, i) => {
    const before = (k: number) => (i ? row(i - 1, k) : 0), n = span(before(2), row(i, 2), (j) => numbers.readDoubleLE(8 * j)), ids = span(before(4), row(i, 3), name), three = (k: number) => [n[k]!, n[k + 1]!, n[k + 2]!] as const;
    const facts: readonly (() => NativeFact)[] = [
      () => ({ is: "refused", code: ids[0]!, detail: ids[1]! }),
      () => ({ is: "transform", linear: [three(0), three(3), three(6)], origin: three(9) }),
      () => ({ is: "box", min: three(0), max: three(3) }),
      () => ({ is: "objects", ids }),
      () => ({ is: "metres", metres: n[0]! }),
      () => ({ is: "contact", overlapping: n[0] === 1 }),
      () => ({ is: "relation", boxes: (["disjoint", "touching", "overlapping"] as const)[n[0]!]!, offset: three(1) }),
      () => ({ is: "lights", lights: ids.map((id, j) => ({ id, inside: n[2 * j] === 1 || "undecided", degrees: n[2 * j + 1]! < 0 ? null : n[2 * j + 1]! })) }),
      () => ({ is: "cues", cues: ids.map((id, j) => ({ id, tick: n[j]! < 0 ? null : n[j]! })) }),
      () => ({ is: "frame", box: (["outside", "partly", "whole", "undecided"] as const)[n[0]!]!, depth: n[1]! }),
      () => ({ is: "line", boxes: ids.map((id, j) => ({ id, crosses: n[2 * j] === 1 || "undecided", metres: n[2 * j + 1]! })) }),
      () => ({ is: "rules", rules: ids.map((id, j) => ({ id, kept: ([false, true, "unknown"] as const)[n[3 * j]!]!, needed: n[3 * j + 1]!, actual: n[3 * j + 2]! < 0 ? null : n[3 * j + 2]! })) }),
    ];
    const fact = facts[row(i, 0)];
    if (!fact) throw new Refusal("native-answer", `there is no fact ${row(i, 0)}`);
    return { fact: fact(), witnesses: span(row(i, 3), row(i, 4), name), complete: row(i, 1) === 1 };
  });
}
