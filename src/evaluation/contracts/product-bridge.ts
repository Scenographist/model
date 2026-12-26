/**
 * Converts a trial into the product's sealed-eval/v1 documents so the
 * product's own scorer can check the text tasks. That contract has no refusal,
 * timeout or numeric outcome, so whatever it cannot express is listed as a
 * loss instead of being silently rewritten. The result is for the custodian:
 * which tasks are carried already depends on the hidden answers.
 */
import { canonical, digest, EvaluationRefused, problem, type Problem } from './check.ts';
import type { Vault } from './oracle.ts';
import type { TaskManifest } from './task.ts';
import type { ArmRun, TrialPlan } from './trial.ts';

export const PRODUCT_SEALED_EVAL_SCHEMA = 'sceno.intelligence.sealed-eval/v1';

export interface ProductDocuments {
  suite: unknown;
  oracle: unknown;
  plan: unknown;
  run: unknown;
  /** Task ids carried across. */
  carried: string[];
  losses: { at: string; reason: string }[];
}

export function toProductDocuments(i: { tasks: readonly TaskManifest[]; prompts: ReadonlyMap<string, string>; vault: Vault; plan: TrialPlan; run: ArmRun; corpusDigest?: string | null }): ProductDocuments {
  const losses: ProductDocuments['losses'] = [], e: Problem[] = [];
  const answer = new Map(i.vault.answers.map((a) => [a.taskId, a.expected]));
  const carried = i.tasks.filter((t) => {
    const x = answer.get(t.id);
    if (x?.kind === 'exact' || x?.kind === 'set') return true;
    losses.push({ at: t.id, reason: `${x?.kind ?? 'missing answer'} has no sealed-eval/v1 form` });
    return false;
  });
  if (!carried.length) e.push(problem('nothing-to-carry', 'tasks'));
  if (new Set(carried.map((t) => canonical(t.budgets))).size > 1) e.push(problem('mixed-budgets', 'tasks', 'the product plan has one budget for every task'));
  if (i.plan.attempts !== 1) e.push(problem('attempts', 'plan.attempts', 'the product run holds one result per task'));
  for (const t of carried) if (!i.prompts.get(t.id)) e.push(problem('missing-prompt', t.id));
  if (e.length) throw new EvaluationRefused(e);

  const schema = PRODUCT_SEALED_EVAL_SCHEMA;
  const suite = { schema, kind: 'suite', id: i.plan.id, startSha: i.plan.startSha, tasks: carried.map((t) => ({ id: t.id, prompt: i.prompts.get(t.id)!, oracle: answer.get(t.id)!.kind })) };
  const oracle = {
    schema, kind: 'oracle', suiteDigest: digest(suite), canary: i.vault.canary,
    answers: Object.fromEntries(carried.map((t) => { const x = answer.get(t.id)!; return [t.id, x.kind === 'exact' ? x.answer : x.kind === 'set' ? x.answers : null]; })),
  };
  const { id, digest: weights, generation } = i.plan.model;
  const pins = { startSha: i.plan.startSha, model: { id, digest: weights, generation }, runtime: { name: i.plan.runtime.name, version: i.plan.runtime.version }, seed: i.plan.seed, budgets: carried[0]!.budgets };
  losses.push({ at: 'plan', reason: 'quantization, processor, prompt profile and task order have no field' });
  const plan = { schema, kind: 'plan', suiteDigest: digest(suite), ...pins, arms: i.plan.arms };
  const results = carried.flatMap((t) => i.run.results.filter((r) => r.taskId === t.id).map((r) => {
    if (r.response.status !== 'completed') losses.push({ at: t.id, reason: `${r.response.status} becomes an empty output` });
    return {
      taskId: t.id, output: r.response.status === 'completed' ? r.response.output : '',
      usage: { outputTokens: r.usage.outputTokens, wallMs: r.usage.wallMs, toolCalls: Object.values(r.usage.toolCalls).reduce((n, x) => n + (x ?? 0), 0) },
    };
  }));
  const run = { schema, kind: 'run', planDigest: digest(plan), arm: i.run.arm, producedBy: i.run.producedBy, ...pins, corpusDigest: i.run.arm === 'retrieval' ? i.corpusDigest ?? i.run.corpusDigest : null, results };
  return { suite, oracle, plan, run, carried: carried.map((t) => t.id), losses };
}
