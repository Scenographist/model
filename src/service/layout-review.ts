// Checks the layouts that a model chose before the proposal is signed. A model picks from a list; the hard limits
// are decided here once more, from the geometry. The review reads, and changes nothing.
import { Refusal } from '../core/refusal.ts';
import { type Chosen, layoutConfirm } from '../native-operations/layout.ts';
import type { NativeRoute } from '../native/route.ts';
import type { Problem } from '../spatial/alternatives/contract.ts';
import type { ServiceRequest } from './contract.ts';
import type { Review } from './service.ts';

/** `problemOf` is the question that the product froze for this request, or null when there is none. Never text of the model. */
export const layoutReview = (route: NativeRoute, problemOf: (request: ServiceRequest) => Problem | null): Review => async (proposal, request, signal) => {
  const { layouts } = (proposal ?? {}) as { layouts?: readonly Chosen[] }, problem = problemOf(request);
  if (!Array.isArray(layouts) || !layouts.length) return { code: 'LAYOUT_NOT_FOUND', message: 'there is no layout in it that could be checked' };
  if (!problem) return { code: 'LAYOUT_NOT_ASKED', message: 'nobody asked for layouts' };
  if (request.scene?.sceneId !== problem.scene.id || request.scene.baseRevision !== problem.revision) return { code: 'LAYOUT_STALE', message: 'the question is about another scene or revision' };
  try {
    const { kept } = await route.ask(layoutConfirm, { problem, chosen: layouts }, request.caller, signal);
    return kept ? null : { code: 'LIMIT_NOT_KEPT', message: 'a layout breaks a hard limit, or nobody can decide it' };
  } catch (error) {
    if (signal.aborted) throw error;
    return { code: 'LAYOUT_REFUSED', message: error instanceof Refusal ? error.code : 'the layout cannot be read' };
  }
};
/** The first objection counts. */
export const reviews = (...all: readonly Review[]): Review => async (proposal, request, signal) => {
  for (const one of all) { const objection = await one(proposal, request, signal); if (objection) return objection; }
  return null;
};
