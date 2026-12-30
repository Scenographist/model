/**
 * What is different between two revisions of one scene, asked of the native program (#224). Both are what one reader
 * may see, filtered here before anything is written. The answer is read-only: it is no batch of the product, and it
 * cannot turn one revision into the other. `src/scene/graph/history.ts` answers the same for whole graphs.
 */
import { Refusal } from "../../product/index.ts";
import { askedOf, nativeScene, type NativeSection, type SceneAsked } from "./native.ts";
import type { View } from "./view.ts";

/** The sections of the later revision have the numbers of the earlier one and this. */
const LATER = 100, SCHEMA = "sceno.model.scene-changes/v1";
type P3 = readonly [number, number, number];
export interface NativeBox { readonly min: P3; readonly max: P3 }
export interface NativeChange {
  readonly what: "object" | "light" | "camera" | "cue" | "rule";
  readonly id: string;
  /**
   * `unseen`: it is in one of the two only, and something was left out of the other for this reader. Whether it was
   * added, removed or only hidden is not said. `unknown`: nothing that may be seen changed, and a part may not be compared.
   */
  readonly how: "added" | "removed" | "unseen" | "changed" | "unknown";
  readonly fields: readonly string[];
  readonly unknown: readonly string[];
  /** Metres between its two places in the world. For a light: between the two points it aims at. */
  readonly movedM: number | null;
  readonly turnedDeg: number | null;
  readonly before: NativeBox | null;
  readonly after: NativeBox | null;
  readonly ticks: number | null;
  /** What refers to this object in the later revision. If the object is gone, these point at nothing. */
  readonly children: readonly string[];
  readonly cues: readonly string[];
  readonly rules: readonly string[];
}
export interface RevisionName { readonly revision: number; readonly sceneDigest: string; readonly viewDigest: string }
export interface NativeChanges { readonly schema: typeof SCHEMA; readonly projectId: string; readonly sceneId: string; readonly from: RevisionName; readonly to: RevisionName; readonly complete: boolean; readonly changes: readonly NativeChange[] }

/** The request for `scene.changes`. `asked` is what the reader is looking at; both can be older than the views. */
export function sceneChanges(before: View, after: View, asked: readonly [SceneAsked, SceneAsked] = [askedOf(before), askedOf(after)]): NativeSection[] {
  const part = (view: View, by: number, a: SceneAsked) => nativeScene(view, [], a).filter((s) => s.tag !== 23).map((s) => ({ ...s, tag: s.tag + by }));
  return [...part(before, 0, asked[0]), ...part(after, LATER, asked[1])];
}
/** Reads the answer, and refuses one about other revisions than those that were asked about. */
export function readChanges(sections: ReadonlyMap<number, { readonly bytes: Buffer }>, asked: readonly [SceneAsked, SceneAsked]): NativeChanges {
  let said: NativeChanges | null;
  try { said = JSON.parse(sections.get(1)?.bytes.toString("utf8") ?? "null") as NativeChanges | null; }
  catch { throw new Refusal("native-answer", "this is no list of changes"); }
  if (said?.schema !== SCHEMA || !said.from || !said.to || typeof said.complete !== "boolean" || !Array.isArray(said.changes)) throw new Refusal("native-answer", "this is no list of changes");
  const same = (r: RevisionName, a: SceneAsked) => r.revision === a.revision && r.sceneDigest === a.sceneDigest && r.viewDigest === a.viewDigest && said.projectId === a.projectId && said.sceneId === a.sceneId;
  if (!same(said.from, asked[0]) || !same(said.to, asked[1])) throw new Refusal("native-answer", "the answer is about other revisions");
  return said;
}
