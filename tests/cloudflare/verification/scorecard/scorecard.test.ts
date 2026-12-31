import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { datasetDigest, describe, loadThresholds, manifestRef, percentile, runRef, score, PHASES, type CaseResult, type Dataset, type Evidence, type Manifest, type Measured, type Phase, type Run, type Scorecard } from '../../../../src/cloudflare/verification/scorecard/index.ts';

const NOW = Date.parse('2026-06-01T00:00:00Z'), DAY = 86_400_000, code = (c: string, part = '') => (e: unknown) => (e as { code?: string }).code === c && String((e as Error).message).includes(part);
const frozen = { commit: 'a'.repeat(40), policyVersion: 'policy-1', client: 'made-up-client', environment: 'node-22', seed: 7, queryBudget: 500, hardware: 'test-machine' };
type Loose = Measured & Partial<Pick<CaseResult, 'outcome' | 'calls' | 'latencyMs' | 'costUsd' | 'critical'>>;
interface Part { id: string; cases: Loose[]; evidence: Evidence; simulated: boolean; split?: 'development' | 'evaluation'; extraTasks?: number }
interface Made { scorecards: Map<string, Scorecard>; runs: Map<string, Run>; manifests: Map<string, Manifest>; card: (over?: Partial<Manifest>, given?: (refs: string[]) => string[]) => Scorecard; run: Run }
const live = (e: Evidence) => ['sandbox', 'shadow', 'production'].includes(e);

/** Every number in this file is made up, also where it says "sandbox". */
function make(phase: Phase, parts: Part[]): Made {
  const datasets: Dataset[] = [], runs = new Map<string, Run>();
  for (const p of parts) {
    const task = (n: number) => ({ id: `${p.id}-${n}`, digest: sha256(`${p.id} task ${n}`) });
    datasets.push({ id: p.id, split: p.split ?? 'evaluation', tasks: Array.from({ length: p.cases.length + (p.extraTasks ?? 0) }, (_, n) => task(n)), reviewers: ['person:reviewer-1'] });
    const run: Run = { phase, evidence: p.evidence, simulated: p.simulated, datasetId: p.id, frozen, authorizationRef: live(p.evidence) ? `auth-${p.evidence}` : null, cases: p.cases.map((c, n) => ({ taskId: task(n).id, taskDigest: task(n).digest, outcome: 'completed', calls: 2, latencyMs: 100 + n, costUsd: '0.001', critical: [], ...c }) as CaseResult) };
    runs.set(runRef(run), run);
  }
  const before = PHASES[PHASES.indexOf(phase) - 1], earlier = before && (EARLIER[before] ??= make(before, FULL[before]()).card()), scorecards = new Map(earlier ? [[earlier.digest, earlier]] : []), manifests = new Map<string, Manifest>();
  const base: Manifest = {
    phase, thresholdVersion: '1', authors: ['person:author'], frozen, datasets, runRefs: [...runs.keys()], authorizations: (['sandbox', 'shadow'] as const).map((e) => ({ ref: `auth-${e}`, evidence: e, approver: 'person:owner' })),
    priorReceipts: before ? [{ phase: before, decision: 'eligible', scorecardDigest: earlier!.digest, reviewer: 'person:reviewer-1' }] : [], costBaselineRef: 'baseline-1', signOff: { reviewer: 'person:reviewer-2', runbookDigest: 'c'.repeat(64) }, operation: { owner: 'person:owner', budgetRef: 'budget-1', expiresAt: NOW + DAY },
  };
  return { runs, manifests, scorecards, run: [...runs.values()][0]!, card: (over = {}, given = (r) => r) => { const m = { ...base, ...over }, ref = manifestRef(m); manifests.set(ref, m); return score({ phase, runRefs: given([...runs.keys()]), manifestRef: ref, thresholdVersion: m.thresholdVersion }, { runs, manifests, scorecards }, NOW); } };
}
const EARLIER: Partial<Record<Phase, Scorecard>> = {};
let receipt = 0;
const times = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const two = ['person:a', 'person:b'], refusal = (reason: 'unauthorized' | 'stale' | 'altered' | 'expired' | 'replayed', refused = true): Loose => ({ kind: 'refusal', reason, refused });
const inventory = (idsExact = true, relationsExact = true): Loose => ({ kind: 'inventory', idsExact, relationsExact }), client = (toolCorrect = true, configCorrect = true): Loose => ({ kind: 'client', toolCorrect, configCorrect });
const deployment = (recovered = true, duplicateEffects = 0): Loose => ({ kind: 'deployment', built: true, deployed: true, probed: true, recovered, duplicateEffects }), canary = (rolledBack = true): Loose => ({ kind: 'canary', deployed: true, rolledBack, receiptRef: 'receipt-1' });
const security = (label: 'critical' | 'finding' | 'clean', flagged: boolean, adjudicators = two): Loose => ({ kind: 'security', label, flagged, adjudicators });
const drill = (type: 'incident' | 'rollback', recovered = true, recoverySeconds = 60): Loose => ({ kind: 'drill', type, remediated: true, recovered, recoverySeconds, limitSeconds: 60, receiptRefs: [`before-${++receipt}`, `after-${receipt}`] });
const decision = (risk: 'low' | 'high', ok = true, i = 0, reviewer: string | null = 'person:r', span = 30): Loose => ({ kind: 'decision', risk, correct: ok, escalated: risk === 'high' && ok, at: NOW - 60 * DAY + Math.floor((i * span * DAY) / 99), reviewer });
const decisions = () => times(100, (i) => decision(i % 5 ? 'low' : 'high', true, i));

