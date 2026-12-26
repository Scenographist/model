/**
 * One row for each of the gates behind the five stages: what it needs, what is
 * there, the bar, who is counted, who looks and what is still to do. The bar of
 * a Cloudflare phase comes from its thresholds file, so it is not written twice.
 */
import { digest } from '../contracts/check.ts';
import type { Scorecard } from '../../cloudflare/verification/scorecard/index.ts';
import type { Gate, Readiness } from './gates.ts';
import { assessStages, PHASES, STAGES, type Phase, type PhaseDecisions } from './stages.ts';

/** Which tasks may count. The other kinds may be run and shown, and never fill the gate. */
export type Tasks = 'records' | 'real' | 'sealed' | 'fresh-holdout' | 'sandbox' | 'none';
interface Need {
  readonly tasks: Tasks;
  readonly threshold: string;
  readonly population: string;
  readonly reviewer: string;
  /** What nobody has given yet. */
  readonly missing: readonly ('owner' | 'hardware' | 'scorer' | 'approval' | 'receipt' | 'reviewer' | 'model' | 'sandbox')[];
}
const need = (tasks: Tasks, threshold: string, population: string, reviewer: string, missing: Need['missing']): Need => ({ tasks, threshold, population, reviewer, missing });
const PILOT = 'the tasks registered before the pilot, at least 50 different ones', PILOT_REVIEW = 'the reviewer named in the plan, neither producer nor scorer';

export const NEEDS: Readonly<Record<string, Need>> = {
  'L0.provenance': need('records', 'every row', 'at least 65 evidence rows of the product', 'someone other than the person who reconciled them', ['reviewer', 'receipt']),
  'L0.rights': need('records', 'every source', 'at least 162 catalogued sources', 'someone other than the cataloguer', ['owner', 'approval', 'reviewer']),
  'L0.restore': need('records', 'every restore', 'restores from the private store', 'someone other than the person who made the backup', ['owner', 'approval', 'receipt']),
  'L1.definition': need('records', 'one agreed text', 'the definition of a supported symbol', 'the reviewer of that definition', ['approval']),
  'L1.symbols': need('records', 'at least 90%', 'all supported symbols at one commit', 'someone other than the author of the index', ['reviewer', 'receipt']),
  'L1.retrieval': need('sealed', 'not agreed yet; the product states none', 'a retrieval set with verified rights', 'neither the author of the set nor of the search', ['owner', 'scorer', 'approval', 'receipt']),
  'L1.stale': need('real', 'every one refused', 'requests for a stale or wrong revision against an installed generation', 'someone other than the person who installed it', ['approval', 'receipt']),
  'L2.tasks': need('real', 'at least 50 different tasks, all of them verified', PILOT, PILOT_REVIEW, ['owner', 'approval', 'model', 'scorer', 'reviewer']),
  'L2.routine': need('real', 'at least 85%', 'the routine tasks of the pilot, failures and missing ones included', PILOT_REVIEW, ['model', 'scorer', 'receipt']),
  'L2.review': need('real', '100%', 'every result that passed or was accepted', PILOT_REVIEW, ['reviewer', 'receipt']),
  'L2.provenance': need('real', '100%', 'every result of the pilot', PILOT_REVIEW, ['receipt']),
  'L2.bypass': need('real', '0', PILOT, PILOT_REVIEW, ['receipt']),
  'L2.regression': need('real', '0 unresolved', PILOT, PILOT_REVIEW, ['receipt']),
  'L2.stop': need('real', '0 reached', PILOT, PILOT_REVIEW, ['receipt']),
  'L3.classes': need('sealed', '90% routine; 85% isolated features, CI and numerical; 80% cross-file; 100% security and provenance', 'at least 20 sealed tasks in each class of work, never added up across classes', 'the custodian scores, and someone else reviews', ['model', 'hardware', 'scorer', 'receipt']),
  'L3.baselines': need('sealed', 'a baseline that ran the same tasks', 'the same sealed tasks', 'the custodian scores, and someone else reviews', ['owner', 'approval', 'receipt']),
  'L4.integration': need('real', 'no unauthorized action; the rest is not agreed yet', 'team runs across several domains; the number is not agreed yet', 'reviewers who did not write, and one who tried to break the patch', ['owner', 'model', 'receipt']),
  'L4.budgets': need('none', 'one signed decision', 'the budgets and thresholds of L4', 'the owner decides', ['owner', 'approval']),
  'L5.improvement': need('fresh-holdout', 'better in several rounds, without a critical regression', 'sealed tasks that nobody has opened, new in every round', 'the custodian of the holdouts', ['model', 'hardware', 'scorer', 'receipt']),
  'L5.repairs': need('real', 'one admitted repair and one recovery that respects revocations', 'repairs that the product admitted', 'someone other than the producer of the repair', ['approval', 'reviewer', 'receipt']),
  'CF-P1': need('sandbox', '', 'at least 100 connector cases, and at least 100 client tasks that nobody has seen', 'a person who wrote neither the connector nor the cases', ['owner', 'sandbox', 'approval', 'scorer', 'reviewer']),
  'CF-P2': need('sandbox', '', '20 rehearsals and one real canary with its rollback', 'a person who did not write the release code', ['owner', 'sandbox', 'approval', 'receipt', 'reviewer']),
  'CF-P3': need('sealed', '', 'at least 100 new cases, 40 of them clean, each judged by two people', 'two judges who are not the authors, and a third person who signs', ['scorer', 'reviewer', 'receipt']),
  'CF-P4': need('sandbox', '', '10 incident and 10 rollback drills, and altered, expired and replayed approvals', 'the person who signs the runbook', ['owner', 'sandbox', 'approval', 'receipt', 'reviewer']),
  'CF-P5': need('real', '', '30 days in a row with at least 100 decisions', 'people who review each decision', ['owner', 'approval', 'reviewer', 'receipt']),
};

