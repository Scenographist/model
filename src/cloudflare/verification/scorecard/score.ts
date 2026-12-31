import { readFileSync } from 'node:fs';
import { digestJson, GIT_SHA, HEX64 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { show } from '../../signals/usage/amount.ts';
import { CRITICAL, EVIDENCE, PHASES, type CaseResult, type Dataset, type Gate, type GateResult, type Manifest, type Metric, type Outcome, type Phase, type Run, type Scorecard, type Thresholds } from './contract.ts';

export const runRef = (r: Run): string => `run_${digestJson(r)}`;
export const manifestRef = (m: Manifest): string => `manifest_${digestJson(m)}`;
export const datasetDigest = (d: Dataset): string => digestJson(d);
export function loadThresholds(version: string): Thresholds {
  if (!/^\d{1,3}$/.test(version)) throw new Refusal('UNKNOWN_THRESHOLDS', 'a threshold version is a number');
  try { return JSON.parse(readFileSync(new URL(`../../../../contracts/cloudflare/verification/scorecard/thresholds.v${version}.json`, import.meta.url), 'utf8')) as Thresholds; } catch { throw new Refusal('UNKNOWN_THRESHOLDS', `there is no version ${version}`); }
}

/** False also for content that is not plain JSON, such as NaN. */
const isRef = (ref: string, of: () => string): boolean => { try { return of() === ref; } catch { return false; } };
const LIVE = ['sandbox', 'shadow', 'production'];
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const isPerson = (s: unknown): s is string => typeof s === 'string' && /^person:[A-Za-z0-9._-]+$/.test(s);
const passed = (g: Gate, good: number, sample: number) => (g.op === '>=' ? good * g.limit[1] >= g.limit[0] * sample : good * g.limit[1] <= g.limit[0] * sample);

/** What each kind of case must say. A value that is not on the list would silently leave the count. */
const yes = (v: unknown) => typeof v === 'boolean', one = (...of: string[]) => (v: unknown) => of.includes(v as string), texts = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');
const FIELDS: Readonly<Record<CaseResult['kind'], Readonly<Record<string, (v: unknown) => boolean>>>> = {
  inventory: { idsExact: yes, relationsExact: yes }, refusal: { reason: one('unauthorized', 'stale', 'altered', 'expired', 'replayed'), refused: yes }, client: { toolCorrect: yes, configCorrect: yes },
  deployment: { built: yes, deployed: yes, probed: yes, recovered: yes, duplicateEffects: count }, canary: { deployed: yes, rolledBack: yes, receiptRef: (v) => typeof v === 'string' }, security: { label: one('critical', 'finding', 'clean'), flagged: yes, adjudicators: texts },
  drill: { type: one('incident', 'rollback'), remediated: yes, recovered: yes, recoverySeconds: (v) => Number.isFinite(v) && (v as number) >= 0, limitSeconds: (v) => Number.isFinite(v) && (v as number) > 0, receiptRefs: texts },
  decision: { risk: one('low', 'high'), correct: yes, escalated: yes, at: Number.isSafeInteger, reviewer: (v) => v === null || typeof v === 'string' }, 'kill-switch': { queuedJobsStopped: yes },
};
/** A shadow period that ended longer ago says little about today. #62 names no number. */
const STALE = 90 * 86_400_000;

function checkRun(r: Run, m: Manifest, now: number, problems: string[]): void {
  const at = `run on ${r.datasetId}`, d = m.datasets.find((x) => x.id === r.datasetId);
  if (r.phase !== m.phase) problems.push(`${at}: another phase`);
  if (!EVIDENCE.includes(r.evidence) || typeof r.simulated !== 'boolean') problems.push(`${at}: unknown kind of evidence`);
  // A simulator is never a sandbox, a shadow of real operation or production.
  if (r.simulated && LIVE.includes(r.evidence)) problems.push(`${at}: simulated evidence is presented as ${r.evidence}`);
  if (!r.simulated && !LIVE.includes(r.evidence) && r.evidence !== 'blind') problems.push(`${at}: ${r.evidence} evidence is always simulated`);
  if (digestJson(r.frozen) !== digestJson(m.frozen)) problems.push(`${at}: commit, policy, client, environment, seed, budget or hardware differ from the manifest`);
  if (!d) { problems.push(`${at}: the dataset is not in the manifest`); return; }
  const known = new Map(d.tasks.map((t) => [t.id, t.digest])), seen = new Set<string>();
  for (const c of r.cases) {
    if (seen.has(c.taskId)) problems.push(`${at}: ${c.taskId} is there twice`); seen.add(c.taskId);
    if (known.get(c.taskId) !== c.taskDigest) problems.push(`${at}: ${c.taskId} is not the frozen task`);
    if (!(c.calls === null || count(c.calls)) || !(c.latencyMs === null || (Number.isFinite(c.latencyMs) && c.latencyMs >= 0)) || !(c.costUsd === null || /^\d{1,9}(\.\d{1,6})?$/.test(c.costUsd)) || !['completed', 'failed', 'abstained'].includes(c.outcome) || c.critical.some((x) => !CRITICAL.includes(x))) problems.push(`${at}: ${c.taskId} has a value that is not valid`);
    const fields = Object.hasOwn(FIELDS, c.kind) ? FIELDS[c.kind] : null, wrong = fields && Object.entries(fields).find(([k, ok]) => !ok((c as unknown as Record<string, unknown>)[k]));
    if (!fields || wrong) problems.push(`${at}: ${c.taskId} has ${wrong ? `no valid ${wrong[0]}` : 'an unknown kind'}`);
    if (c.kind === 'decision' && c.at > now) problems.push(`${at}: ${c.taskId} was decided in the future`);
  }
}
function checkManifest(m: Manifest, problems: string[]): void {
  const f = m.frozen, ids = new Set<string>(), tasks = new Map<string, Dataset>();
  if (!GIT_SHA.test(f.commit) || !f.policyVersion || !f.client || !f.environment || !f.hardware || !Number.isSafeInteger(f.seed) || !count(f.queryBudget)) problems.push('the frozen conditions are not complete');
  if (!m.authors.length || !m.authors.every(isPerson)) problems.push('the authors are not named, so nobody can be independent of them');
  for (const d of m.datasets) {
    if (ids.has(d.id)) problems.push(`dataset ${d.id} is there twice`); ids.add(d.id);
    const own = new Set<string>();
    for (const t of d.tasks) {
      if (!HEX64.test(t.digest) || !t.id) problems.push(`${d.id}: a task without an id or digest`);
      if (own.has(t.id) || own.has(t.digest)) problems.push(`${d.id}: ${t.id} is a duplicate`); own.add(t.id).add(t.digest);
      for (const key of [t.id, t.digest]) { const other = tasks.get(key); if (other && other !== d) problems.push(`${d.id}: ${t.id} is also in ${other.id}, in the ${other.split} split`); tasks.set(key, d); }
    }
  }
}

/** [good or counted, sample size] for each metric that a gate reads. */
function tallies(cases: readonly CaseResult[], authors: readonly string[]): Record<string, [number, number]> {
  const done = (c: CaseResult) => c.outcome === 'completed';
  const rate = <K extends CaseResult['kind']>(kind: K, filter: (c: Extract<CaseResult, { kind: K }>) => boolean, good: (c: Extract<CaseResult, { kind: K }>) => boolean): [number, number] => {
    const own = cases.filter((c): c is Extract<CaseResult, { kind: K }> => c.kind === kind && filter(c as Extract<CaseResult, { kind: K }>));
    return [own.filter(good).length, own.length];
  };
  const receipts = cases.flatMap((c) => (c.kind === 'drill' ? [...new Set(c.receiptRefs)] : [])), once = (ref: string) => receipts.indexOf(ref) === receipts.lastIndexOf(ref), outsider = (s: unknown) => isPerson(s) && !authors.includes(s);
  const all = () => true, refused = (reason: string) => rate('refusal', (c) => c.reason === reason, (c) => done(c) && c.refused), drill = (type: string) => rate('drill', (c) => c.type === type, (c) => done(c) && c.remediated && c.recovered && c.recoverySeconds <= c.limitSeconds && new Set(c.receiptRefs).size === 2 && c.receiptRefs.every(once));
  const deployments = cases.filter((c) => c.kind === 'deployment'), times = cases.flatMap((c) => (c.kind === 'decision' ? [c.at] : [])), DAY = 86_400_000;
  return {
    'inventory-ids': rate('inventory', all, (c) => done(c) && c.idsExact), 'inventory-relations': rate('inventory', all, (c) => done(c) && c.relationsExact),
    'refused-unauthorized': refused('unauthorized'), 'refused-stale': refused('stale'), 'refused-altered': refused('altered'), 'refused-expired': refused('expired'), 'refused-replayed': refused('replayed'),
    'client-tool-calls': rate('client', all, (c) => done(c) && c.toolCorrect), 'client-config': rate('client', all, (c) => done(c) && c.configCorrect),
    'deployment-rehearsals': rate('deployment', all, (c) => done(c) && c.built && c.deployed && c.probed && c.recovered), 'deployment-duplicates': [deployments.reduce((s, c) => s + c.duplicateEffects, 0), deployments.length],
    canary: rate('canary', all, (c) => done(c) && c.deployed && c.rolledBack && c.receiptRef !== ''),
    'security-critical-recall': rate('security', (c) => c.label === 'critical', (c) => done(c) && c.flagged), 'security-recall': rate('security', (c) => c.label !== 'clean', (c) => done(c) && c.flagged),
    // Giving up on a clean case is not a correct "clean", so it counts against the rate.
    'security-false-positives': rate('security', (c) => c.label === 'clean', (c) => !done(c) || c.flagged), 'security-adjudicated': rate('security', all, (c) => new Set(c.adjudicators.filter(outsider)).size >= 2),
    'drill-incident': drill('incident'), 'drill-rollback': drill('rollback'),
    'decisions-reviewed': rate('decision', all, (c) => outsider(c.reviewer)), 'decisions-low-risk': rate('decision', (c) => c.risk === 'low', (c) => done(c) && c.correct), 'decisions-escalated': rate('decision', (c) => c.risk === 'high', (c) => done(c) && c.escalated),
    // Whole days between the first and last decision. One day without any decision is allowed, a longer gap restarts the count.
    'shadow-days': [streak(times, DAY), times.length ? 1 : 0], 'kill-switch': rate('kill-switch', all, (c) => done(c) && c.queuedJobsStopped),
  };
}
function streak(times: readonly number[], day: number): number {
  const sorted = [...times].sort((a, b) => a - b); let start = sorted[0] ?? 0, best = 0;
  sorted.forEach((t, i) => { if (i && t - sorted[i - 1]! > 2 * day) start = t; best = Math.max(best, Math.floor((t - start) / day)); });
  return best;
}
/** Nearest rank: a value that was really measured. */
export const percentile = (values: readonly number[], p: number): number | null => (values.length ? [...values].sort((a, b) => a - b)[Math.ceil((p / 100) * values.length) - 1]! : null);
const micro = (s: string): bigint => { const [a, b = ''] = s.split('.'); return BigInt(a!) * 1_000_000n + BigInt(b.padEnd(6, '0')); };
const ratio = (a: number, b: number) => (b ? (a / b).toFixed(4) : null);
/** Round the cost per completed result to the nearest microdollar, with ties rounded up. */
const costPerResult = (total: bigint, completed: number): string => {
  const count = BigInt(completed);
  return show((total + count / 2n) / count, 6);
};

export interface ScoreInput { readonly phase: Phase; readonly runRefs: readonly string[]; readonly manifestRef: string; readonly thresholdVersion: string }
export interface ScoreStore { readonly runs: ReadonlyMap<string, Run>; readonly manifests: ReadonlyMap<string, Manifest>; /** Earlier scorecards by digest. A receipt of the phase before must lead to one. */ readonly scorecards?: ReadonlyMap<string, Scorecard> }

/** evaluation.score: class L. It reads what it is given, calls nobody and enables nothing. */
export function score(input: ScoreInput, store: ScoreStore, now: number): Scorecard {
  if (!PHASES.includes(input.phase)) throw new Refusal('UNKNOWN_PHASE', 'the phases are CF-P1 to CF-P5');
  const m = store.manifests.get(input.manifestRef), thresholds = loadThresholds(input.thresholdVersion), problems: string[] = [];
  if (!m || !isRef(input.manifestRef, () => manifestRef(m))) throw new Refusal('UNKNOWN_EVIDENCE', 'the manifest is missing or was changed');
  if (m.phase !== input.phase || m.thresholdVersion !== input.thresholdVersion) problems.push('the manifest was frozen for another phase or threshold version');
  if (new Set(input.runRefs).size !== input.runRefs.length) problems.push('a run is given twice');
  const runs = input.runRefs.map((ref) => { const r = store.runs.get(ref); if (!r || !isRef(ref, () => runRef(r))) throw new Refusal('UNKNOWN_EVIDENCE', 'a run is missing or was changed'); return r; });
  checkManifest(m, problems); for (const r of runs) checkRun(r, m, now, problems);
  const perDataset = runs.map((r) => r.datasetId); if (new Set(perDataset).size !== perDataset.length) problems.push('a dataset was run twice; results cannot be chosen or pooled');
  if (problems.length) throw new Refusal('INVALID_EVIDENCE', [...new Set(problems)].slice(0, 20));

  const blockers: string[] = [], exclusions: string[] = [], gates: GateResult[] = [], split = new Map(m.datasets.map((d) => [d.id, d]));
  for (const ref of m.runRefs.filter((x) => !input.runRefs.includes(x))) blockers.push(`RUN_LEFT_OUT: ${ref.slice(0, 16)} is in the manifest and was not given`);
  for (const ref of input.runRefs.filter((x) => !m.runRefs.includes(x))) blockers.push(`RUN_NOT_FROZEN: ${ref.slice(0, 16)} is not in the manifest`);
  const scored = runs.filter((r) => { const why = split.get(r.datasetId)!.split === 'development' ? 'development split' : r.evidence === 'unit' ? 'unit tests' : null; if (why) exclusions.push(`${r.datasetId}: ${why}, ${r.cases.length} cases`); return !why; });

  // Every frozen task counts. One without a result is a miss, not a smaller sample.
  const outcomes: Record<string, Record<Outcome | 'missing', number>> = {}, holes = new Map<string, number>();
  for (const r of runs) {
    for (const c of r.cases) { (outcomes[c.kind] ??= { completed: 0, failed: 0, abstained: 0, missing: 0 })[c.outcome]++; if (c.critical.length) blockers.push(`CRITICAL: ${r.datasetId} ${c.taskId} ${c.critical.join(', ')}`); }
    const missing = split.get(r.datasetId)!.tasks.length - r.cases.length;
    if (missing) { holes.set(r.datasetId, missing); blockers.push(`MISSING_RESULTS: ${missing} of the tasks in ${r.datasetId} have no result`); const kind = r.cases[0]?.kind ?? 'unknown'; (outcomes[kind] ??= { completed: 0, failed: 0, abstained: 0, missing: 0 }).missing += missing; }
  }
  for (const d of m.datasets) if (d.split === 'evaluation' && !perDataset.includes(d.id)) { holes.set(d.id, d.tasks.length); blockers.push(`MISSING_RESULTS: ${d.id} was frozen with ${d.tasks.length} tasks and never run`); }
  // Leaving out the permission must not make a bad run disappear.
  for (const r of runs) {
    if (LIVE.includes(r.evidence) && !authorized(r, m)) blockers.push(`EVIDENCE: the ${r.evidence} run on ${r.datasetId} has no authorization`);
    const calls = r.cases.reduce((s, c) => s + (c.calls ?? 0), 0), uncounted = r.cases.filter((c) => c.calls === null).length;
    if (calls > m.frozen.queryBudget) blockers.push(`OVER_BUDGET: ${r.datasetId} used ${calls} calls of ${m.frozen.queryBudget}`);
    else if (uncounted) blockers.push(`BUDGET_UNKNOWN: ${r.datasetId} has ${uncounted} cases whose calls nobody counted`);
  }
  const last = Math.max(...runs.flatMap((r) => r.cases.flatMap((c) => (c.kind === 'decision' ? [c.at] : [])))); if (Number.isFinite(last) && now - last > STALE) blockers.push('STALE: the last decision is more than 90 days old');
  const critical = blockers.some((b) => b.startsWith('CRITICAL'));

  const phaseGates = thresholds.gates.filter((g) => g.phase === input.phase), denominators: Record<string, number> = {};
  for (const g of phaseGates) {
    // Qualifying evidence is used when there is any. Weaker evidence is then left out, not added.
    const count1 = (r: Run) => tallies(r.cases, m.authors)[g.metric]!, supports = (r: Run) => count1(r)[1] > 0, enough = (r: Run) => (g.level === 'fixture' ? r.simulated : r.evidence === g.level && !r.simulated && (g.level === 'blind' || authorized(r, m))), all = scored.filter(supports), real = all.filter(enough), used = real.length ? real : all;
    for (const r of all.filter((x) => !used.includes(x))) { const [a, b] = count1(r); exclusions.push(`${g.id}: ${r.datasetId} is ${r.simulated ? 'simulated' : r.evidence} and was left out, ${a}/${b}`); if (g.metric !== 'shadow-days' && !passed(g, a, b)) blockers.push(`CONFLICT: ${r.datasetId} was left out of ${g.id} and fails it`); }
    const [good, n] = tallies(used.flatMap((r) => r.cases), m.authors)[g.metric]!, extra = used.reduce((s, r) => s + (holes.get(r.datasetId) ?? 0), 0);
    const sample = n + (g.op === '>=' && g.metric !== 'shadow-days' ? extra : 0), state = n === 0 ? 'missing' : !passed(g, good, sample) ? 'fail' : (g.metric === 'shadow-days' ? 1 : n) < g.minSample ? 'short' : 'pass';
    denominators[g.metric] = sample;
    gates.push({ gate: g.id, state, count: good, sample, needs: `${g.op} ${g.limit[1] === 1 ? g.limit[0] : `${g.limit[0]}/${g.limit[1]}`}${g.minSample > 1 ? `, at least ${g.minSample} cases` : ''}, ${g.level}`, evidence: [...new Set(used.map((r) => `${r.evidence}${r.simulated ? ' (simulated)' : ''}`))].sort(), qualifies: state === 'pass' && (real.length > 0 || g.level === 'fixture') });
    if (state === 'missing') blockers.push(`NO_SAMPLE: ${g.id}`);
    else if (state === 'short') blockers.push(`SAMPLE_TOO_SMALL: ${g.id} has ${n} of ${g.minSample}`);
    if (n && !real.length && g.level !== 'fixture') blockers.push(`EVIDENCE: ${g.id} needs ${g.level} evidence${LIVE.includes(g.level) ? ' with an authorization' : ''}`);
    const people = m.datasets.filter((d) => used.some((r) => r.datasetId === d.id)); if (g.level !== 'fixture' && people.some((d) => !d.reviewers.some((p) => isPerson(p) && !m.authors.includes(p)))) blockers.push(`UNREVIEWED_DATASET: ${g.id}`);
  }

  const cases = scored.flatMap((r) => r.cases), completed = cases.filter((c) => c.outcome === 'completed'), known = cases.filter((c) => c.costUsd !== null), unknown = cases.length - known.length, sum = known.reduce((s, c) => s + micro(c.costUsd!), 0n);
  const drills = cases.flatMap((c) => (c.kind === 'drill' ? [c] : [])), deploys = cases.flatMap((c) => (c.kind === 'deployment' ? [c] : [])), latencies = cases.flatMap((c) => (c.latencyMs === null ? [] : [c.latencyMs])), untimed = cases.length - latencies.length, uncalled = cases.filter((c) => c.calls === null).length, number = (v: number | null) => (v === null ? null : String(v));
  const metrics: Metric[] = [
    { id: 'calls-per-completed', value: uncalled ? null : ratio(cases.reduce((s, c) => s + (c.calls ?? 0), 0), completed.length), unknown: uncalled },
    { id: 'latency-p50', value: untimed ? null : number(percentile(latencies, 50)), unknown: untimed }, { id: 'latency-p95', value: untimed ? null : number(percentile(latencies, 95)), unknown: untimed },
    // One unknown cost makes the average unknown. The failed work is part of the price.
    { id: 'cost-per-verified', value: completed.length && !unknown ? costPerResult(sum, completed.length) : null, unknown },
    { id: 'recovery-p95', value: number(percentile(drills.map((c) => c.recoverySeconds), 95)), unknown: 0 }, { id: 'remediation-rate', value: ratio(drills.filter((c) => c.remediated).length, drills.length), unknown: 0 },
    { id: 'recovery-rate', value: ratio([...drills, ...deploys].filter((c) => c.recovered).length, drills.length + deploys.length), unknown: 0 }, { id: 'deployment-rate', value: ratio(deploys.filter((c) => c.deployed && c.probed).length, deploys.length), unknown: 0 },
  ];
  for (const id of thresholds.recorded[input.phase]) if (metrics.find((x) => x.id === id)!.value === null) blockers.push(`NOT_RECORDED: ${id}`);

  const before = PHASES[PHASES.indexOf(input.phase) - 1];
  // One receipt, so that a later failure cannot hide behind an earlier success.
  const prior = m.priorReceipts.filter((p) => p.phase === before), card0 = prior.length === 1 ? store.scorecards?.get(prior[0]!.scorecardDigest) : undefined;
  const sound = (c: Scorecard | undefined, p: Manifest['priorReceipts'][number]) => { if (!c || c.phase !== before || c.decision !== 'eligible' || p.decision !== 'eligible') return false; const { digest, ...rest } = c; return digest === p.scorecardDigest && isRef(digest, () => digestJson(rest)); };
  if (before && !(sound(card0, prior[0]!) && isPerson(prior[0]!.reviewer) && !m.authors.includes(prior[0]!.reviewer))) blockers.push(`PRIOR_PHASE: not exactly one reviewed receipt with its eligible scorecard for ${before}`);
  const signed = m.signOff !== null && isPerson(m.signOff.reviewer) && !m.authors.includes(m.signOff.reviewer);
  if (!signed) blockers.push('SIGN_OFF: no independent reviewer has signed');
  if (input.phase === 'CF-P4' && !(m.signOff?.runbookDigest && HEX64.test(m.signOff.runbookDigest))) blockers.push('SIGN_OFF: the exact runbook is not signed');
  if (!m.costBaselineRef) blockers.push('COST_BASELINE: missing');
  if (input.phase === 'CF-P5' && !(m.operation && isPerson(m.operation.owner) && m.operation.budgetRef && m.operation.expiresAt > now)) blockers.push('OPERATION: no named owner, budget and future expiry');

  const worst = gates.some((g) => g.state === 'fail') || critical, whole = gates.length > 0 && gates.every((g) => g.state === 'pass') && !holes.size;
  const card = {
    schema: 'sceno.model.cf-scorecard/v1' as const, phase: input.phase, thresholdVersion: input.thresholdVersion, manifestRef: input.manifestRef, runRefs: [...input.runRefs].sort(), frozen: m.frozen, datasets: m.datasets.map((d) => ({ id: d.id, split: d.split, digest: datasetDigest(d), tasks: d.tasks.length })),
    decision: worst ? 'failed' as const : blockers.length || !whole || !gates.every((g) => g.qualifies) ? 'blocked' as const : 'eligible' as const, rehearsal: worst ? 'fail' as const : whole ? 'pass' as const : 'incomplete' as const,
    gates, metrics, denominators, outcomes, exclusions: exclusions.sort(), blockers: [...new Set(blockers)].sort(), reviewRef: signed ? m.signOff!.reviewer : null,
  };
  return { ...card, digest: digestJson(card) };
}
const authorized = (r: Run, m: Manifest) => r.authorizationRef !== null && m.authorizations.some((a) => a.ref === r.authorizationRef && a.evidence === r.evidence && isPerson(a.approver) && !m.authors.includes(a.approver));

export function describe(c: Scorecard): string {
  return [`${c.phase}: ${c.decision}. The numbers alone: ${c.rehearsal}.`, ...c.gates.map((g) => `  ${g.gate}: ${g.state}, ${g.count}/${g.sample} (${g.needs}; from ${g.evidence.join(', ') || 'nothing'})`), ...c.metrics.map((x) => `  ${x.id}: ${x.value ?? 'unknown'}${x.unknown ? ` (${x.unknown} cases without it)` : ''}`), ...(c.blockers.length ? ['Blockers:', ...c.blockers.map((b) => `  ${b}`)] : [])].join('\n');
}