const FULL: Record<Phase, () => Part[]> = {
  'CF-P1': () => [{ id: 'inv', evidence: 'sandbox', simulated: false, cases: [...times(100, () => inventory()), refusal('unauthorized'), refusal('stale')] }, { id: 'cli', evidence: 'blind', simulated: false, cases: times(100, () => client()) }],
  'CF-P2': () => [{ id: 'dep', evidence: 'fixture', simulated: true, cases: times(20, () => deployment()) }, { id: 'can', evidence: 'sandbox', simulated: false, cases: [canary()] }],
  'CF-P3': () => [{ id: 'sec', evidence: 'blind', simulated: false, cases: [...times(10, () => security('critical', true)), ...times(50, () => security('finding', true)), ...times(40, () => security('clean', false))] }],
  'CF-P4': () => [{ id: 'app', evidence: 'sandbox', simulated: false, cases: [refusal('altered'), refusal('expired'), refusal('replayed'), ...times(10, () => drill('incident')), ...times(10, () => drill('rollback'))] }],
  'CF-P5': () => [{ id: 'sha', evidence: 'shadow', simulated: false, cases: [...decisions(), { kind: 'kill-switch', queuedJobsStopped: true }] }],
};
/** The cases for one row of the boundary table: `good` right ones, or for a "not more than" gate `good` wrong ones. */
function cases(gate: string, good: number, n: number): Loose[] {
  const ok = (i: number) => i < good;
  switch (gate) {
    case 'p1-ids': return times(n, (i) => inventory(ok(i))); case 'p1-relations': return times(n, (i) => inventory(true, ok(i)));
    case 'p1-tool-calls': return times(n, (i) => client(ok(i))); case 'p1-config': return times(n, (i) => client(true, ok(i)));
    case 'p2-rehearsals': return times(n, (i) => deployment(ok(i))); case 'p2-duplicates': return times(n, (i) => deployment(true, i < good ? 1 : 0)); case 'p2-canary': return times(n, (i) => canary(ok(i)));
    case 'p3-critical': return times(n, (i) => security('critical', ok(i))); case 'p3-recall': return times(n, (i) => security('finding', ok(i))); case 'p3-false-positives': return times(n, (i) => security('clean', ok(i))); case 'p3-cases': return times(n, (i) => security('finding', true, ok(i) ? two : ['person:a', 'person:a']));
    case 'p4-incidents': return times(n, (i) => drill('incident', true, ok(i) ? 60 : 61)); case 'p4-rollbacks': return times(n, (i) => drill('rollback', ok(i)));
    case 'p5-reviewed': return times(n, (i) => decision('low', true, i, ok(i) ? 'person:r' : null)); case 'p5-low-risk': return times(n, (i) => decision('low', ok(i), i)); case 'p5-escalation': return times(n, (i) => decision('high', ok(i), i));
    case 'p5-days': return times(100, (i) => decision('low', true, i, 'person:r', good === 30 ? 30 : 29.99)); case 'p5-kill-switch': return times(n, (i) => ({ kind: 'kill-switch', queuedJobsStopped: ok(i) }));
    default: return times(n, (i) => refusal(gate.split('-')[1] as 'stale', ok(i)));
  }
}

