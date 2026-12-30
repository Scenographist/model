/**
 * Is a line through a scene free to see along (#388)? Asked of the native program, for one revision as one reader may
 * see it. The product records no property that says whether a material is clear, so a statement comes with the question
 * and names its source. Without one that counts the answer is unknown. docs/native/material-visibility.md
 */
import { sha256 } from "../../core/digest.ts";
import { Refusal } from "../../product/index.ts";
import { askedOf, nativeScene, type NativeSection, type SceneAsked } from "./native.ts";
import type { View } from "./view.ts";

const SECTION = 26, SCHEMA = "sceno.model.scene-sight/v1";
type P3 = readonly [number, number, number];
export type Optics = "clear" | "opaque" | "frosted" | "reflective" | "unknown";
export interface SightStatement {
  /** A material: every object that has it in this revision. */
  readonly about: "object" | "material";
  readonly id: string;
  readonly optics: Optics;
  /** Only the first two count. A name, a reference picture and the opacity in the drawing prove nothing. */
  readonly basis: "authored" | "measured" | "name" | "picture" | "drawn";
  /** The record that says so. */
  readonly record: string;
}
/** `ends`: who looks and what is looked at. Their own boxes hide nothing. */
export interface SightLine { readonly from: P3; readonly to: P3; readonly ends: readonly string[] }
export interface SightQuestion { readonly statements: readonly SightStatement[]; readonly lines: readonly SightLine[] }
export interface SightMet {
  readonly id: string;
  /** Metres from the start of the line. */
  readonly enterM: number;
  readonly leaveM: number;
  /** What the statements that count say, if they agree. */
  readonly optics: Optics | null;
  /** `solid`: it stops a body, whatever light does. */
  readonly occupies: "solid" | "unknown";
  /** Why it leaves the answer open. */
  readonly why: "withheld" | "shape-not-known" | "grazes" | "no-statement" | "weak-statements" | "contradicted" | "not-clear" | "flat-angle" | "layered" | "end-inside" | null;
  /** Places in the list of statements. */
  readonly statements: readonly number[];
}
/** `visible`: this one line is free. It says nothing about the rest of an object. `met` ends at the first thing that surely hides what is behind it. */
export interface Sight { readonly verdict: "visible" | "occluded" | "unknown"; readonly complete: boolean; readonly met: readonly SightMet[] }
export interface NativeSight { readonly schema: typeof SCHEMA; readonly projectId: string; readonly sceneId: string; readonly of: { readonly revision: number; readonly sceneDigest: string; readonly viewDigest: string }; readonly question: string; readonly lines: readonly Sight[] }

const bytesOf = (q: SightQuestion) => Buffer.from(JSON.stringify({ statements: q.statements, lines: q.lines }), "utf8");
/** The request for `scene.sight`. `asked` is what the reader is looking at; it can be older than the view. */
export const sceneSight = (view: View, question: SightQuestion, asked: SceneAsked = askedOf(view)): NativeSection[] =>
  [...nativeScene(view, [], asked).filter((s) => s.tag !== 23), { tag: SECTION, kind: "text", data: bytesOf(question) }];
/** Reads the answer, and refuses one to another question or about another revision. */
export function readSight(sections: ReadonlyMap<number, { readonly bytes: Buffer }>, question: SightQuestion, asked: SceneAsked): NativeSight {
  const said = JSON.parse(sections.get(1)?.bytes.toString("utf8") ?? "null") as NativeSight | null;
  if (said?.schema !== SCHEMA || !Array.isArray(said.lines)) throw new Refusal("native-answer", "this says nothing about lines");
  const { of } = said, same = said.projectId === asked.projectId && said.sceneId === asked.sceneId && of.revision === asked.revision && of.sceneDigest === asked.sceneDigest && of.viewDigest === asked.viewDigest;
  if (!same || said.question !== sha256(bytesOf(question)) || said.lines.length !== question.lines.length) throw new Refusal("native-answer", "the answer is about another revision or question");
  return said;
}
