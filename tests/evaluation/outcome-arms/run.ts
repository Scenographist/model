// Runs the planner that exists on the nine requests of contracts/evaluation/scene-outcomes, with and without a scene
// context, and has the judge read what came out (#344). scripts/outcome-arms.ts is the command.
// Every answer comes from a new Python process that gets one task and one typed request. It sees no condition and no case.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../../src/core/digest.ts';
import { sceneContext } from '../../../src/scene/context/index.ts';
import type { SceneQuery } from '../../../src/scene/query/index.ts';
import { records } from '../../scene/graph/support.ts';
import { assistant } from '../../scene/query/support.ts';
import { box, sceneOf } from '../../scene/support.ts';

export const root = fileURLToPath(new URL('../../../', import.meta.url));
export const FOLDER = `${root}contracts/evaluation/scene-outcomes`;
/** The same for every arm. A solver that was asked and a context that was built count as one tool each. */
export const BUDGET = { wallMs: 5_000, toolCalls: 4 };
export const ARMS = [
  { name: 'planner, asks when something could not be typed', kind: 'deterministic', policy: 'careful' }, { name: 'planner, plans what could be typed', kind: 'deterministic', policy: 'willing' },
  { name: 'the first with a scene context', kind: 'retrieval', policy: 'careful' }, { name: 'the second with a scene context', kind: 'retrieval', policy: 'willing' },
] as const;
const PROJECT = 'outcomes', EPOCH = 1, NOW = 1_766_750_400_000;

type Triple = [number, number, number];
interface Body { id: string; kind: string; at: Triple; size: Triple; yaw?: number; locked?: boolean; material?: string }
interface Task { id: string; request: string; scene: { id: string; revision: number; bounds: Triple; objects: Body[]; cues: { id: string; start: number; end: number }[]; viewpoints: unknown }; sceneSha256: string }
export interface Typed { id: string; rules: { kind: string; between?: [string, string] }[]; cannotSay: string[]; [k: string]: unknown }
export interface Said { answer: Record<string, unknown>; because: string; wallMs: number; solverCalls: number; peakBytes: { planner: number | null; solver: number | null } }
export interface Row { case: string; answer: unknown; wallMs: number; toolCalls: number; peakBytes: number | null; because: string; runsMs: number[]; contextMs: number; solverPeakBytes: number | null }
export interface Programs { readonly python: string; readonly program: string }
export const read = <T>(name: string): T => JSON.parse(readFileSync(`${FOLDER}/${name}`, 'utf8')) as T;
export const typed = (): Typed[] => read<{ requests: Typed[] }>('typed.v1.json').requests;
/** What an arm may see: the request and the scene, never the conditions. */
export const tasksOf = (): Task[] => read<{ cases: (Task & Record<string, unknown>)[] }>('cases.v1.json').cases.map(({ id, request, scene }) => ({ id, request, scene, sceneSha256: digestJson(scene) }));

/** The context that the scene query gives for this request, with every distance that the typed rules name. */
export async function contextOf(t: Task, q: Typed): Promise<{ text: string; ms: number; answerable: boolean; items: number } | { refused: string; ms: number }> {
  const began = performance.now(), { cues } = t.scene;
  const live = sceneOf(t.scene.objects.map((o) => box(o.id, o.at[0], o.at[2], o.size, { kind: o.kind, position: { x: o.at[0], y: o.at[1], z: o.at[2] }, rotation: { x: 0, y: o.yaw ?? 0, z: 0 }, locked: o.locked ?? false, material: o.material ?? null })),
    // A cue of the product has a start and no end. How long it lasts is when its last change happens.
    { ...(cues.length ? { settings: { 'playback-score': { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: Math.max(...cues.map((c) => c.end)), loop: null, tracks: cues.map((c) => ({ id: `${c.id}-track`, target: { kind: 'media', id: c.id }, param: 'level', base: 0 })), cues: cues.map((c, order) => ({ id: c.id, order, trigger: { type: 'time', at: c.start }, changes: [{ trackId: `${c.id}-track`, curve: 'step', points: [{ at: 0, value: 1 }, { at: c.end - c.start, value: 0 }] }] })) } } } : {}),
      id: t.scene.id, projectId: PROJECT, revision: t.scene.revision, bounds: { width: t.scene.bounds[0], depth: t.scene.bounds[1], height: t.scene.bounds[2] } });
  const queries = q.rules.flatMap((r): SceneQuery[] => (r.between ? [{ kind: 'distance', between: [{ id: r.between[0] }, { id: r.between[1] }], measure: 'clear-gap' }] : []));
  queries.push(...cues.map((c): SceneQuery => ({ kind: 'cue', of: { id: c.id } })));
  const { engine } = await assistant(records({ projectId: PROJECT, sceneId: t.scene.id, live: live as unknown as ReturnType<typeof records>['live'] }));
  const built = await sceneContext({ scene: engine, epoch: () => EPOCH, now: () => NOW }, { principal: 'reader-1', projectId: PROJECT, sceneId: t.scene.id, revision: { of: 'live', number: null }, purpose: 'plan', text: t.request, locale: 'en', queries, about: t.scene.objects.slice(0, 3).map((o) => o.id) });
  const ms = performance.now() - began;
  return built.status === 'ready' ? { text: JSON.stringify(built.context), ms, answerable: built.context.answerable, items: built.context.items.length } : { refused: built.reason, ms };
}

