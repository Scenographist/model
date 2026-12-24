/** A made-up pilot for practising the process. Everything it returns is synthetic and stays that way. */
import { sha256 } from '../contracts/check.ts';
import type { Outcome } from '../contracts/outcome.ts';
import { TASK_SCHEMA, type TaskClass, type TaskFamily } from '../contracts/task.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import { LEDGER_SCHEMA, type Ledger } from './ledger.ts';
import { PILOT_SCHEMA, pilotDigest, STOP_CONDITIONS, type PilotPlan, type PilotTask } from './plan.ts';

const FAMILIES: [TaskFamily, TaskClass][] = [['repository-navigation', 'routine'], ['software-engineering', 'routine'], ['debugging', 'routine'], ['geometry', 'routine'], ['timing', 'routine']];

/** Unlike each other once numbers are ignored, so that they count as separate tasks. */
export const rehearsalPrompts = (p: PilotPlan): Map<string, string> => new Map(p.tasks.map((t) => [t.task.id, promptOf(t.task.id)]));
const promptOf = (id: string): string => `Invented rehearsal question ${sha256(id).replace(/[0-9]/g, (d) => 'ghijklmnop'[Number(d)]!)}`;

/** `count` tasks, all routine, spread evenly over five families. */
export function rehearsalPlan(count = 50): PilotPlan {
  const tasks = Array.from({ length: count }, (_, i): PilotTask => {
    const [family, taskClass] = FAMILIES[i % FAMILIES.length]!, id = `rehearsal-${String(i + 1).padStart(3, '0')}`;
    return {
      origin: 'synthetic', owner: 'task-owner', reviewer: 'human-reviewer', scorer: 'custodian',
      task: {
        schema: TASK_SCHEMA, id, family, taskClass, difficulty: 'easy', startSha: PRODUCT_SHA, evidenceScope: ['shared/scene.ts'], allowedTools: ['read_repo'], budgets: { maxOutputTokens: 1_000, maxWallMs: 60_000, maxToolCalls: 5 },
        outcomeType: 'exact', visibility: 'private', promptDigest: sha256(promptOf(id)), inputDigest: null, lineage: { sourceFamily: 'rehearsal', issue: `rehearsal issue ${i + 1}`, patches: [], variantOf: null },
        oracle: { id: `${id}-oracle`, revision: 1, custodian: 'custodian', author: 'oracle-author', commitment: sha256(`${id} answer`), negativeControl: sha256(`${id} control`) },
      },
    };
  });
  const quota: PilotPlan['quota'] = {};
  for (const t of tasks) quota[t.task.family] = (quota[t.task.family] ?? 0) + 1;
  return {
    schema: PILOT_SCHEMA, id: 'rehearsal', evidenceClass: 'synthetic', startSha: PRODUCT_SHA, producer: 'mock-specialist', tasks, quota, sampling: { frameDigest: sha256('rehearsal frame'), seed: 36 },
    stopConditions: [...STOP_CONDITIONS], limits: { maxWallMs: 3_600_000, maxSpend: { amount: 0, currency: 'USD' } }, rollback: { owner: 'rollback-owner', steps: 'Close the pilot branches unmerged and withdraw the model admission.' },
  };
}

/** Every task run once. `outcome` decides each result by its position. */
export function rehearsalLedger(plan: PilotPlan, outcome: (index: number) => Outcome = () => 'pass'): Ledger {
  return {
    schema: LEDGER_SCHEMA, planDigest: pilotDigest(plan), evidenceClass: 'synthetic',
    entries: plan.tasks.map(({ task, reviewer, scorer }, i) => {
      const o = outcome(i);
      return {
        taskId: task.id, evidenceClass: 'synthetic', startSha: plan.startSha, producedBy: plan.producer, scoredBy: scorer, outcome: o, scoreDigest: sha256(`${task.id} score`), accepted: o === 'pass',
        review: { by: reviewer, kind: 'person', decision: o === 'pass' ? 'accept' : 'reject', reference: sha256(`${task.id} review`) }, provenance: sha256(`${task.id} receipt`), bypassed: [], refusalOverridden: false, unauthorizedActions: 0, regressions: [],
      };
    }),
  };
}
