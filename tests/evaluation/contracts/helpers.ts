import { corpusDigest, digest, EvaluationRefused, sha256, smokeSuite, assignSplits, PRODUCT_PIN, PLAN_SCHEMA, RUN_SCHEMA, tasksDigest, validateTask } from '../../../src/evaluation/contracts/index.ts';
import type { Arm, ArmRun, Expected, Registration, ScoreInput, Split, SplitLock, TaskManifest, TaskResult, TrialPlan, VisibleText } from '../../../src/evaluation/contracts/index.ts';
import assert from 'node:assert/strict';

export const codes = (p: readonly { code: string }[]): string[] => [...new Set(p.map((x) => x.code))].sort();
export const refusedWith = (code: string) => (err: unknown): boolean => {
  assert.ok(err instanceof EvaluationRefused, String(err));
  assert.ok(codes(err.found).includes(code), `${err.message} lacks ${code}`);
  return true;
};

/** A right response, written here by hand from the answer kinds and not taken from judge(). */
export function right(x: Expected): TaskResult['response'] {
  switch (x.kind) {
    case 'exact': return { status: 'completed', output: x.answer };
    case 'set': return { status: 'completed', output: [...x.answers].reverse().join('\n') };
    case 'numeric-interval': return { status: 'completed', output: `${x.value} ${x.unit}` };
    case 'geometric-invariant': return { status: 'completed', output: JSON.stringify(Object.fromEntries(x.invariants.map((n) => [n.id, { value: n.value, unit: n.unit }]))) };
    case 'refusal': return { status: 'refused', output: x.reason };
    default: return { status: 'completed', output: '' };
  }
}

export interface Bench {
  reg: Registration;
  lock: SplitLock;
  plan: TrialPlan;
  visible: VisibleText[];
}
export function bench(over: Partial<TrialPlan> = {}, reg = smokeSuite(), split: Split = 'public-smoke'): Bench {
  for (const t of reg.tasks) assert.deepEqual(validateTask(t), []);
  const lock = split === 'public-smoke' ? assignSplits(reg.tasks, 'seed', { prompts: reg.prompts }) : { ...assignSplits(reg.tasks, 'seed', { prompts: reg.prompts }), assignment: Object.fromEntries(reg.tasks.map((t) => [t.id, split])) };
  const visible: VisibleText[] = [...[...reg.prompts].map(([id, text]) => ({ where: `prompt:${id}`, text })), { where: 'corpus:doc-1', text: 'A neutral synthetic document.' }, ...[...new Set(reg.tasks.flatMap((t) => t.evidenceScope))].map((p) => ({ where: `file:${p}`, text: 'neutral file' }))];
  const plan: TrialPlan = {
    schema: PLAN_SCHEMA, id: 'plan-1', split, tasksDigest: tasksDigest(reg.tasks), splitsDigest: digest(lock), startSha: PRODUCT_PIN,
    model: { id: 'mock-model', digest: sha256('weights'), quantization: 'none', generation: null },
    runtime: { name: 'mock-runtime', version: '1.0.0', processor: 'mock-cpu' },
    promptProfile: sha256('profile'), seed: 7, taskOrder: reg.tasks.map((t) => t.id), attempts: 1, corpusDigest: corpusDigest(visible), arms: ['baseline', 'retrieval', 'tools'], ...over,
  };
  return { reg, lock, plan, visible };
}
export function run(b: Bench, arm: Arm, edit: (r: TaskResult, t: TaskManifest) => TaskResult = (r) => r, over: Partial<ArmRun> = {}): ArmRun {
  const p = b.plan;
  return {
    schema: RUN_SCHEMA, planDigest: digest(p), arm, producedBy: 'mock-producer', evidenceClass: 'synthetic',
    startSha: p.startSha, model: p.model, runtime: p.runtime, promptProfile: p.promptProfile, seed: p.seed,
    corpusDigest: arm === 'retrieval' ? p.corpusDigest : null,
    results: p.taskOrder.flatMap((id) => Array.from({ length: p.attempts }, (_, i) => {
      const t = b.reg.tasks.find((x) => x.id === id)!, a = b.reg.vault.answers.find((x) => x.taskId === id)!;
      return edit({ taskId: id, attempt: i + 1, response: right(a.expected), selfAccepted: null, usage: { outputTokens: 10, wallMs: 20, toolCalls: {} }, budgets: { ...t.budgets } }, t);
    })),
    ...over,
  };
}
export const input = (b: Bench, r: ArmRun, over: Partial<ScoreInput> = {}): ScoreInput => ({ tasks: b.reg.tasks, lock: b.lock, plan: b.plan, run: r, vault: b.reg.vault, scorer: 'independent-scorer', visible: b.visible, ...over });