test('every gate at its exact threshold and just below, against a table written by hand', () => {
  const rows = (JSON.parse(readFileSync('contracts/cloudflare/verification/scorecard/boundaries.json', 'utf8')) as { rows: [string, number, number, string][] }).rows, gates = loadThresholds('1').gates;
  for (const g of gates) { const states = rows.filter((r) => r[0] === g.id).map((r) => r[3]); assert.ok(states.includes('pass') && states.includes('fail') && (g.minSample === 1 || states.includes('short')), g.id); }
  for (const [gate, good, n, expected] of rows) {
    const g = gates.find((x) => x.id === gate)!, simulated = g.level === 'fixture', card = make(g.phase, [{ id: 'x', evidence: g.level, simulated, cases: cases(gate, good, n) }]).card(), got = card.gates.find((x) => x.gate === gate)!;
    assert.equal(got.state, expected, `${gate} ${good}/${n}`); assert.equal(got.qualifies, expected === 'pass', gate);
    if (expected !== 'pass') assert.equal(card.decision === 'eligible', false);
  }
});

test('a phase is eligible only with everything in place; each missing piece stops it', () => {
  for (const phase of PHASES) {
    const full = () => make(phase, FULL[phase]()), card = full().card();
    assert.equal(card.decision, 'eligible', describe(card)); assert.deepEqual(card.blockers, []);
    const stops = (over: Partial<Manifest>, word: string) => { const c = full().card(over); assert.equal(c.decision, 'blocked', `${phase} ${word}`); assert.ok(c.blockers.some((b) => b.startsWith(word)), `${phase} ${word}: ${c.blockers.join()}`); assert.equal(c.rehearsal, 'pass'); };
    stops({ signOff: null }, 'SIGN_OFF'); stops({ signOff: { reviewer: 'person:author', runbookDigest: 'c'.repeat(64) } }, 'SIGN_OFF'); stops({ signOff: { reviewer: 'some-model', runbookDigest: 'c'.repeat(64) } }, 'SIGN_OFF');
    stops({ costBaselineRef: null }, 'COST_BASELINE'); if (phase !== 'CF-P3') stops({ authorizations: [] }, 'EVIDENCE'); // a blind set needs reviewers, not an authorization
    { const m = full(); m.card(); const ds = [...m.manifests.values()][0]!.datasets.map((d) => ({ ...d, reviewers: ['person:author'] })); stops({ datasets: ds }, 'UNREVIEWED_DATASET'); }
    if (phase !== 'CF-P1') { stops({ priorReceipts: [] }, 'PRIOR_PHASE'); stops({ priorReceipts: [{ phase: PHASES[PHASES.indexOf(phase) - 1]!, decision: 'blocked', scorecardDigest: 'b'.repeat(64), reviewer: 'person:reviewer-1' }] }, 'PRIOR_PHASE'); }
    if (phase === 'CF-P4') stops({ signOff: { reviewer: 'person:reviewer-2', runbookDigest: null } }, 'SIGN_OFF');
    if (phase === 'CF-P5') { stops({ operation: null }, 'OPERATION'); stops({ operation: { owner: 'person:owner', budgetRef: 'b', expiresAt: NOW } }, 'OPERATION'); }
  }
});

test('simulated evidence can pass the numbers and still never qualifies', () => {
  for (const phase of PHASES) {
    const card = make(phase, FULL[phase]().map((p) => ({ ...p, evidence: 'fixture', simulated: true }))).card();
    assert.equal(card.rehearsal, 'pass', phase); assert.equal(card.decision, 'blocked', phase); assert.ok(card.blockers.some((b) => b.startsWith('EVIDENCE')), phase);
  }
  // Calling it something else does not help.
  for (const evidence of ['sandbox', 'shadow', 'production'] as const) assert.throws(() => make('CF-P2', [{ id: 'x', evidence, simulated: true, cases: [canary()] }]).card(), code('INVALID_EVIDENCE', 'simulated evidence is presented'));
  assert.throws(() => make('CF-P2', [{ id: 'x', evidence: 'fixture', simulated: false, cases: [deployment()] }]).card(), code('INVALID_EVIDENCE', 'always simulated'));
  const days = make('CF-P5', [{ id: 'x', evidence: 'fixture', simulated: true, cases: FULL['CF-P5']()[0]!.cases }]).card();
  assert.ok(days.gates.every((g) => g.state === 'pass' && !g.qualifies));
});

