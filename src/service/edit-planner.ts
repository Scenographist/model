// Asks the planner in Python for one edit of a frozen scene (#246, #248). It lets the solver in Rust find the
// layouts and orders them. The process sees only what is in the question, so everything that can change meanwhile
// is asked here, before and after. What comes back is a proposal and is checked again (`edit-review.ts`).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { digestJson } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';
import { type Capability, parseJson, type Request, type SchemaRef } from '../native/protocol.ts';
import type { NativeWorker, WorkerSpec } from '../native/worker.ts';

export const PLAN_EDIT: Capability = { name: 'scene.layout.propose', version: 1 };
/** What the planner of this machine is: its solver, its scorer and the schemas that it reads and writes. */
export interface Planner { readonly spec: WorkerSpec; readonly profileSha256: string; readonly input: SchemaRef; readonly output: SchemaRef }
/** `interpreter` is an absolute path to Python 3.13, `solver` one to `sceno-native`. */
export function plannerOf(interpreter: string, root: string, solver: string, solverSha256: string): Planner {
  const args = ['-s', '-B', '-m', 'scenographist_ml.cli', 'plan-serve', '--solver', solver, '--solver-sha256', solverSha256], env = { PYTHONPATH: join(root, 'ml/src') };
  const said = spawnSync(interpreter, [...args, '--describe'], { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
  if (said.status !== 0) throw new Refusal('WORKER_NOT_STARTED', 'the planner does not describe itself');
  const { profile, profileSha256 } = JSON.parse(said.stdout) as { profile: { input: SchemaRef; output: SchemaRef; solverSha256: string; weights: null }; profileSha256: string };
  if (digestJson(profile) !== profileSha256 || profile.solverSha256 !== solverSha256 || profile.weights !== null) throw new Refusal('WORKER_NOT_STARTED', 'another solver, or learned weights that nobody admitted');
  return { spec: { command: interpreter, args, cwd: root, env, runtime: { name: 'sceno-ml-planner', version: '0.1.0' }, capabilities: [PLAN_EDIT], evidence: ['computed'] }, profileSha256, input: profile.input, output: profile.output };
}

/** `sceno.model.layout-question/v1`. The planner refuses any other form. */
export interface PlanQuestion {
  readonly schema: 'sceno.model.layout-question/v1'; readonly projectId: string; readonly documentSha256: string; readonly epoch: number; readonly permission: string;
  readonly scene: { readonly id: string; readonly revision: number }; readonly mayChange: Readonly<Record<string, readonly string[]>>; readonly [field: string]: unknown;
}
export interface MoveOp { readonly type: 'move'; readonly id: string; readonly position: { readonly x: number; readonly y: number; readonly z: number } }
export interface Planned {
  readonly status: 'proposed' | 'abstained' | 'refused' | 'cancelled'; readonly reason: string | null; readonly candidateId: string | null;
  /** `scenographist-model.edit-request/v1`, which `openProposer` reads. */
  readonly edit: { readonly body: { readonly actions: readonly { readonly op: { readonly type: string } }[] }; readonly [field: string]: unknown } | null;
  readonly cues: readonly unknown[]; readonly sha256: string;
  /** What a person has to do by hand, because the product can't move a cue (#342). Then `edit` is null: half a plan is not applied. */
  readonly handoff: Handoff | null;
}
export interface Handoff {
  readonly action: 'set-cue-times-by-hand'; readonly because: 'CUE_HAS_NO_OPERATION'; readonly brief: string; readonly candidateId: string | null;
  readonly cues: readonly { readonly cueId: string; readonly fromTick: number; readonly wishedTicks: readonly number[]; readonly plannedTick: number | null; readonly muted: boolean; readonly mayMove: boolean }[];
  /** The move that goes with it. Nothing may apply it alone. */
  readonly heldEdit: Planned['edit'];
}
/**
 * What this file reads of a scene context (`src/scene/context`). It is named here, because the service imports
 * nothing of the scene: it must have no way to write one.
 */
export interface PlanContext {
  readonly scene: { readonly projectId: string; readonly sceneId: string; readonly revision: number; readonly sha256: string };
  readonly purpose: string; readonly epoch: number; readonly expiresAt: number; readonly answerable: boolean;
}
/** How things stand now. */
export interface Now { readonly revision: number; readonly documentSha256: string; readonly epoch: number; readonly permission: string | null; /** Whether every source of the context may still be used. */ readonly cleared: boolean; readonly ms: number }

const no = (code: string, message: string): never => { throw new Refusal(code, message); };
/** Throws a code unless the question, the context and the present state belong together. */
function still(q: PlanQuestion, context: PlanContext, now: Now): void {
  const s = context.scene;
  if (now.revision !== q.scene.revision || now.documentSha256 !== q.documentSha256) no('STALE_REVISION', 'the scene has changed');
  if (now.epoch !== q.epoch) no('PERMISSION_CHANGED', 'a right was taken back');
  if (!now.permission || now.permission !== q.permission) no('NOT_PERMITTED', 'nobody permits proposals for this');
  if (s.projectId !== q.projectId || s.sceneId !== q.scene.id || s.revision !== q.scene.revision || s.sha256 !== q.documentSha256 || context.purpose !== 'plan' || context.epoch !== q.epoch) no('CONTEXT_SCOPE', 'a context of something else');
  if (!now.cleared) no('CONTEXT_WITHDRAWN', 'a source was withdrawn');
  if (now.ms >= context.expiresAt) no('CONTEXT_EXPIRED', 'the context has run out');
  if (!context.answerable) no('CONTEXT_INCOMPLETE', 'the context leaves something open');
}

export async function planEdit(worker: NativeWorker, planner: Planner, q: PlanQuestion, context: PlanContext, o: { readonly accountId: string; readonly now: () => Now; readonly budget: Request['budget']; readonly signal?: AbortSignal }): Promise<Planned> {
  still(q, context, o.now());
  const { response: r } = await worker.ask({
    caller: { accountId: o.accountId, projectId: q.projectId }, scene: { sceneId: q.scene.id, baseRevision: q.scene.revision, snapshotSha256: q.documentSha256 },
    capability: PLAN_EDIT, profile: { id: 'layout-planner', revision: '1', sha256: planner.profileSha256 }, budget: o.budget,
    input: { ...planner.input, text: JSON.stringify(q) }, output: planner.output, ...(o.signal ? { signal: o.signal } : {}),
  });
  if (r.status !== 'completed' || !r.output) return no(r.error?.code ?? 'FAILED', r.error?.message ?? 'the planner gave no answer');
  const { sha256: digest, ...body } = parseJson(r.output.text) as Planned & { proposalOnly: boolean; epoch: number; permission: string | null; scene: Record<string, unknown> };
  // An answer that was made for something else is worth nothing, even when it is a good one.
  if (digest !== digestJson(body) || body.proposalOnly !== true || body.epoch !== q.epoch || body.scene['projectId'] !== q.projectId || body.scene['sceneId'] !== q.scene.id || body.scene['revision'] !== q.scene.revision || body.scene['documentSha256'] !== q.documentSha256 || (body.status === 'proposed') !== (body.candidateId !== null)) no('PLAN_INVALID', 'an answer to another question');
  // An edit that stands beside a cue would be applied without it.
  if (body.handoff === undefined || (body.edit !== null && (body.handoff !== null || body.cues.length > 0))) no('PLAN_INVALID', 'an edit that leaves a cue out');
  still(q, context, o.now());
  return { status: body.status, reason: body.reason, candidateId: body.candidateId, edit: body.edit, cues: body.cues, handoff: body.handoff, sha256: digest };
}
