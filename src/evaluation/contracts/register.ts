/** Registers tasks: turns drafts held by a custodian into public manifests plus a private vault. */
import { EvaluationRefused, problem, sha256 } from './check.ts';
import { commitAnswer, commitControl, validateVault, VAULT_SCHEMA, type HiddenAnswer, type Vault } from './oracle.ts';
import { TASK_SCHEMA, validateTasks, type TaskManifest } from './task.ts';

export interface TaskDraft extends Omit<TaskManifest, 'schema' | 'promptDigest' | 'oracle'> {
  prompt: string;
  oracle: { id: string; author: string };
  answer: Omit<HiddenAnswer, 'taskId' | 'inputDigest'>;
}
export interface Registration {
  /** Safe to publish. */
  tasks: TaskManifest[];
  /** Given to the runner, never committed for private tasks. */
  prompts: Map<string, string>;
  /** Stays with the custodian. */
  vault: Vault;
}

export function register(drafts: readonly TaskDraft[], custodian: string, canary: string): Registration {
  const answers: HiddenAnswer[] = [], prompts = new Map<string, string>();
  const tasks = drafts.map(({ prompt, oracle, answer, ...rest }): TaskManifest => {
    const a: HiddenAnswer = { taskId: rest.id, inputDigest: rest.inputDigest, ...answer };
    answers.push(a);
    prompts.set(rest.id, prompt);
    return { schema: TASK_SCHEMA, ...rest, promptDigest: sha256(prompt), oracle: { ...oracle, revision: a.revision, custodian, commitment: commitAnswer(a), negativeControl: commitControl(a) } };
  });
  const vault: Vault = { schema: VAULT_SCHEMA, custodian, canary, answers };
  const e = [...validateTasks(tasks), ...validateVault(vault, tasks)];
  if (prompts.size !== drafts.length) e.push(problem('duplicate-id', 'drafts'));
  if (e.length) throw new EvaluationRefused(e);
  return { tasks, prompts, vault };
}
