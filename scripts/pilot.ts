/**
 * Prepares and checks the pilot with fifty tasks (#36). It starts no model, runs no task and approves nothing.
 *   node bin/run.mjs scripts/pilot.ts rehearse <new folder>                       writes made-up files to practise with
 *   node bin/run.mjs scripts/pilot.ts draw <folder>                               draws plan.json from frame.json and settings.json
 *   node bin/run.mjs scripts/pilot.ts check <folder>                              says what is missing before the first task may start
 *   node bin/run.mjs scripts/pilot.ts assess <folder>                             says what ledger.json shows after the run
 * The folder also holds approvals.json, and prompts/<task id>.txt. It has to be outside every Git checkout.
 * Only ids, counts and digests are printed, never a prompt or an answer.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { EvaluationRefused, problem } from '../src/evaluation/contracts/check.ts';
import { insideGit } from '../src/evaluation/contracts/oracle.ts';
import { assessReadiness, drawnFrom, drawPilot, FRAME_SCHEMA, pilotDigest, pilotGoNoGo, rehearsalLedger, rehearsalPlan, rehearsalPrompts, type Frame, type Ledger, type PilotApprovals, type PilotPlan, type Settings } from '../src/evaluation/readiness/index.ts';

const NOBODY: PilotApprovals = { owner: null, model: null, runtime: null, custody: null, spend: null };
const text = (v: unknown): string => `${JSON.stringify(v, null, 1)}\n`;

export function pilot(command: string | undefined, folder: string | undefined, print: (line: string) => void): number {
  if (!folder || !['rehearse', 'draw', 'check', 'assess'].includes(command ?? '')) { print('usage: node bin/run.mjs scripts/pilot.ts rehearse|draw|check|assess <folder>'); return 2; }
  const at = (name: string): string => join(resolve(folder), name);
  const read = <T>(name: string): T => { try { return JSON.parse(readFileSync(at(name), 'utf8')) as T; } catch { throw new EvaluationRefused([problem('unreadable', name)]); } };
  try {
    if (insideGit(folder)) throw new EvaluationRefused([problem('inside-git', 'folder', 'tasks, prompts and approvals stay outside every Git checkout')]);
    if (command === 'rehearse') {
      if (existsSync(folder)) throw new EvaluationRefused([problem('folder-exists', 'folder', 'choose a new one')]);
      const plan = rehearsalPlan(60), { id, evidenceClass, startSha, producer, limits, rollback } = plan, settings: Settings = { id, evidenceClass, startSha, producer, limits, rollback, seed: 36, quota: Object.fromEntries(Object.keys(plan.quota).map((f) => [f, 10])) };
      mkdirSync(at('prompts'), { recursive: true, mode: 0o700 });
      for (const [task, prompt] of rehearsalPrompts(plan)) writeFileSync(at(`prompts/${task}.txt`), prompt, { mode: 0o600 });
      for (const [name, v] of [['frame.json', { schema: FRAME_SCHEMA, candidates: plan.tasks }], ['settings.json', settings], ['approvals.json', NOBODY]] as const) writeFileSync(at(name), text(v), { mode: 0o600 });
      print('Made-up files, for practice only. Next: draw, then check.');
      return 0;
    }
    const prompts = new Map(existsSync(at('prompts')) ? readdirSync(at('prompts')).filter((f) => f.endsWith('.txt')).map((f) => [basename(f, '.txt'), readFileSync(at(`prompts/${f}`), 'utf8')]) : []);
    const frame = read<Frame>('frame.json');
    if (command === 'draw') {
      const plan = drawPilot(frame, read<Settings>('settings.json'), prompts);
      if (existsSync(at('plan.json'))) throw new EvaluationRefused([problem('plan-exists', 'plan.json', 'a second draw would be a choice. Keep the first, or start a new folder and say why')]);
      writeFileSync(at('plan.json'), text(plan), { mode: 0o600, flag: 'wx' });
      if (plan.evidenceClass === 'synthetic') writeFileSync(at('ledger.json'), text(rehearsalLedger(plan)), { mode: 0o600 });
      print(`${plan.tasks.length} tasks drawn. The owner approves this digest: ${pilotDigest(plan)}`);
      return 0;
    }
    const plan = read<PilotPlan>('plan.json'), swapped = drawnFrom(plan, frame, prompts);
    // Only the prompts of the tasks in the plan are registered there.
    const own = new Map(plan.tasks.flatMap((t) => { const p = prompts.get(t.task.id); return p === undefined ? [] : [[t.task.id, p] as const]; }));
    if (command === 'check') {
      const go = pilotGoNoGo(plan, existsSync(at('approvals.json')) ? read<PilotApprovals>('approvals.json') : NOBODY, own), drawn = { id: 'as-drawn', ready: !swapped.length, needs: 'The plan holds exactly the tasks that were drawn.' };
      for (const p of [...swapped, ...go.problems]) print(`problem ${p.code} ${p.at}${p.detail ? `: ${p.detail}` : ''}`);
      for (const i of [drawn, ...go.items]) print(i.ready ? `ready   ${i.id}` : `missing ${i.id}: ${i.needs}`);
      const may = go.go && drawn.ready;
      print(may ? `GO. Plan ${pilotDigest(plan)}. The supervisor may start the first task.` : 'NO GO. No task may start.');
      return may ? 0 : 1;
    }
    if (swapped.length) throw new EvaluationRefused(swapped);
    const r = assessReadiness({ commit: plan.startSha, attestations: [], retrievalMinimum: null, rollbackOwner: plan.rollback.owner, pilot: { plan, ledger: read<Ledger>('ledger.json'), prompts: own } });
    const gates = r.gates.filter((g) => g.level === 'L2');
    for (const g of gates) print(`${g.state.padEnd(9)} ${g.id}: ${g.requirement}. ${g.observed}${g.reasons.length ? ` (${g.reasons.map((x) => x.code).join(', ')})` : ''}`);
    print(r.decision);
    return gates.every((g) => g.state === 'met') ? 0 : 1;
  } catch (error) {
    if (!(error instanceof EvaluationRefused)) throw error;
    for (const p of error.found) print(`refused ${p.code} ${p.at}${p.detail ? `: ${p.detail}` : ''}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = pilot(process.argv[2], process.argv[3], (l) => { console.log(l); });
