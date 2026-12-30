// Whether chosen layouts still keep every hard limit (#230). A model may choose and order; it cannot decide this.
import { sha256 } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';
import { sectionsOf, sectionTensor, text } from '../native/program.ts';
import type { Operation } from '../native/route.ts';
import { check, idOf, tidy } from '../spatial/alternatives/check.ts';
import type { Move, Problem } from '../spatial/alternatives/contract.ts';
import { layoutOrder, layoutQuestion, type NativeConfirmed, type NativeResult } from '../spatial/alternatives/native.ts';

export interface Chosen { readonly id: string; readonly moves: readonly Move[] }
export interface LayoutCheck { readonly problem: Problem; readonly chosen: readonly Chosen[] }
/** Whether every one of them keeps every hard limit. What could not be decided is not kept. */
export interface LayoutVerdict { readonly kept: boolean }

const MOST = 100;
function legal({ problem, chosen }: LayoutCheck): void {
  if (problem.scene.revision !== problem.revision) throw new Refusal('STALE', 'the scene has changed');
  if (problem.scene.units !== 'm' || problem.scene.scaleSource === null) throw new Refusal('CANNOT_MEASURE', 'the scene has no scale in metres');
  if (!chosen.length || chosen.length > MOST || new Set(chosen.map((c) => c.id)).size !== chosen.length) throw new Refusal('MALFORMED_INPUT', 'one to a hundred layouts, each of them once');
  // An id is the digest of its moves, so moves that were changed later have no valid id.
  for (const c of chosen) if (idOf(tidy(c.moves)) !== c.id || !c.moves.length) throw new Refusal('NOT_FOUND', 'the moves are not those of this layout');
}
export const layoutConfirm: Operation<LayoutCheck, LayoutVerdict> = {
  capability: { name: 'layout.confirm', version: 1 },
  check: legal,
  present: (q) => { legal(q); return { kept: q.chosen.every((c) => !check(q.problem, q.problem.scene, c.moves).failures.length) }; },
  tensors: ({ problem, chosen }) => { const asked = layoutQuestion(problem); return [asked, layoutOrder({ problem: sha256(asked) } as NativeResult, chosen)].map((t, i) => sectionTensor(text(i + 1, t))); },
  read: (reply, q) => {
    const answer = JSON.parse(sectionsOf(reply.tensors).get(1)!.bytes.toString('utf8')) as NativeConfirmed;
    if (answer.contract !== 'sceno.native.layouts/v1' || answer.problem !== sha256(layoutQuestion(q.problem)) || answer.order.length !== q.chosen.length || answer.order.some((o, i) => o.id !== q.chosen[i]!.id || o.failures.length)) throw new Error('an answer to another question');
    return { kept: true };
  },
  // The program confirms all of them or refuses. `legal` already knows that every id belongs to its moves.
  refused: (code) => (code === 'NOT_FOUND' ? { kept: false } : null),
  same: (a, b) => a.kept === b.kept,
};
