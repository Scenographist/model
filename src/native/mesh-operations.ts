// The two mesh questions, with the exact reference as the present path.
import { signedVolumeQ, solidDefect, topology, type Mesh, type Topology } from '../spatial/geometry/mesh.ts';
import { digestJson } from '../core/digest.ts';
import { tensor, type Tensor } from './frame.ts';
import type { Operation } from './route.ts';
import type { WorkerSpec } from './worker.ts';

const tensors = (m: Mesh): readonly Tensor[] => [
  tensor('positions', 'f64', [m.vertices.length, 3], Float64Array.from(m.vertices.flat())),
  tensor('triangles', 'u32', [m.triangles.length, 3], Uint32Array.from(m.triangles.flat())),
];
export const meshTopology: Operation<Mesh, Topology> = {
  capability: { name: 'mesh.topology', version: 1 }, tensors, present: topology,
  read: (r) => JSON.parse(r.response.output?.text ?? '') as Topology,
  same: (a, b) => digestJson(a) === digestJson(b),
};
/** The present path has no error. The native one says how far it can be off, and the two have to agree within that. */
export interface Solidity { readonly defect: string | null; readonly volume: { readonly value: number; readonly error: number } | null }
const VOLUME_ERROR = 1e-9;
export const meshSolid: Operation<Mesh, Solidity> = {
  capability: { name: 'mesh.solid', version: 1 }, tensors,
  present: (m) => { const defect = solidDefect(m); return { defect, volume: defect ? null : { value: signedVolumeQ(m).toNumber(), error: 0 } }; },
  read: (r) => {
    const { defect } = JSON.parse(r.response.output?.text ?? '') as { defect: string | null }, t = r.tensors.find((x) => x.name === 'volume');
    if (defect !== null) return { defect, volume: null };
    if (t?.dtype !== 'f64' || t.data.byteLength !== 16) throw new Error('a solid has a volume and its error');
    const view = new DataView(t.data.buffer, t.data.byteOffset, 16);
    return { defect, volume: { value: view.getFloat64(0, true), error: view.getFloat64(8, true) } };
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
