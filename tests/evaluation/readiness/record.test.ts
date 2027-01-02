import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nothingRecorded, PHASES, type Scorecard } from '../../../src/cloudflare/verification/scorecard/index.ts';
import { assessReadiness, assessStages, currentReadiness, gateRecords, gatesPage, NEEDS, rehearsalLedger, rehearsalPlan, rehearsalPrompts, STAGES, type Ledger, type PilotPlan } from '../../../src/evaluation/readiness/index.ts';

const file = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const now = currentReadiness(), under = { commit: 'a'.repeat(40), now: 0 }, empty = PHASES.map((p) => nothingRecorded(p, under));

test('each gate has one complete row, and none is met', () => {
  const { records } = gateRecords(now, empty), ids = [...now.gates.map((g) => g.id), ...PHASES];
  assert.equal(records.length, 25);
  assert.deepEqual(records.map((r) => r.id).sort(), [...ids].sort());
  assert.deepEqual(Object.keys(NEEDS).sort(), [...ids].sort());
  for (const r of records) {
    assert.notEqual(r.state, 'met', r.id);
    for (const v of [r.required, r.actual, r.threshold, r.tasks, r.population, r.reviewer, r.permission, r.action]) assert.ok(v, r.id);
    assert.ok(r.fails.length && r.missing.length, r.id);
  }
});

test('the bar of a phase is the one its scorecard used', () => {
  const { records } = gateRecords(now, empty), p2 = records.find((r) => r.id === 'CF-P2')!;
  assert.equal(p2.threshold, 'p2-rehearsals >= 1, at least 20 cases, fixture; p2-duplicates <= 0, at least 20 cases, fixture; p2-canary >= 1, sandbox');
  assert.equal(p2.actual, 'nothing recorded');
});

test('without a card a phase is blocked, and two cards for one phase are refused', () => {
  assert.equal(gateRecords(now, []).records.filter((r) => r.id.startsWith('CF')).every((r) => r.state === 'blocked'), true);
  assert.throws(() => gateRecords(now, [empty[0]!, empty[0]!]), /two scorecards/);
});

test('only an eligible card meets a phase, and then only its own row', () => {
  const card = { ...empty[0]!, decision: 'eligible' } as Scorecard, met = gateRecords(now, [card, ...empty.slice(1)]).records.filter((r) => r.state === 'met');
  assert.deepEqual(met.map((r) => [r.id, r.missing, r.action]), [['CF-P1', [], '']]);
});

test('the written page and receipt agree with the code and claim nothing', () => {
  const page = file('docs/stage-gates.md'), receipt = JSON.parse(file('contracts/evaluation/stage-assessment.v1.json')) as {
    qualified: boolean; stages: { state: string; counts: { met: number; total: number } }[]; phases: Record<string, { decision: string; gates: Record<string, { count: number; sample: number; evidence: string[]; qualifies: boolean }> }>;
  };
  assert.equal(receipt.qualified, false);
  assert.deepEqual(receipt.stages.map((s) => [s.state, s.counts.met, s.counts.total]), [8, 8, 4, 2, 3].map((n) => ['not-qualified', 0, n]));
  const rows = page.split('\n').filter((l) => l.startsWith('| `'));
  assert.deepEqual(rows.map((l) => /^\| `([^`]+)`/.exec(l)![1]), gateRecords(now, empty).records.map((r) => r.id));
  for (const [phase, p] of Object.entries(receipt.phases)) {
    assert.notEqual(p.decision, 'eligible', phase);
    const row = rows.find((l) => l.startsWith(`| \`${phase}\``))!;
    for (const [id, g] of Object.entries(p.gates)) {
      assert.equal(g.qualifies, false, id);
      if (g.evidence.length) assert.ok(row.includes(`${id} ${g.count} of ${g.sample}, ${g.evidence.join(' and ')}`), id);
      assert.ok(g.evidence.every((e) => e.endsWith('(simulated)')), id);
    }
  }
  // Everything but the measured column can be made again here without the long run.
  const cut = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('| `L') || l.startsWith('Ends it') || l.startsWith('May do'));
  assert.deepEqual(cut(page), cut(gatesPage(gateRecords(now, empty).records)));
  assert.equal(STAGES.length, 5);
});

test('no empty, partial, stale, contaminated, failing or made-up ledger opens stage 2, with everything else in place', () => {
  // Only data labelled as measured can meet a gate. These results are invented for the test.
  const made = rehearsalPlan(), real: PilotPlan = { ...made, evidenceClass: 'measured', tasks: made.tasks.map((t) => ({ ...t, origin: 'real' })) }, prompts = rehearsalPrompts(real), eligible = Object.fromEntries(PHASES.map((p) => [p, 'eligible' as const]));
  const judge = (plan: PilotPlan, ledger: Ledger | null, commit = plan.startSha) => {
    const r = assessReadiness({ commit, attestations: [], retrievalMinimum: null, pilot: { plan, ledger, prompts }, rollbackOwner: 'owner' }, { verify: (request) => request.kind === 'results' });
    // Give away L0 and L1, so that only the ledger can hold the stage back.
    const gates = r.gates.map((g) => (['L0', 'L1'].includes(g.level) ? { ...g, state: 'met' as const } : g)), open = gates.filter((g) => g.level === 'L2').every((g) => g.state === 'met');
    const given = { ...r, gates, levels: r.levels.map((l) => ({ ...l, state: ['L0', 'L1'].includes(l.level) || (l.level === 'L2' && open) ? 'ready-for-review' as const : 'not-ready' as const })) };
    return assessStages(given, eligible).stages[1]!.state;
  };
  const measured = (l: Ledger): Ledger => ({ ...l, evidenceClass: 'measured', entries: l.entries.map((x) => ({ ...x, evidenceClass: 'measured' })) }), good = measured(rehearsalLedger(real));
  assert.equal(judge(real, good), 'ready-for-review', 'the control: otherwise the refusals below would prove nothing');
  const refused: Record<string, [PilotPlan, Ledger | null, string?]> = {
    empty: [real, null], 'no entries': [real, { ...good, entries: [] }], partial: [real, { ...good, entries: good.entries.slice(0, 49) }], stale: [real, good, 'f'.repeat(40)],
    contaminated: [real, measured(rehearsalLedger(real, (n) => (n === 0 ? 'contaminated' : 'pass')))], failing: [real, measured(rehearsalLedger(real, (n) => (n % 5 ? 'pass' : 'fail')))], 'made up': [made, rehearsalLedger(made)],
  };
  for (const [name, args] of Object.entries(refused)) assert.equal(judge(...args), 'not-qualified', name);
});
