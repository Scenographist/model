/**
 * Facts of the native scene (#224) for a context (#242): turned boxes, relative
 * frames and many pairs at once. The program gets the view of one reader, so it
 * never holds a hidden thing. Its answer counts only if it is about the same
 * state of the scene, and only with the witnesses of what was asked.
 */
import { requireThat } from "../../research/ports.ts";
import type { NativeAnswer, NativeFact, SceneAsked, SceneQuestion } from "../query/native.ts";
import { QUESTIONS } from "../query/native.ts";
import type { Fact } from "./index.ts";

export interface NativePort {
  /** SHA-256 of the program that answers. */
  readonly build: string;
  /** Which state of the scene it holds (`askedOf`), and one answer for each question. */
  ask(questions: readonly SceneQuestion[]): Promise<{ readonly held: SceneAsked; readonly answers: readonly NativeAnswer[] }>;
}
export interface NativeFacts { readonly facts: readonly Fact[]; readonly missing: readonly (readonly [code: string, subject: string])[]; readonly stale: boolean }
type Source = { readonly projectId: string; readonly sceneId: string; readonly revision: number; readonly sceneDigest: string };

/** Boxes contain a thing and are not its shape. Whoever reads "2 m apart" has to know that. */
const SAYS: Readonly<Record<SceneQuestion["ask"], string>> = {
  world: "place and turn in the world, metres", local: "place and turn seen from the parent, metres", relative: "place and turn seen from the other object, metres", bounds: "box along the axes of the world that contains it, metres",
  ancestors: "what it belongs to", children: "what belongs to it", "centre-distance": "metres between the middles", "clear-gap": "metres between the boxes around the objects, not between their shapes",
  relation: "how the boxes along the axes stand to each other", "lit-by": "lights whose beam holds its middle; nothing in the way is looked for", cues: "cues that change it, with their tick",
  "in-frame": "how much of the box around it a camera frames; nothing in the way is looked for", "on-line": "boxes that the line between the two middles meets, with the metres to them",
  rule: "a rule that an author wrote down, with what it needs and what is there, metres", rules: "rules that an author wrote down about it, with what each needs and what is there, metres",
};
const PAIRS: ReadonlySet<string> = new Set(["relative", "centre-distance", "clear-gap", "relation", "in-frame", "on-line"]);
const idsOf = (f: NativeFact): readonly string[] => (f.is === "objects" ? f.ids : f.is === "lights" ? f.lights.map((l) => l.id) : f.is === "cues" ? f.cues.map((c) => c.id) : f.is === "line" ? f.boxes.map((b) => b.id) : f.is === "rules" ? f.rules.map((r) => r.id) : []);
const numbers = (v: unknown): boolean => (typeof v === "number" ? Number.isFinite(v) : typeof v !== "object" || v === null || Object.values(v).every(numbers));

export async function aboutNative(port: NativePort | undefined, questions: readonly SceneQuestion[], source: Source): Promise<NativeFacts> {
  if (!port) return { facts: [], missing: [["native-scene-not-connected", "spatial"]], stale: false };
  requireThat(/^[0-9a-f]{64}$/.test(port.build) && questions.every((q) => QUESTIONS.includes(q.ask) && [q.of, q.to ?? "x"].every((t) => t.length > 0 && t.length <= 200) && (q.to !== undefined) === PAIRS.has(q.ask)), "context-request");
  let got;
  try { got = await port.ask(questions); } catch { return { facts: [], missing: [["native-scene-failed", "spatial"]], stale: false }; }
  const { held, answers } = got;
  if (held.projectId !== source.projectId || held.sceneId !== source.sceneId || held.revision !== source.revision || held.sceneDigest !== source.sceneDigest) return { facts: [], missing: [], stale: true };
  requireThat(answers.length === questions.length, "native-answer");
  const facts: Fact[] = [], missing: (readonly [string, string])[] = [];
  answers.forEach(({ fact, witnesses, complete }, i) => {
    const q = questions[i]!, subject = `spatial.${i}:${q.ask}`, about = q.ask === "rule" ? witnesses : [q.of, ...(q.to === undefined ? [] : [q.to])];
    if (fact.is === "refused") return void missing.push([`native-${fact.code.toLowerCase().replace(/[^a-z]+/g, "-")}`, subject]);
    // A number without the records it rests on is no evidence.
    // A rule is no object: it rests on the objects that it names, and the answer has to be about that rule alone.
    const right = q.ask !== "rule" || (fact.is === "rules" && fact.rules.length === 1 && fact.rules[0]!.id === q.of);
    if (!right || !about.length || !about.every((id) => witnesses.includes(id))) return void missing.push(["witness-missing", subject]);
    if (!numbers(fact)) return void missing.push(["native-answer-not-finite", subject]);
    // A list may be short because something was left out for this reader. A distance between two seen things may not.
    if (!complete && ["objects", "lights", "cues", "line", "rules"].includes(fact.is)) missing.push(["partial-view", subject]);
    const { is, ...rest } = fact, value = is === "contact" ? { ...rest, metres: 0 } : rest;
    facts.push({
      query: { kind: q.ask, of: q.of, ...(q.to === undefined ? {} : { to: q.to }) } as Fact["query"], contradictions: [], uncertainty: [],
      claims: [{ statement: SAYS[q.ask], value, unit: is === "metres" || is === "box" || is === "transform" || is === "relation" || is === "contact" || is === "frame" || is === "line" || is === "rules" ? "m" : null, frame: "scene-world", ids: [...new Set([...about, ...idsOf(fact)])], algorithm: `sceno-native:${q.ask} build ${port.build.slice(0, 16)}`,
        evidence: witnesses.map((id) => ({ kind: "record" as const, ref: `object:${id}` })) }],
    });
  });
  return { facts, missing, stale: false };
}

const NEAR = 2e-6;
/** Pairs of the scene query and the native scene that measure the same distance and disagree by more than their rounding. */
export function contradictsNative(typed: readonly Fact[], native: readonly Fact[]): readonly (readonly [Fact, Fact])[] {
  const key = (f: Fact, measure: string) => JSON.stringify([measure, [...f.claims[0]!.ids].sort()]);
  const known = new Map(typed.filter((f) => f.query.kind === "distance" && f.claims.length === 1 && typeof f.claims[0]!.value === "number").map((f) => [key(f, (f.query as unknown as { measure: string }).measure === "centres" ? "centre-distance" : "clear-gap"), f]));
  return native.flatMap((n) => {
    const t = known.get(key(n, n.query.kind)), metres = (n.claims[0]!.value as { metres?: number }).metres;
    return t && metres !== undefined && Math.abs(metres - (t.claims[0]!.value as number)) > NEAR ? [[t, n] as const] : [];
  });
}
