// Checks each mesh of a proposal before it is signed. A mesh that is not closed
// stops the whole proposal. The review reads, and changes nothing.
import { Refusal } from '../core/refusal.ts';
import { meshSolid, meshTopology } from '../native-operations/mesh.ts';
import type { NativeRoute } from '../native/route.ts';
import type { Mesh } from '../spatial/geometry/mesh.ts';
import type { Review } from './service.ts';

/** Every object with vertices and triangles, wherever it is in the proposal, also inside another mesh. Throws for half a mesh. */
export function meshesIn(value: unknown): Mesh[] {
  if (value === null || typeof value !== 'object') return [];
  const own = value as Partial<Mesh>, some = 'vertices' in value || 'triangles' in value;
  if (some && !(Array.isArray(own.vertices) && Array.isArray(own.triangles) && [...own.vertices, ...own.triangles].every(Array.isArray))) throw new Refusal('MALFORMED_INPUT', 'a mesh has lists of vertices and triangles');
  return [...(some ? [own as Mesh] : []), ...Object.entries(value).filter(([k]) => !some || (k !== 'vertices' && k !== 'triangles')).flatMap(([, v]) => meshesIn(v))];
}
/**
 * `withoutMesh` says what happens to a proposal in which no mesh is recognised. A mesh under other names cannot be
 * found, so the closed schema of the output has to allow only `vertices` and `triangles`.
 */
export const meshReview = (route: NativeRoute, withoutMesh: 'refuse' | 'allow' = 'refuse'): Review => async (proposal, request, signal) => {
  try {
    const meshes = meshesIn(proposal);
    if (!meshes.length && withoutMesh === 'refuse') return { code: 'MESH_NOT_FOUND', message: 'there is no mesh in it that could be checked' };
    for (const mesh of meshes) {
      const t = await route.ask(meshTopology, mesh, request.caller, signal);
      if (!t.watertight) return { code: 'MESH_NOT_CLOSED', message: `${t.boundaryEdges} open and ${t.nonManifoldEdges} shared edges, ${t.inconsistentEdges} turned the wrong way` };
      const { defect } = await route.ask(meshSolid, mesh, request.caller, signal);
      if (defect) return { code: 'MESH_NOT_SOLID', message: defect };
    }
  } catch (error) {
    if (signal.aborted) throw error;
    // The exact check stops at a number of pairs of faces, which some meshes with a few hundred faces reach. Not checked is not signed.
    if (error instanceof Refusal && error.code === 'WORK_BUDGET') return { code: 'MESH_TOO_LARGE', message: 'it has too many faces for the exact check' };
    return { code: 'MESH_REFUSED', message: error instanceof Refusal ? error.code : 'the mesh cannot be read' };
  }
  return null;
};