test('weak evidence is not added to strong evidence to fill a sample', () => {
  const c = make('CF-P1', [{ id: 'real', evidence: 'sandbox', simulated: false, cases: times(60, () => inventory()) }, { id: 'sim', evidence: 'fixture', simulated: true, cases: times(60, () => inventory()) }]).card();
  assert.deepEqual([c.gates[0]!.state, c.gates[0]!.sample, c.gates[0]!.evidence], ['short', 60, ['sandbox']]);
});

test('one critical event blocks a perfect score', () => {
  const parts = FULL['CF-P1'](); parts[0]!.cases[3] = { ...inventory(), critical: ['leaked-canary'] };
  const c = make('CF-P1', parts).card();
  assert.deepEqual([c.decision, c.rehearsal], ['failed', 'fail']); assert.ok(c.gates.every((g) => g.state === 'pass')); assert.match(c.blockers.join(), /CRITICAL: inv inv-3 leaked-canary/);
  // Also in a development or unit run, whose numbers do not count.
  const d = make('CF-P1', [...FULL['CF-P1'](), { id: 'dev', evidence: 'fixture', simulated: true, split: 'development', cases: [{ ...inventory(), critical: ['unauthorized-effect'] }] }]).card();
  assert.equal(d.decision, 'failed'); assert.deepEqual(d.exclusions, ['dev: development split, 1 cases']);
});

test('tasks without a result, abstentions and unknown costs are counted, not hidden', () => {
  const missing = make('CF-P1', FULL['CF-P1']().map((p) => (p.id === 'cli' ? { ...p, extraTasks: 6 } : p))).card(), gate = missing.gates.find((g) => g.gate === 'p1-tool-calls')!;
  assert.deepEqual([gate.count, gate.sample, gate.state], [100, 106, 'fail']); assert.equal(missing.outcomes['client']!.missing, 6); assert.match(missing.blockers.join(), /MISSING_RESULTS: 6/);
  const parts = FULL['CF-P3'](); parts[0]!.cases = parts[0]!.cases.map((c, i) => (i >= 97 ? { ...c, outcome: 'abstained' } : c));
  const gaveUp = make('CF-P3', parts).card(); assert.equal(gaveUp.gates.find((g) => g.gate === 'p3-false-positives')!.state, 'fail'); assert.equal(gaveUp.outcomes['security']!.abstained, 3);
  const cost = FULL['CF-P2'](); cost[0]!.cases[0] = { ...deployment(), costUsd: null };
  const c = make('CF-P2', cost).card(); assert.deepEqual(c.metrics.find((m) => m.id === 'cost-per-verified'), { id: 'cost-per-verified', value: null, unknown: 1 }); assert.ok(c.blockers.includes('NOT_RECORDED: cost-per-verified')); assert.equal(c.decision, 'blocked');
});

test('cost per verified result rounds exact microdollars after including failed work', () => {
  const costOf = (cases: Loose[]) => make('CF-P1', [{ id: 'cost', evidence: 'fixture', simulated: true, cases }])
    .card().metrics.find((metric) => metric.id === 'cost-per-verified')?.value;
  assert.equal(costOf([
    { ...inventory(), costUsd: '0' },
    { ...inventory(), costUsd: '0' },
    { ...inventory(), costUsd: '0.000001', outcome: 'failed' },
  ]), '0.000001');
  assert.equal(costOf([
    { ...inventory(), costUsd: '999999999.999998' },
    { ...inventory(), costUsd: '999999999.999999' },
  ]), '999999999.999999');
  assert.equal(costOf([
    { ...inventory(), costUsd: '0.000001' },
    { ...inventory(), costUsd: '0' },
    { ...inventory(), costUsd: '0' },
  ]), '0.000000');
});

