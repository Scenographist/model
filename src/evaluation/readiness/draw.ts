/**
 * Draws the tasks of a pilot from a closed list, so that nobody picks the easy ones. The same list, quota and seed
 * give the same tasks in the same order, and anybody can draw again and compare.
 */
import { closed, digest, EvaluationRefused, isRecord, isUint, problem, sha256, type Problem } from '../contracts/check.ts';
import { distinctTasks, findDuplicates } from '../contracts/lineage.ts';
import { TASK_FAMILIES, validateTasks, type TaskFamily } from '../contracts/task.ts';
import { PILOT_SCHEMA, STOP_CONDITIONS, type PilotPlan, type PilotTask } from './plan.ts';

export const FRAME_SCHEMA = 'sceno.model.pilot-frame/v1';
/** Every task that could be chosen. It is closed before the seed is known, and its digest goes into the plan. */
export interface Frame { schema: typeof FRAME_SCHEMA; candidates: PilotTask[] }
/** What people decide before the draw. */
export type Settings = Pick<PilotPlan, 'id' | 'evidenceClass' | 'startSha' | 'producer' | 'quota' | 'limits' | 'rollback'> & { seed: number };

export function drawPilot(frame: Frame, s: Settings, prompts: ReadonlyMap<string, string> = new Map()): PilotPlan {
  const e: Problem[] = [...closed(frame, ['schema', 'candidates'], 'frame'), ...closed(s, ['id', 'evidenceClass', 'startSha', 'producer', 'quota', 'limits', 'rollback', 'seed'], 'settings')];
  if (!e.length && (frame.schema !== FRAME_SCHEMA || !Array.isArray(frame.candidates))) e.push(problem('schema', 'frame'));
  if (!e.length && (!isRecord(s.quota) || !isUint(s.seed, 0xffffffff))) e.push(problem('settings', 'settings'));
  if (!e.length) frame.candidates.forEach((c, i) => e.push(...closed(c, ['task', 'origin', 'owner', 'reviewer', 'scorer'], `frame.candidates[${i}]`)));
  if (!e.length) e.push(...validateTasks(frame.candidates.map((c) => c.task)));
  if (e.length) throw new EvaluationRefused(e);
  const checkedPrompts = new Map<string, string>();
  let unchecked = 0;
  for (const { task } of frame.candidates) {
    const prompt = prompts.get(task.id);
    if (prompt !== undefined && sha256(prompt) === task.promptDigest) checkedPrompts.set(task.id, prompt);
    else if (s.evidenceClass === 'measured') unchecked++;
  }
  if (unchecked) throw new EvaluationRefused([problem('frame-prompts-not-checked', 'frame.candidates', `${unchecked} prompts are missing or differ from the frozen frame`)]);
  const order = (id: string): string => sha256(`${s.seed}:${id}`);
  const left = new Map(distinctTasks(frame.candidates.map((c) => c.task), findDuplicates(checkedPrompts)).flatMap((g, i) => g.map((id) => [id, i])));
  const sorted = [...frame.candidates].sort((a, b) => (order(a.task.id) < order(b.task.id) ? -1 : 1)), used = new Set<number>(), tasks: PilotTask[] = [];
  for (const family of TASK_FAMILIES) {
    const want = s.quota[family as TaskFamily] ?? 0;
    let got = 0;
    // Of a task and its variants only the first one in the order can come.
    for (const c of sorted) if (got < want && c.task.family === family && !used.has(left.get(c.task.id)!)) { used.add(left.get(c.task.id)!); tasks.push(c); got++; }
    if (got < want) e.push(problem('too-few-candidates', `quota.${family}`, `${got} distinct of ${want}`));
  }
  if (e.length) throw new EvaluationRefused(e);
  const { seed, ...rest } = s;
  return { schema: PILOT_SCHEMA, ...rest, tasks, sampling: { frameDigest: digest(frame), seed }, stopConditions: [...STOP_CONDITIONS] };
}

/** Whether the plan holds exactly what the draw gives. A task that somebody swapped afterwards shows up here. */
export function drawnFrom(plan: PilotPlan, frame: Frame, prompts?: ReadonlyMap<string, string>): Problem[] {
  if (digest(frame) !== plan.sampling?.frameDigest) return [problem('another-frame', 'pilot.sampling', 'the list changed after the plan')];
  const { id, evidenceClass, startSha, producer, quota, limits, rollback } = plan;
  try {
    const again = drawPilot(frame, { id, evidenceClass, startSha, producer, quota, limits, rollback, seed: plan.sampling.seed }, prompts);
    return digest(again.tasks) === digest(plan.tasks) ? [] : [problem('not-as-drawn', 'pilot.tasks', 'a task was added, left out, changed or moved after the draw')];
  } catch (error) { if (error instanceof EvaluationRefused) return [...error.found]; throw error; }
}
