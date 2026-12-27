// The two mesh questions, with the exact reference as the present path.
import { checkMesh, signedVolumeQ, solidDefect, topology, type Mesh, type Topology } from '../spatial/geometry/mesh.ts';
import { digestJson } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { tensor, type Tensor } from '../native/frame.ts';
import type { Operation } from '../native/route.ts';
import type { WorkerSpec } from '../native/worker.ts';

const tensors = (m: Mesh): readonly Tensor[] => [
  tensor('positions', 'f64', [m.vertices.length, 3], Float64Array.from(m.vertices.flat())),
  tensor('triangles', 'u32', [m.triangles.length, 3], Uint32Array.from(m.triangles.flat())),
];
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, whole = { ...count, minimum: -Number.MAX_SAFE_INTEGER }, closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const TOPOLOGY = {
  vertices: count, edges: count, faces: count, components: count, boundaryEdges: count, nonManifoldEdges: count, nonManifoldVertices: count, inconsistentEdges: count, degenerateFaces: count, duplicateFaces: count,
  unusedVertices: count, coincidentVertices: count, eulerCharacteristic: whole, watertight: { type: 'boolean' }, genus: { oneOf: [{ type: 'null' }, count] },
};
const DEFECTS = ['empty', 'open', 'non-manifold', 'inconsistent-orientation', 'degenerate-face', 'duplicate-face', 'self-intersection', 'inward-orientation', 'nested-shell'] as const;
/** The counts, if they have the right form and fit each other and the mesh. */
function counted(value: unknown, m: Mesh): Topology {
  if (!validate(closed(TOPOLOGY), value).valid) throw new Error('these are not the counts of a mesh');
  const t = value as Topology, closedMesh = t.faces > 0 && !t.boundaryEdges && !t.nonManifoldEdges && !t.nonManifoldVertices && !t.inconsistentEdges && !t.degenerateFaces && !t.duplicateFaces;
  if (t.faces !== m.triangles.length || t.vertices + t.unusedVertices !== m.vertices.length || t.eulerCharacteristic !== t.vertices - t.edges + t.faces || t.watertight !== closedMesh || (t.genus === null) === closedMesh)
    throw new Error('the counts contradict each other or the mesh');
  return t;
}
export const meshTopology: Operation<Mesh, Topology> = {
  capability: { name: 'mesh.topology', version: 1 }, tensors, check: checkMesh, present: topology,
  read: (r, m) => counted(JSON.parse(r.response.output?.text ?? ''), m),
  same: (a, b) => digestJson(a) === digestJson(b),
};
/** The present path has no error. The native one says how far it can be off, and the two have to agree within that. */
export interface Solidity { readonly defect: (typeof DEFECTS)[number] | null; readonly volume: { readonly value: number; readonly error: number } | null }
const VOLUME_ERROR = 1e-9;
export const meshSolid: Operation<Mesh, Solidity> = {
  capability: { name: 'mesh.solid', version: 1 }, tensors, check: checkMesh,
  present: (m) => { const defect = solidDefect(m); return { defect, volume: defect ? null : { value: signedVolumeQ(m).toNumber(), error: 0 } }; },
  read: (r) => {
    const { defect } = JSON.parse(r.response.output?.text ?? '') as { defect: Solidity['defect'] }, t = r.tensors.find((x) => x.name === 'volume');
    if (defect !== null) { if (!DEFECTS.includes(defect)) throw new Error('an unknown defect'); return { defect, volume: null }; }
    if (t?.dtype !== 'f64' || t.data.byteLength !== 16) throw new Error('a solid has a volume and its error');
    const view = new DataView(t.data.buffer, t.data.byteOffset, 16);
    const value = view.getFloat64(0, true), error = view.getFloat64(8, true);
    if (!(value > 0 && value < Infinity && error >= 0 && error <= VOLUME_ERROR * value)) throw new Error('no volume that a solid can have');
    return { defect, volume: { value, error } };
  },
  // `Number(...)` of an exact value rounds too, by half a unit in the last place at most.
  same: (a, b) => a.defect === b.defect && (a.volume === null) === (b.volume === null)
    && (!a.volume || !b.volume || (b.volume.error >= 0 && b.volume.error <= VOLUME_ERROR * Math.abs(a.volume.value) && Math.abs(a.volume.value - b.volume.value) <= b.volume.error + Number.EPSILON * Math.abs(a.volume.value))),
};
/** The Rust process. It gets no arguments, no environment and no credentials. */
export const computeSpec = (command: string, cwd: string): WorkerSpec => ({
  command, args: [], cwd, runtime: { name: 'sceno-compute', version: '0.1.0' }, evidence: ['computed'],
  capabilities: [meshSolid.capability, meshTopology.capability],
});