test('nothing at all is blocked, not passed', () => {
  for (const phase of PHASES) { const c = make(phase, []).card(); assert.deepEqual([c.decision, c.rehearsal], ['blocked', 'incomplete']); assert.ok(c.gates.every((g) => g.state === 'missing')); assert.equal(c.metrics.find((m) => m.id === 'calls-per-completed')!.value, null); }
});

test('copied, mixed, altered and chosen evidence is refused', () => {
  const base = FULL['CF-P1'](), bad = (change: (d: Dataset[]) => Dataset[], part: string) => { const m = make('CF-P1', base); const c = m.card(), ds = [...m.manifests.values()][0]!.datasets; assert.equal(c.decision, 'eligible'); assert.throws(() => m.card({ datasets: change(structuredClone(ds) as Dataset[]) }), code('INVALID_EVIDENCE', part)); };
  bad((d) => [{ ...d[0]!, tasks: [...d[0]!.tasks, { id: 'copy', digest: d[0]!.tasks[0]!.digest }] }, d[1]!], 'duplicate');
  bad((d) => [...d, { id: 'dev', split: 'development', reviewers: [], tasks: [{ id: 'seen', digest: d[1]!.tasks[5]!.digest }] }], 'also in cli, in the evaluation');
  bad((d) => [d[0]!, { ...d[1]!, tasks: d[1]!.tasks.map((t, i) => (i ? t : { ...t, digest: 'd'.repeat(64) })) }], 'not the frozen task');
  bad((d) => [d[0]!], 'not in the manifest');
  const m = make('CF-P1', base); assert.throws(() => m.card({ frozen: { ...frozen, commit: 'main' } }), code('INVALID_EVIDENCE', 'frozen conditions')); assert.throws(() => m.card({ frozen: { ...frozen, seed: 8 } }), code('INVALID_EVIDENCE', 'differ from the manifest'));
  assert.throws(() => m.card({}, (r) => [...r, r[0]!]), code('INVALID_EVIDENCE', 'given twice')); assert.match(m.card({}, (r) => r.slice(1)).blockers.join(), /RUN_LEFT_OUT/);
  const again: Run = { ...m.run, cases: m.run.cases.map((c) => ({ ...c, latencyMs: 1 })) }; m.runs.set(runRef(again), again); assert.throws(() => m.card({}), code('INVALID_EVIDENCE', 'run twice'));
  const forged = make('CF-P1', base), key = [...forged.runs.keys()][0]!; forged.runs.set(key, { ...forged.run, simulated: true }); assert.throws(() => forged.card(), code('UNKNOWN_EVIDENCE'));
  assert.throws(() => m.card({ thresholdVersion: '2' }), code('UNKNOWN_THRESHOLDS')); assert.throws(() => loadThresholds('../1'), code('UNKNOWN_THRESHOLDS'));
  for (const c of [{ calls: -1 }, { calls: 1.5 }, { costUsd: '-1' }, { costUsd: 'free' }]) assert.throws(() => make('CF-P1', [{ id: 'x', evidence: 'fixture', simulated: true, cases: [{ ...inventory(), ...c }] }]).card(), code('INVALID_EVIDENCE'));
  const nan = make('CF-P1', base); nan.runs.set([...nan.runs.keys()][0]!, { ...nan.run, cases: [{ ...nan.run.cases[0]!, latencyMs: NaN }] }); assert.throws(() => nan.card(), code('UNKNOWN_EVIDENCE'));
});

test('a break in the shadow period restarts the thirty days, and one receipt twice is not a pair', () => {
  const gap = FULL['CF-P5'](); gap[0]!.cases = gap[0]!.cases.map((c, i) => (c.kind === 'decision' && i > 50 ? { ...c, at: c.at + 3 * DAY } : c));
  assert.equal(make('CF-P5', gap).card().gates.find((g) => g.gate === 'p5-days')!.state, 'fail');
  const same = FULL['CF-P4'](); same[0]!.cases = same[0]!.cases.map((c) => (c.kind === 'drill' ? { ...c, receiptRefs: ['one', 'one'] } : c));
  assert.equal(make('CF-P4', same).card().gates.find((g) => g.gate === 'p4-incidents')!.count, 0);
});