function python(p: Programs, args: string[], input: unknown): unknown {
  const r = spawnSync(p.python, ['-s', '-B', '-m', ...args], { cwd: root, env: { PYTHONPATH: `${root}ml/src` }, input: JSON.stringify(input), encoding: 'utf8', timeout: 60_000, maxBuffer: 2 ** 26 });
  if (r.status !== 0) throw new Error(r.stderr.slice(-2000));
  return JSON.parse(r.stdout) as unknown;
}
export function ask(p: Programs, question: { task: Task; typed: Typed; policy: string; context: string | null }): Said {
  return python(p, ['scenographist_ml.evaluation.outcome_arms', p.program, createHash('sha256').update(readFileSync(p.program)).digest('hex')], { ...question, wallMs: BUDGET.wallMs }) as Said;
}
export interface Result { readonly reports: Record<string, unknown>[]; readonly pairs: Record<string, unknown>[] }
export const judged = (p: Programs, runs: { arm: { name: string; kind: string }; budget: typeof BUDGET; rows: Row[] }[]): Result => python(p, ['scenographist_ml.evaluation.outcome_report', FOLDER], { runs, pairs: [[0, 1], [0, 2], [1, 3]] }) as Result;

export async function runArms(p: Programs, repeats: number, say: (what: string) => void = () => undefined): Promise<{ runs: { arm: { name: string; kind: string }; budget: typeof BUDGET; rows: Row[] }[]; contexts: { case: string; answerable: boolean | null; items: number; refused: string | null; ms: number }[] } & Result> {
  const tasks = tasksOf(), requests = typed(), built: Awaited<ReturnType<typeof contextOf>>[] = [];
  // The first context also loads the product's code. That is no part of a request.
  await contextOf(tasks[0]!, requests[0]!);
  for (const [i, t] of tasks.entries()) built.push(await contextOf(t, requests[i]!));
  const runs = ARMS.map((arm) => {
    say(arm.name);
    return { arm: { name: arm.name, kind: arm.kind }, budget: BUDGET, rows: tasks.map((task, i): Row => {
      const c = arm.kind === 'retrieval' ? built[i]! : null, contextMs = c?.ms ?? 0;
      if (c && 'refused' in c) return { case: task.id, answer: null, wallMs: c.ms, toolCalls: 1, peakBytes: null, because: `context: ${c.refused}`, runsMs: [], contextMs, solverPeakBytes: null };
      const all = Array.from({ length: repeats }, () => ask(p, { task, typed: requests[i]!, policy: arm.policy, context: c?.text ?? null }));
      if (new Set(all.map((a) => digestJson(a.answer))).size !== 1) throw new Error(`${arm.name}: ${task.id} got two different answers`);
      const runsMs = all.map((a) => Math.round(a.wallMs * 10) / 10).sort((a, b) => a - b), most = (of: 'planner' | 'solver'): number | null => Math.max(...all.map((a) => a.peakBytes[of] ?? 0)) || null;
      // The slowest run counts against the limit, and planner and solver hold their memory at the same time.
      const planner = most('planner'), solver = most('solver'), solverCalls = Math.max(...all.map((answer) => answer.solverCalls));
      const peakBytes = planner === null || (solverCalls > 0 && solver === null) ? null : planner + (solver ?? 0);
      return { case: task.id, answer: all[0]!.answer, wallMs: runsMs.at(-1)! + contextMs, toolCalls: solverCalls + (c ? 1 : 0), peakBytes, because: all[0]!.because, runsMs, contextMs, solverPeakBytes: solver };
    }) };
  });
  return { runs, contexts: built.map((c, i) => ({ case: tasks[i]!.id, answerable: 'refused' in c ? null : c.answerable, items: 'refused' in c ? 0 : c.items, refused: 'refused' in c ? c.refused : null, ms: Math.round(c.ms * 10) / 10 })), ...judged(p, runs) };
}
export const missing = (p: Partial<Programs>): string[] => [
  ...(p.python && existsSync(p.python) ? [] : ['SCENO_ML_PYTHON: Python with the packages of ml/uv.lock']), ...(p.program && existsSync(p.program) ? [] : ['native/target/release/sceno-native: cargo build --locked --release in native/']),
];
