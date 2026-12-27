// Checks each mesh of a proposal before it is signed. A mesh that is not closed
// stops the whole proposal. The review reads, and changes nothing.
import { Refusal } from '../core/refusal.ts';
import { meshSolid, meshTopology } from '../native/mesh-operations.ts';
import type { NativeRoute } from '../native/route.ts';
import type { Mesh } from '../spatial/geometry/mesh.ts';
import type { Review } from './service.ts';

/** Every object with vertices and triangles, wherever it is in the proposal. */
export function meshesIn(value: unknown): Mesh[] {
  if (value === null || typeof value !== 'object') return [];
  const own = value as Partial<Mesh>, here = Array.isArray(own.vertices) && Array.isArray(own.triangles);
  return here ? [own as Mesh] : Object.values(value).flatMap(meshesIn);
}
export const meshReview = (route: NativeRoute): Review => async (proposal, request, signal) => {
  for (const mesh of meshesIn(proposal)) {
    try {
      const t = await route.ask(meshTopology, mesh, request.caller, signal);
      if (!t.watertight) return { code: 'MESH_NOT_CLOSED', message: `${t.boundaryEdges} open and ${t.nonManifoldEdges} shared edges, ${t.inconsistentEdges} turned the wrong way` };
      const { defect } = await route.ask(meshSolid, mesh, request.caller, signal);
      if (defect) return { code: 'MESH_NOT_SOLID', message: defect };
    } catch (error) {
      if (signal.aborted) throw error;
      return { code: 'MESH_REFUSED', message: error instanceof Refusal ? error.code : 'the mesh cannot be read' };
    }
  }
  return null;
};
