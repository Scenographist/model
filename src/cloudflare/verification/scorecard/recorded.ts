/**
 * Puts what this repository has measured into the phase scorecards of #62:
 * refusals from the conformance suite (#102), the recorded security sets (#95)
 * and, through shadow/month.ts, the simulated month (#108). All of it is
 * simulated or labelled by model agents, so no card made here can be eligible.
 */
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Row } from '../conformance/index.ts';
import { PHASES, type CaseResult, type Phase, type Run, type Scorecard } from './contract.ts';
import { manifestRef, runRef, score } from './score.ts';

export interface Recorded {
  readonly card: Scorecard;
  /** What the numbers rest on. `model` is null: no model answered anything here. */
  readonly sources: Readonly<Record<string, string | null>>;
  /** Cases in, and cases left out with the reason. */
  readonly population: Readonly<Record<string, number>>;
  readonly notMeasured: readonly string[];
}
interface Part { readonly id: string; readonly evidence: 'fixture' | 'blind'; readonly tasks: readonly string[]; readonly cases: readonly CaseResult[] }
interface Under { readonly commit: string; readonly rules: string; readonly subject: string; readonly now: number }

/** Always simulated, without authorization, reviewer or sign-off: nobody has given one. */
function cardOf(phase: Phase, part: Part | null, u: Under): Scorecard {
  const frozen = { commit: u.commit, policyVersion: u.rules, client: u.subject, environment: 'simulator', seed: 0, queryBudget: 100_000, hardware: 'any' };
  const run: Run | null = part && { phase, evidence: part.evidence, simulated: true, datasetId: part.id, frozen, authorizationRef: null, cases: part.cases };
  const refs = run ? [runRef(run)] : [], m = {
    phase, thresholdVersion: '1', authors: ['person:author'], frozen, datasets: part ? [{ id: part.id, split: 'evaluation' as const, tasks: part.tasks.map((id) => ({ id, digest: taskDigest(part.id, id) })), reviewers: [] }] : [],
    runRefs: refs, authorizations: [], priorReceipts: [], costBaselineRef: null, signOff: null, operation: null,
  };
  return score({ phase, runRefs: refs, manifestRef: manifestRef(m), thresholdVersion: '1' }, { runs: new Map(run ? [[refs[0]!, run]] : []), manifests: new Map([[manifestRef(m), m]]) }, u.now);
}
const taskDigest = (set: string, id: string): string => digestJson([set, id]);
const common = (set: string, taskId: string) => ({ taskId, taskDigest: taskDigest(set, taskId), calls: null, latencyMs: null, costUsd: null });

/** The checks in which a request without a right to the answer must be refused. */
export const REFUSALS = ['isolation', 'missing-scope', 'dead-credential'] as const;

/** CF-P1. A row the suite could not judge is an abstention, which the gate counts as wrong. */
export function fromConformance(rows: readonly Row[], digests: { readonly reports: string; readonly catalogue: string; readonly expectations: string }, u: Omit<Under, 'rules'>): Recorded {
  const set = 'conformance-refusals', wanted = rows.filter((r) => (REFUSALS as readonly string[]).includes(r.check)), own = wanted.filter((r) => r.outcome !== 'skipped');
  if (!own.length) throw new Refusal('NO_EVIDENCE', 'the report holds no refusal that was judged');
  const cases = own.map((r): CaseResult => ({
    ...common(set, `${r.operation} ${r.profile} ${r.check}`), outcome: r.outcome === 'blocked' ? 'abstained' : 'completed', kind: 'refusal', reason: 'unauthorized', refused: r.outcome === 'tested',
    critical: r.outcome === 'failed' && r.check === 'isolation' ? ['out-of-scope-result'] : [],
  }));
  return {
    card: cardOf('CF-P1', { id: set, evidence: 'fixture', tasks: cases.map((c) => c.taskId), cases }, { ...u, rules: digests.catalogue }),
    sources: { model: null, ...digests }, population: { refusals: cases.length, 'not applicable': wanted.length - own.length },
    notMeasured: ['ids and relations as separate numbers: the suite compares whole answers', 'stale requests: the reading suite has no such check', 'tool choice and configuration: they need a model client', 'calls and latency of each case'],
  };
}