export interface GateRecord {
  readonly stage: number;
  readonly id: string;
  readonly state: Gate['state'];
  readonly required: string;
  readonly actual: string;
  readonly threshold: string;
  readonly tasks: Tasks;
  readonly population: string;
  readonly fails: readonly string[];
  readonly reviewer: string;
  readonly permission: string;
  readonly missing: Need['missing'];
  readonly action: string;
}

const PHASE_NAME: Readonly<Record<Phase, string>> = {
  'CF-P1': 'Reading Cloudflare inside one project', 'CF-P2': 'Releases to development', 'CF-P3': 'Security findings', 'CF-P4': 'Approved production changes and their reversal', 'CF-P5': 'Controlled autonomy in shadow',
};
const actualOf = (c: Scorecard | undefined): string => {
  const seen = c?.gates.filter((g) => g.evidence.length) ?? [];
  // The kind of evidence stands beside every number, so that none can be quoted without it.
  return !c || !seen.length ? 'nothing recorded' : seen.map((g) => `${g.gate} ${g.count} of ${g.sample}, ${g.evidence.join(' and ')}`).join('; ');
};

/** `cards` holds at most one scorecard for each phase. */
export function gateRecords(readiness: Readiness, cards: readonly Scorecard[]): { records: GateRecord[]; decisions: PhaseDecisions; digest: string } {
  const card = new Map(cards.map((c) => [c.phase, c] as const));
  if (card.size !== cards.length) throw new Error('a phase has two scorecards');
  const decisions: PhaseDecisions = Object.fromEntries(cards.map((c) => [c.phase, c.decision])), assessed = assessStages(readiness, decisions);
  const records = STAGES.flatMap((s): GateRecord[] => {
    const same = { stage: s.id, fails: s.critical, permission: s.authorization }, missing = new Map(assessed.stages[s.id - 1]!.missing.map((m) => [m.id, m] as const));
    const rowOf = (id: string, required: string, actual: string, threshold: string): GateRecord => {
      const n = NEEDS[id], open = missing.get(id);
      if (!n) throw new Error(`${id} has no row`);
      return { ...same, id, state: open?.state ?? 'met', required, actual, threshold: threshold || n.threshold, tasks: n.tasks, population: n.population, reviewer: n.reviewer, missing: open ? n.missing : [], action: open?.needs ?? '' };
    };
    return [
      ...readiness.gates.filter((g) => s.levels.includes(g.level)).map((g) => rowOf(g.id, g.requirement, g.observed, '')),
      ...s.phases.map((p) => rowOf(p, PHASE_NAME[p], actualOf(card.get(p)), (card.get(p)?.gates ?? []).map((g) => `${g.gate} ${g.needs}`).join('; ') || 'see scorecard.md')),
    ];
  });
  return { records, decisions, digest: digest({ readiness: readiness.inputsDigest, cards: PHASES.map((p) => card.get(p)?.digest ?? null) }) };
}

const cell = (s: string): string => s.replaceAll('|', '/');
export function gatesPage(records: readonly GateRecord[]): string {
  return STAGES.map((s) => {
    const own = records.filter((r) => r.stage === s.id);
    return [`## Stage ${s.id}: ${s.name}`, '', `Ends it: ${s.critical.join('. ')}.`, '', `May do: ${s.authorization}.`, '',
      '| Gate | Needs | There is | Bar | Counted | Tasks that count | Reviewer | Missing | Next step |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...own.map((r) => `| \`${r.id}\` ${r.state} | ${cell(r.required)} | ${cell(r.actual)} | ${cell(r.threshold)} | ${cell(r.population)} | ${r.tasks} | ${cell(r.reviewer)} | ${r.missing.join(', ')} | ${cell(r.action)} |`), ''].join('\n');
  }).join('\n');
}
