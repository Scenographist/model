import { loadSceneContract, type BatchEnvelope, type Outcome, type SceneContract, type SceneOp } from "../../src/scene/contract/index.ts";
import { product } from "../product/support.ts";
export { needsProduct } from "../product/support.ts";

let loaded: Promise<SceneContract> | undefined;
export const contract = (): Promise<SceneContract> => (loaded ??= loadSceneContract(product()));

type Mutable = Record<string, unknown> & { id: string };
/** Synthetic objects only. Centre (x, z) on the floor unless y is given. */
export const box = (id: string, x: number, z: number, size: [number, number, number] = [1, 1, 1], more: Record<string, unknown> = {}): Mutable => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x, y: size[2] / 2, z }, size: { width: size[0], depth: size[1], height: size[2] }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...more,
});
export const sceneOf = (objects: Mutable[], more: Record<string, unknown> = {}) => ({
  id: "scene-1", projectId: "project-1", title: "Synthetic", discipline: "stage",
  bounds: { width: 20, depth: 20, height: 6 }, revision: 3, settings: {} as Record<string, unknown>, objects, ...more,
});
export const input = ({ provenance: _p, ...object }: Mutable) => object;
export const accepted = <T>(outcome: Outcome<T>): T => {
  if (!outcome.ok) throw new Error(`refused: ${outcome.refusal.code}: ${outcome.refusal.message}`);
  return outcome.value;
};
const digest = "a".repeat(64);
/** An authored CAD object with placeholder digests. */
export const cad = box("cad", 5, 5, [1, 1, 1], {
  kind: "native-cad",
  params: { contract: "scenographist.saved-cad/v1", recipe: {
    version: 1, units: "m", name: "Block", source: { kind: "explicit-dimensions", phrase: "", assumed: false },
    components: [{ id: "c", name: "Body", position: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 1, height: 1 }, material: null, subtract: [] }],
    maximumSize: { width: 1, depth: 1, height: 1 }, minimumFeature: 0.001,
  }, recipeSha256: digest, meshSha256: digest, featureIds: ["f"], evaluator: "e", operationId: "op", volumeM3: 1, displayCenterM: [0, 0, 0], units: "m", fidelity: "unreviewed", provenance: "authored" },
});
/** Runs one batch against a scene and returns "ok" or the refusal code. */
export async function attempt(raw: unknown, ops: unknown[], envelope: Partial<BatchEnvelope> | null = {}, base?: number) {
  const c = await contract();
  const scene = accepted(c.readScene(raw));
  return c.dryRun(scene, envelope === null ? null : { ...c.bind(scene), ...envelope }, { baseRevision: base ?? scene.revision, ops });
}
export type { SceneOp };
