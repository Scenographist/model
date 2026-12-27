// Checks an edit before it is signed: it has to be the one that was planned, word for word, and every hard limit is
// decided once more from the geometry. The model may only name the plan. The review reads, and changes nothing.
import { canonicalJson } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { layoutConfirm } from '../native-operations/layout.ts';
import type { NativeRoute } from '../native/route.ts';
import { idOf, tidy } from '../spatial/alternatives/check.ts';
import type { Move, Problem } from '../spatial/alternatives/contract.ts';
import type { ServiceRequest } from './contract.ts';
import type { MoveOp, Planned } from './edit-planner.ts';
import type { Review } from './service.ts';

export interface Frozen {
  /** The limits as the caller froze them. Never text of a model or of the planner. */
  readonly problem: Problem;
  /** Where the movable objects stood in that revision. */
  readonly at: Readonly<Record<string, MoveOp['position']>>;
  readonly planned: Planned;
}
export const editReview = (route: NativeRoute, frozenOf: (request: ServiceRequest) => Frozen | null): Review => async (proposal, request, signal) => {
  const { candidateId, ops } = (proposal ?? {}) as { candidateId?: unknown; ops?: unknown }, frozen = frozenOf(request);
  if (!frozen) return { code: 'EDIT_NOT_ASKED', message: 'nobody asked for an edit' };
  const { problem, at, planned } = frozen;
  if (request.scene?.sceneId !== problem.scene.id || request.scene.baseRevision !== problem.revision) return { code: 'EDIT_STALE', message: 'the plan is about another scene or revision' };
  if (planned.status !== 'proposed' || candidateId !== planned.candidateId) return { code: 'EDIT_NOT_OFFERED', message: 'this edit is not the one that was planned' };
  const wanted = (planned.edit?.body.actions ?? []).map((a) => a.op as MoveOp);
  if (canonicalJson(ops ?? null) !== canonicalJson(wanted)) return { code: 'EDIT_CHANGED', message: 'the operations differ from the plan' };
  const moves: Move[] = [];
  for (const op of wanted) {
    const from = at[op.id];
    // Only a slide over the floor can be checked here. Anything else, and a cue, stays a decision of a person.
    if (op.type !== 'move' || !from || op.position.y !== from.y || planned.cues.length) return { code: 'EDIT_NOT_CHECKABLE', message: 'no check knows this operation' };
    moves.push({ object: op.id, by: [op.position.x - from.x, op.position.z - from.z] });
  }
  const slides = tidy(moves);
  if (!slides.length) return { code: 'EDIT_NOT_CHECKABLE', message: 'nothing moves in it' };
  try {
    const { kept } = await route.ask(layoutConfirm, { problem, chosen: [{ id: idOf(slides), moves: slides }] }, request.caller, signal);
    return kept ? null : { code: 'LIMIT_NOT_KEPT', message: 'the edit breaks a hard limit, or nobody can decide it' };
  } catch (error) {
    if (signal.aborted) throw error;
    return { code: 'EDIT_REFUSED', message: error instanceof Refusal ? error.code : 'the edit cannot be read' };
  }
};