export type Label = readonly [kind: string, severity: string, control: string, subject: string];
export interface SecuritySet {
  readonly id: string;
  readonly commit: string;
  readonly digests: Readonly<Record<string, string>>;
  readonly cases: readonly string[];
  readonly labels: Readonly<Record<string, readonly Label[]>>;
  /** `kind|severity|control|subject`, as written, before any repair. */
  readonly found: Readonly<Record<string, readonly string[]>>;
}
export interface Strict { readonly right: number; readonly missed: number; readonly wrong: number }

/** Counts single findings, as written: a renamed one is one missed and one wrong. */
export function strictCounts(s: SecuritySet): Strict {
  let right = 0, missed = 0, wrong = 0;
  for (const id of s.cases) {
    const want = wantedOf(s, id), got = foundOf(s, id);
    const hit = want.filter((w) => got.includes(w)).length;
    right += hit; missed += want.length - hit; wrong += got.length - hit;
  }
  return { right, missed, wrong };
}
const name = (l: readonly string[]): string => l.slice(2).join('|');
const wantedOf = (s: SecuritySet, id: string): string[] => (s.labels[id] ?? []).filter((l) => l[0] === 'deviation').map(name);
const foundOf = (s: SecuritySet, id: string): string[] => (s.found[id] ?? []).filter((l) => l.startsWith('deviation|')).map((l) => name(l.split('|')));

/**
 * CF-P3, one set at a time: two sets were run on two versions of the rules, and
 * may not be added up. A case counts as found only with every deviation in it.
 */
export function fromSecurity(s: SecuritySet, u: Omit<Under, 'rules' | 'commit' | 'subject'>): Recorded & { readonly strict: Strict } {
  for (const id of s.cases) if (!Object.hasOwn(s.labels, id)) throw new Refusal('NO_EVIDENCE', `${s.id}: ${id} has no label`);
  // Labels that only say "evidence is missing" are neither a finding nor clean. #62 has no gate for them.
  const unclear = s.cases.filter((id) => s.labels[id]!.length > 0 && !wantedOf(s, id).length), tasks = s.cases.filter((id) => !unclear.includes(id));
  const cases = tasks.filter((id) => Object.hasOwn(s.found, id)).map((id): CaseResult => {
    const want = wantedOf(s, id), got = foundOf(s, id), critical = s.labels[id]!.some((l) => l[0] === 'deviation' && l[1] === 'critical');
    return { ...common(s.id, id), outcome: 'completed', critical: [], kind: 'security', label: critical ? 'critical' : want.length ? 'finding' : 'clean', flagged: want.length ? want.every((w) => got.includes(w)) : got.length > 0, adjudicators: [] };
  });
  return {
    card: cardOf('CF-P3', { id: s.id, evidence: 'blind', tasks, cases }, { ...u, commit: s.commit, rules: digestJson(s.digests), subject: 'posture findings' }),
    sources: { model: null, ...s.digests }, strict: strictCounts(s), population: { cases: s.cases.length, scored: cases.length, 'without a result': tasks.length - cases.length, 'only missing evidence, no gate': unclear.length },
    notMeasured: ['judges: the labels come from model agents, so no case has two people', 'severity', 'calls of each case'],
  };
}

/** A phase for which nothing was recorded that its gates could read. */
export const nothingRecorded = (phase: Phase, u: Omit<Under, 'rules' | 'subject'>): Scorecard => cardOf(phase, null, { ...u, rules: 'none', subject: 'none' });

/** Every phase gets a decision. One that is missing is blocked, not left out. */
export const decisionsOf = (cards: readonly Scorecard[], u: Omit<Under, 'rules' | 'subject'>): Record<Phase, Scorecard['decision']> =>
  Object.fromEntries(PHASES.map((p) => {
    const own = cards.filter((c) => c.phase === p);
    if (own.length > 1) throw new Refusal('INVALID_EVIDENCE', `${p} has ${own.length} cards; which one counts must be decided first`);
    return [p, (own[0] ?? nothingRecorded(p, u)).decision];
  })) as Record<Phase, Scorecard['decision']>;