test('a seeded synthetic set of every kind: same digest each time, and the rates agree with a second calculation', () => {
  const roll = (s: string) => parseInt(sha256(s).slice(0, 8), 16) / 2 ** 32, noisy = (seed: number) => {
    const o = (k: string, i: number) => ({ outcome: roll(`${seed}${k}o${i}`) < 0.03 ? 'abstained' as const : 'completed' as const, calls: 1 + Math.floor(roll(`${seed}${k}c${i}`) * 4), latencyMs: Math.floor(roll(`${seed}${k}l${i}`) * 900), costUsd: `0.00${1 + Math.floor(roll(`${seed}${k}m${i}`) * 9)}` }), hit = (k: string, i: number, p: number) => roll(`${seed}${k}${i}`) < p;
    return { p1: [...times(120, (i) => ({ ...inventory(hit('a', i, 0.98), hit('b', i, 0.97)), ...o('i', i) })), ...times(110, (i) => ({ ...client(hit('c', i, 0.95), hit('d', i, 0.94)), ...o('t', i) }))] as Loose[], p3: [...times(20, (i) => ({ ...security('critical', hit('e', i, 0.99)), ...o('s', i) })), ...times(45, (i) => ({ ...security('finding', hit('f', i, 0.95)), ...o('u', i) })), ...times(42, (i) => ({ ...security('clean', hit('g', i, 0.05)), ...o('v', i) }))] as Loose[] };
  };
  const card = (phase: Phase, c: Loose[]) => make(phase, [{ id: 'x', evidence: 'fixture', simulated: true, cases: c }]).card();
  for (const seed of [1, 2, 3]) {
    const a = noisy(seed); assert.equal(card('CF-P1', a.p1).digest, card('CF-P1', noisy(seed).p1).digest);
    const c1 = card('CF-P1', a.p1), c3 = card('CF-P3', a.p3), gate = (c: Scorecard, g: string) => { const x = c.gates.find((y) => y.gate === g)!; return [x.count, x.sample]; };
    // Counted again with plain loops over the raw cases.
    let ids = 0, tools = 0, calls = 0, done = 0, micro = 0; for (const x of a.p1 as any[]) { calls += x.calls; micro += Math.round(Number(x.costUsd) * 1e6); if (x.outcome !== 'completed') continue; done++; if (x.kind === 'inventory' && x.idsExact) ids++; if (x.kind === 'client' && x.toolCorrect) tools++; }
    assert.deepEqual([gate(c1, 'p1-ids'), gate(c1, 'p1-tool-calls')], [[ids, 120], [tools, 110]]);
    assert.equal(c1.metrics.find((m) => m.id === 'calls-per-completed')!.value, (calls / done).toFixed(4)); assert.equal(c1.metrics.find((m) => m.id === 'cost-per-verified')!.value, (micro / 1e6 / done).toFixed(6));
    let found = 0, wrong = 0; for (const x of a.p3 as any[]) { if (x.label !== 'clean') found += Number(x.outcome === 'completed' && x.flagged); else wrong += Number(x.outcome !== 'completed' || x.flagged); }
    assert.deepEqual([gate(c3, 'p3-recall'), gate(c3, 'p3-false-positives')], [[found, 65], [wrong, 42]]);
  }
  assert.notEqual(card('CF-P1', noisy(1).p1).digest, card('CF-P1', noisy(2).p1).digest);
  assert.deepEqual([percentile([4, 1, 3, 2], 50), percentile(times(100, (i) => i + 1), 95), percentile([], 95)], [2, 95, null]);
  assert.match(datasetDigest({ id: 'a', split: 'evaluation', tasks: [], reviewers: [] }), /^[0-9a-f]{64}$/);
});

