// The two mesh questions, with the exact reference as the present path.
import { checkMesh, signedVolumeQ, solidDefect, topology, type Mesh, type Topology } from '../spatial/geometry/mesh.ts';
import { digestJson } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import type { Tensor } from '../native/frame.ts';
import { nativeSpec, sectionsOf, sectionTensor } from '../native/program.ts';
import type { Operation } from '../native/route.ts';
import type { WorkerSpec } from '../native/worker.ts';

const tensors = (m: Mesh): readonly Tensor[] => [
  sectionTensor({ tag: 1, kind: 'f64', data: Float64Array.from(m.vertices.flat()) }),
  sectionTensor({ tag: 2, kind: 'u32', data: Uint32Array.from(m.triangles.flat()) }),
];
const NAMES = ['vertices', 'edges', 'faces', 'components', 'boundaryEdges', 'nonManifoldEdges', 'nonManifoldVertices', 'inconsistentEdges', 'degenerateFaces', 'duplicateFaces', 'unusedVertices', 'coincidentVertices', 'eulerCharacteristic'] as const;
/** The sixteen numbers of section 1, in the order of docs/native/interface.md. */
export function countsOf(found: ReturnType<typeof sectionsOf>): Record<string, unknown> {
  const s = found.get(1);
  if (s?.kind !== 'u64' || s.bytes.length !== 128) throw new Error('sixteen counts have to be there');
  const n = (i: number): number => Number(s.bytes.readBigInt64LE(8 * i)), yes = (i: number): boolean => { if (n(i) !== 0 && n(i) !== 1) throw new Error('neither yes nor no'); return n(i) === 1; };
  return { ...Object.fromEntries(NAMES.map((name, i) => [name, n(i)])), watertight: yes(13), genus: yes(14) ? n(15) : null };
}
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
  read: (r, m) => counted(countsOf(sectionsOf(r.tensors)), m),
  same: (a, b) => digestJson(a) === digestJson(b),
};
/** The present path has no error. The native one says how far it can be off, and the two have to agree within that. */
export interface Solidity { readonly defect: (typeof DEFECTS)[number] | null; readonly volume: { readonly value: number; readonly error: number } | null }
const VOLUME_ERROR = 1e-9;
export const meshSolid: Operation<Mesh, Solidity> = {
  capability: { name: 'mesh.solid', version: 1 }, tensors, check: checkMesh,
  present: (m) => { const defect = solidDefect(m); return { defect, volume: defect ? null : { value: signedVolumeQ(m).toNumber(), error: 0 } }; },
  read: (r) => {
    const found = sectionsOf(r.tensors), volume = found.get(2), defect = (found.get(3)?.bytes.toString('utf8') ?? null) as Solidity['defect'];
    if (defect !== null) { if (volume || !DEFECTS.includes(defect)) throw new Error('an unknown defect, or a volume of what is not solid'); return { defect, volume: null }; }
    if (volume?.kind !== 'f64' || volume.bytes.length !== 16) throw new Error('a solid has a volume and its error');
    const value = volume.bytes.readDoubleLE(0), error = volume.bytes.readDoubleLE(8);
    if (!(value > 0 && value < Infinity && error >= 0 && error <= VOLUME_ERROR * value)) throw new Error('no volume that a solid can have');
    return { defect, volume: { value, error } };
  },
  // `Number(...)` of an exact value rounds too, by half a unit in the last place at most.
  same: (a, b) => a.defect === b.defect && (a.volume === null) === (b.volume === null)
    && (!a.volume || !b.volume || (b.volume.error >= 0 && b.volume.error <= VOLUME_ERROR * Math.abs(a.volume.value) && Math.abs(a.volume.value - b.volume.value) <= b.volume.error + Number.EPSILON * Math.abs(a.volume.value))),
};
/** The Rust process. It gets no arguments, no environment but one setting for its memory and no credentials. */
export const computeSpec = (command: string, cwd: string): WorkerSpec => nativeSpec(command, cwd, ['mesh.solid', 'mesh.topology']);