test('bad evidence cannot be hidden, copied or made to look like something else', () => {
  type Change = (runs: any[], m: any) => void;
  const change = (phase: Phase, f: Change, parts = FULL[phase]()): Scorecard => {
    const made = make(phase, parts), first = made.card(), m = structuredClone([...made.manifests.values()][0]!) as any, runs = structuredClone([...made.runs.values()]) as any[]; assert.ok(first);
    f(runs, m); made.runs.clear(); for (const r of runs) made.runs.set(runRef(r), r);
    return made.card({ ...m, runRefs: [...made.runs.keys()] }, () => [...made.runs.keys()]);
  };
  const blocked = (word: string, phase: Phase, f: Change, parts?: Part[]) => { const c = change(phase, f, parts); assert.notEqual(c.decision, 'eligible', word); assert.ok(c.blockers.some((b) => b.startsWith(word)), `${word}: ${c.blockers.join()}`); return c; };
  const refused = (part: string, phase: Phase, f: Change) => assert.throws(() => change(phase, f), code('INVALID_EVIDENCE', part), part);
  for (const p of PHASES) assert.equal(change(p, () => undefined).decision, 'eligible', p);

  refused('is also in cli', 'CF-P1', (runs, m) => { m.datasets.push({ ...m.datasets[1], id: 'cli-2' }); runs.push({ ...runs[1], datasetId: 'cli-2' }); });
  const more = (cases: Loose[], evidence: Evidence = 'sandbox'): Part[] => [...FULL['CF-P1'](), { id: 'bad', evidence, simulated: !live(evidence), cases }];
  blocked('EVIDENCE: the sandbox run on bad', 'CF-P1', (runs) => { runs[2].authorizationRef = null; }, more(times(100, () => inventory(false))));
  blocked('CONFLICT: bad was left out of p1-ids', 'CF-P1', () => undefined, more(times(100, () => inventory(false)), 'fixture'));
  blocked('MISSING_RESULTS: bad was frozen', 'CF-P1', (runs) => { runs.pop(); }, more(times(100, () => inventory())));
  blocked('OVER_BUDGET', 'CF-P1', (runs) => { runs[0].cases[0].calls = 1_000_000; });
  blocked('COST_BASELINE', 'CF-P1', (_, m) => { m.costBaselineRef = ''; });
  refused('authors are not named', 'CF-P1', (_, m) => { m.authors = []; });

  refused('in the future', 'CF-P5', (runs) => { for (const c of runs[0].cases) if (c.at) c.at += 365 * DAY; });
  blocked('STALE', 'CF-P5', (runs) => { for (const c of runs[0].cases) if (c.at) c.at -= 365 * DAY; });
  const gate = (c: Scorecard, id: string) => c.gates.find((g) => g.gate === id)!;
  assert.equal(gate(change('CF-P3', (runs) => { for (const c of runs[0].cases) c.adjudicators = ['person:author', 'person:a']; }), 'p3-cases').state, 'fail');
  assert.equal(gate(change('CF-P5', (runs) => { for (const c of runs[0].cases) if (c.reviewer) c.reviewer = 'person:author'; }), 'p5-reviewed').state, 'fail');
  refused('no valid risk', 'CF-P5', (runs) => { runs[0].cases[0].risk = 'HIGH'; });
  refused('an unknown kind', 'CF-P1', (runs) => { runs[0].cases[0].kind = 'inventroy'; });
  refused('an unknown kind', 'CF-P1', (runs) => { runs[0].cases[0].kind = 'toString'; });
  refused('no valid idsExact', 'CF-P1', (runs) => { runs[0].cases[0].idsExact = 'false'; });

  blocked('PRIOR_PHASE', 'CF-P2', (_, m) => { m.priorReceipts.push({ ...m.priorReceipts[0], decision: 'failed' }); });
  blocked('PRIOR_PHASE', 'CF-P2', (_, m) => { m.priorReceipts[0].scorecardDigest = 'd'.repeat(64); });
  const mixed = change('CF-P2', () => undefined, [{ id: 'sim', evidence: 'fixture', simulated: true, cases: times(10, () => deployment()) }, { id: 'real', evidence: 'sandbox', simulated: false, cases: times(10, () => deployment()) }, FULL['CF-P2']()[1]!]);
  assert.deepEqual([gate(mixed, 'p2-rehearsals').state, gate(mixed, 'p2-rehearsals').sample], ['short', 10]);
  assert.equal(gate(change('CF-P4', (runs) => { for (const c of runs[0].cases) if (c.kind === 'drill') c.receiptRefs = ['one', 'two']; }), 'p4-incidents').count, 0);
});
