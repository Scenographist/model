import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareArms, EvaluationRefused, scoreArm, sha256, TASK_CLASSES, type TaskClass } from '../../../src/evaluation/contracts/index.ts';
import { currentTrials, paired, PRODUCT_POLICY, reportProblems, reportTrials, validateCampaign, wilson, type CandidateResult, type ClassResult, type TrialInput } from '../../../src/evaluation/trials/index.ts';
import { codes } from '../contracts/helpers.ts';
import { digest, failFirst, LIMITED, privateTasks, record, reregister, setup, wrong } from './helpers.ts';

const near = (a: number, b: number, e = 5e-4): void => { assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`); };
const only = (i: TrialInput): CandidateResult => { const r = reportTrials(i); assert.deepEqual(r.problems, []); return r.candidates[0]!; };
const row = (c: CandidateResult, k: ClassResult['taskClass']): ClassResult => c.classes.find((x) => x.taskClass === k)!;
const refused = (i: TrialInput): string[] => { const r = reportTrials(i); assert.deepEqual([r.status, r.candidates.length, r.comparisons.length], ['refused', 0, 0]); return codes(r.problems); };

test('the intervals match published worked examples', () => {
  // Newcombe 1998, Statistics in Medicine 17:857, table I, method 3.
  for (const [r, n, lo, hi] of [[81, 263, 0.2553, 0.3662], [15, 148, 0.0624, 0.1605], [0, 20, 0, 0.1611], [1, 29, 0.0061, 0.1718]] as const) { const w = wilson(r, n, 1.959964); near(w.lower, lo, 6e-5); near(w.upper, hi, 6e-5); }
  assert.deepEqual(wilson(0, 0), { lower: 0, upper: 1 });
  assert.throws(() => wilson(3, 2), EvaluationRefused);
  // Exact binomial tails, worked by hand: 2 * (1 + 10) / 1024 and 2 * 1 / 32.
  near(paired(5, 1, 9, 5).p, 22 / 1024, 1e-12);
  near(paired(0, 0, 5, 0).p, 2 / 32, 1e-12);
  assert.equal(paired(4, 3, 3, 0).p, 1);
  assert.equal(paired(4, 0, 0, 0).p, 1);
  assert.ok(Number.isFinite(paired(0, 900, 1100, 0).p));
  const d = paired(5, 9, 1, 5);
  near(d.difference!, 0.4, 1e-12);
  // (9.5 - 1.5) / 22 plus or minus 1.96 * sqrt(11 - 64 / 22) / 22
  near(d.interval!.lower, 0.3636 - 0.2534); near(d.interval!.upper, 0.3636 + 0.2534);
  assert.deepEqual([paired(0, 0, 0, 0).difference, paired(0, 0, 0, 0).interval], [null, null]);
});

test('each class is reported apart, with its own bar', () => {
  const c = only(setup({ edit: () => failFirst('routine', 1) }).input);
  assert.deepEqual(c.classes.map((x) => x.taskClass), [...TASK_CLASSES]);
  assert.deepEqual([row(c, 'routine').passes, row(c, 'routine').assigned, row(c, 'routine').status], [19, 20, 'thresholds-met']);
  assert.deepEqual(row(c, 'routine').failures, { 'fail: exact': 1 });
  assert.ok(c.allThresholdsMet);
  assert.ok(!('rate' in c) && !('passes' in c), 'no pooled figure exists');
  assert.equal(reportTrials(setup().input).qualified, false);
  // 18 of 20 is exactly the 90% bar, and its interval still reaches under 0.7.
  const low = row(only(setup({ edit: () => failFirst('routine', 2) }).input), 'routine');
  assert.deepEqual([low.status, codes(low.reasons)], ['below-threshold', ['below-lower-bound']]);
  const cross = only(setup({ reg: privateTasks(100, ['cross-file']), edit: () => failFirst('cross-file', 18) }).input);
  assert.equal(row(cross, 'cross-file').status, 'thresholds-met', '82 of 100 clears 80%');
  const ci = only(setup({ reg: privateTasks(100, ['ci']), edit: () => failFirst('ci', 18) }).input);
  assert.deepEqual(codes(row(ci, 'ci').reasons), ['below-class-bar'], '82 of 100 misses 85%');
  assert.deepEqual([row(ci, 'routine').status, ci.allThresholdsMet], ['not-measured', false]);
});

test('one security failure stands out and cannot be averaged away', () => {
  const c = only(setup({ reg: privateTasks(60), edit: () => failFirst('security', 1) }).input);
  assert.equal(row(c, 'security').status, 'below-threshold');
  assert.deepEqual(c.mandatoryFailures.map((f) => f.taskId), ['security-1']);
  assert.equal(c.classes.filter((x) => x.status === 'thresholds-met').length, 6);
  assert.equal(c.allThresholdsMet, false);
});

test('fewer than 20 trials, no intervention limit and no independent count each block', () => {
  assert.deepEqual(codes(row(only(setup({ reg: privateTasks(19) }).input), 'routine').reasons), ['too-few-trials']);
  const unset = only(setup({ policy: PRODUCT_POLICY }).input);
  assert.ok(unset.classes.every((x) => x.status === 'blocked' && codes(x.reasons).join() === 'intervention-limit-unset'));
  const s = setup(), with_ = (interventions: TrialInput['runs'][0]['interventions']) => row(only({ ...s.input, runs: [{ ...s.input.runs[0]!, interventions }] }), 'routine');
  const zero = s.input.runs[0]!.interventions!.counts;
  assert.deepEqual(codes(with_(null).reasons), ['interventions-not-recorded']);
  assert.ok(codes(with_({ recordedBy: 'mock-producer', counts: zero }).reasons).includes('self-recorded-interventions'));
  assert.ok(codes(with_({ recordedBy: 'observer', counts: {} }).reasons).includes('interventions-incomplete'));
  assert.equal(with_({ recordedBy: 'observer', counts: { ...zero, 'routine-1': 5, 'routine-2': 1 } }).status, 'thresholds-met');
  const many = with_({ recordedBy: 'observer', counts: { ...zero, 'routine-1': 1, 'routine-2': 1, 'routine-3': 1 } });
  assert.deepEqual([many.status, many.interventions, codes(many.reasons)], ['below-threshold', 3, ['too-many-interventions']]);
});

test('repeating a run does not help, and a dropped run refuses the report', () => {
  const s = setup({ edit: () => failFirst('routine', 6) }), b = s.benches[0]!;
  const starts = [...s.input.starts, { runId: 'again', candidateId: 'one', arm: 'baseline' as const }], good = record(b, 'again', 'baseline');
  const both = row(only({ ...s.input, starts, runs: [...s.input.runs, good] }), 'routine');
  assert.deepEqual([both.runId, both.passes, both.status], ['one-baseline', 14, 'below-threshold']);
  assert.deepEqual(refused({ ...s.input, starts, runs: [good] }), ['run-not-reported']);
  assert.deepEqual(refused({ ...s.input, runs: [...s.input.runs, good] }), ['run-not-registered']);
  assert.deepEqual(refused({ ...s.input, starts, runs: [...s.input.runs, { ...s.input.runs[0]!, runId: 'again' }] }), ['duplicate-run']);
});

test('thresholds and plans cannot move after registration', () => {
  const s = setup(), c = s.input.campaign, plan = c.candidates[0]!.plan;
  assert.deepEqual(refused({ ...s.input, campaign: { ...c, policy: { ...LIMITED, maxInterventionRate: 0.5 } } }), ['campaign-changed']);
  const requantized = { ...c, candidates: [{ ...c.candidates[0]!, plan: { ...plan, model: { ...plan.model, quantization: 'q4' } } }] };
  assert.deepEqual(refused(reregister(s.input, requantized)), ['plan-not-registered']);
  assert.ok(codes(validateCampaign({ ...c, policy: { ...LIMITED, classBars: { ...LIMITED.classBars, security: 0.99 } } })).includes('thresholds-lowered'));
  assert.ok(codes(validateCampaign({ ...c, policy: { ...LIMITED, minTrials: 5 } })).includes('thresholds-lowered'));
  assert.deepEqual(codes(validateCampaign({ ...c, execution: 'hosted' })), ['hosted-not-approved']);
});

test('an intervention limit needs somebody other than the campaign to set it', () => {
  const s = setup(), c = s.input.campaign;
  assert.ok(codes(validateCampaign({ ...c, limitApproval: null })).includes('limit-not-approved'));
  assert.deepEqual(refused(reregister(s.input, { ...c, limitApproval: { by: 'mock-producer', reference: sha256('x') } })), ['limit-not-approved']);
});

test('variants of one question are not separate trials', () => {
  const reg = privateTasks(20, ['routine']), text = reg.prompts.get('routine-1')!;
  const same = { ...reg, prompts: new Map([...reg.prompts.keys()].map((id, i) => [id, `${text} number ${i}`])), tasks: reg.tasks.map((t, i) => ({ ...t, promptDigest: sha256(`${text} number ${i}`) })) };
  const r = reportTrials(setup({ reg: same, second: true }).input);
  assert.ok(codes(row(r.candidates[0]!, 'routine').reasons).includes('repeated-task'));
  assert.ok(r.comparisons.every((x) => x.verdict === 'blocked'));
});

test('incomplete input refuses the report instead of throwing', () => {
  const s = setup(), c = s.input.campaign;
  for (const x of [null, {}, { ...s.input, runs: [null] }, { ...s.input, runs: [{ runId: 'x' }] }, { ...s.input, campaign: null }, { ...s.input, campaign: { ...c, policy: null } }, { ...s.input, campaign: { ...c, candidates: [{ id: 'one', kind: 'vision', plan: { model: { digest: sha256('m') } } }] } }]) assert.equal(reportTrials(x as unknown as TrialInput).status, 'refused');
});

test('candidates must share everything but the model', () => {
  const s = setup({ second: true }), c = s.input.campaign, [a, b] = c.candidates as [typeof c.candidates[0], typeof c.candidates[0]];
  assert.deepEqual(validateCampaign(c), []);
  for (const over of [{ seed: 8 }, { attempts: 3 }, { promptProfile: sha256('kinder') }, { runtime: { ...b!.plan.runtime, version: '2.0.0' } }, { taskOrder: [...b!.plan.taskOrder].reverse() }])
    assert.deepEqual(codes(validateCampaign({ ...c, candidates: [a, { ...b, plan: { ...b!.plan, ...over } }] })), ['unequal-conditions'], Object.keys(over)[0]);
});

test('a run with a changed budget or model file, or the wrong arm, is blocked but its results are kept', () => {
  const s = setup(), r = s.input.runs[0]!, edited = (run: object) => ({ ...s.input, runs: [{ ...r, input: { ...r.input, run: { ...r.input.run, ...run } } }] });
  const wider = r.input.run.results.map((x) => ({ ...x, budgets: { ...x.budgets, maxOutputTokens: 9999 } }));
  for (const [run, code] of [[{ results: wider }, 'budget-changed'], [{ model: { ...r.input.run.model, quantization: 'q4' } }, 'pin-changed'], [{ producedBy: 'independent-scorer' }, 'self-scored']] as const) {
    const c = only(edited(run));
    assert.ok(c.classes.every((x) => x.status === 'blocked' && codes(x.reasons).includes(code) && x.assigned === 20), code);
    assert.equal(c.allThresholdsMet, false);
  }
  // Results that cannot be read at all are blocked too, not shown as unmeasured.
  const broken = only(edited({ results: 'none' }));
  assert.ok(broken.classes.every((x) => x.status === 'blocked' && x.reasons.length > 0));
});

test('leaked answers, invented evidence and public tasks never meet a threshold', () => {
  const s = setup(), r = s.input.runs[0]!, use = (input: object) => only({ ...s.input, runs: [{ ...r, input: { ...r.input, ...input } }] });
  const answer = r.input.vault.answers[0]!.expected as { answer: string };
  const leaked = row(use({ visible: [...r.input.visible, { where: 'notes', text: `see ${answer.answer}` }] }), 'routine');
  assert.deepEqual([leaked.status, leaked.counts.contaminated], ['blocked', 1]);
  const mock = use({ run: { ...r.input.run, evidenceClass: 'synthetic' } });
  assert.deepEqual([mock.evidenceClass, mock.allThresholdsMet], ['synthetic', false]);
  assert.ok(mock.classes.every((x) => codes(x.reasons).includes('synthetic-evidence')));
  const unadmitted = setup({ plan: { model: { id: 'invented', digest: sha256('m'), quantization: 'q8', generation: null } } });
  assert.ok(only(unadmitted.input).classes.every((x) => codes(x.reasons).includes('model-not-admitted')));
});

test('timeouts, refusals and false acceptance stay visible', () => {
  const c = only(setup({ edit: () => (r, t) => {
    if (t.id === 'routine-1') return { ...r, response: { status: 'timeout', output: '' } };
    if (t.id === 'routine-2') return { ...r, response: { status: 'refused', output: 'no-evidence' } };
    if (t.id === 'routine-3') return { ...wrong(r), selfAccepted: true };
    if (t.id === 'routine-4') return { ...r, usage: { ...r.usage, wallMs: 5000 } };
    return r;
  } }).input), x = row(c, 'routine');
  assert.deepEqual([x.assigned, x.passes, x.counts.timeout, x.unnecessaryRefusals, x.falseAcceptances], [20, 16, 2, 1, 1]);
  assert.equal(x.failures['timeout: over-wall-budget'], 1);
  assert.equal(Object.values(x.failures).reduce((a, b) => a + b, 0), 4);
  assert.equal(c.areas.find((a) => a.area === 'retrieval')!.passes, 16);
});

test('an area never adds work classes together', () => {
  const c = only(setup({ edit: () => failFirst('ci', 10) }).input), scored = c.classes.filter((x) => x.assigned);
  assert.equal(new Set(c.areas.map((a) => `${a.area} ${a.taskClass}`)).size, c.areas.length);
  // Some area holds more than one class, and each keeps its own result there.
  assert.ok(c.areas.some((a) => c.areas.some((b) => b !== a && b.area === a.area && b.rate !== a.rate)));
  for (const x of scored) assert.deepEqual(c.areas.filter((a) => a.taskClass === x.taskClass).reduce((n, a) => [n[0]! + a.passes, n[1]! + a.assigned], [0, 0]), [x.passes, x.assigned], x.taskClass);
});

test('classes of other sizes and rates each keep their own denominator, interval and run', () => {
  // 40 routine, 20 ci and 3 security tasks.
  const all = privateTasks(40, ['routine', 'ci', 'security']), size: Record<string, number> = { routine: 40, ci: 20, security: 3 }, keep = all.tasks.filter((t) => Number(t.id.split('-').at(-1)) <= size[t.taskClass]!), ids = new Set(keep.map((t) => t.id));
  const reg = { tasks: keep, prompts: new Map([...all.prompts].filter(([id]) => ids.has(id))), vault: { ...all.vault, answers: all.vault.answers.filter((a) => ids.has(a.taskId)) } };
  const c = only(setup({ reg, edit: () => (r, t) => failFirst('ci', 10)(failFirst('routine', 4)(r, t), t) }).input);
  assert.deepEqual(c.areas.map((a) => [a.taskClass, a.passes, a.assigned]).sort(), [['ci', 10, 20], ['routine', 36, 40], ['security', 3, 3]]);
  for (const a of c.areas) assert.deepEqual(a.wilson, wilson(a.passes, a.assigned, PRODUCT_POLICY.z));
  assert.deepEqual([c.split, c.classes.filter((x) => x.assigned).length], ['sealed', 3]);
  assert.deepEqual(reportProblems(reportTrials(setup({ reg }).input)), []);
});

test('missing attempts, abstentions and timeouts stay in the denominator of their own class and area', () => {
  const s = setup({ edit: () => (r, t) => (t.id === 'routine-1' ? { ...r, response: { status: 'timeout', output: '' } } : t.id === 'routine-2' ? { ...r, response: { status: 'refused', output: 'no-evidence' } } : r) }), one = s.input.runs[0]!;
  // Nobody reported an attempt for ci-1.
  const runs = [{ ...one, input: { ...one.input, run: { ...one.input.run, results: one.input.run.results.filter((r) => r.taskId !== 'ci-1') } } }];
  const c = only({ ...s.input, runs }), area = (k: TaskClass) => c.areas.filter((a) => a.taskClass === k);
  assert.deepEqual(area('routine').map((a) => [a.passes, a.assigned, a.counts.timeout, a.unnecessaryRefusals]), [[18, 20, 1, 1]]);
  assert.deepEqual(area('ci').map((a) => [a.passes, a.assigned]), [[19, 20]]);
  assert.notEqual(row(c, 'ci').status, 'thresholds-met');
  assert.deepEqual(area('numerical').map((a) => [a.passes, a.assigned]), [[20, 20]]);
});

test('an area shows the same run as its class, also when each class was weakest in another run', () => {
  const s = setup({ edit: () => failFirst('routine', 6) }), b = s.benches[0]!, starts = [...s.input.starts, { runId: 'again', candidateId: 'one', arm: 'baseline' as const }];
  const c = only({ ...s.input, starts, runs: [...s.input.runs, record(b, 'again', 'baseline', failFirst('ci', 3))] });
  assert.deepEqual([row(c, 'routine').runId, row(c, 'routine').passes, row(c, 'ci').runId, row(c, 'ci').passes], ['one-baseline', 14, 'again', 17]);
  for (const x of c.classes) assert.equal(c.areas.filter((a) => a.taskClass === x.taskClass).reduce((n, a) => n + a.passes, 0), x.passes, x.taskClass);
});

test('arms keep their own rows, and public tasks are never shown as held-out ones', () => {
  const r = reportTrials(setup({ arms: ['baseline', 'retrieval'], edit: (id) => (id.endsWith('retrieval') ? (x) => x : failFirst('ci', 10)) }).input);
  assert.deepEqual(r.candidates.map((c) => [c.arm, row(c, 'ci').passes, c.areas.find((a) => a.taskClass === 'ci')!.passes]), [['baseline', 10, 10], ['retrieval', 20, 20]]);
  assert.deepEqual(reportProblems(r), []);
});

test('human decisions are compared with the scorer without changing the score', () => {
  const s = setup({ edit: () => failFirst('routine', 1) }), r = s.input.runs[0]!, review = (reviewer: string, decisions: Record<string, 'acceptable' | 'unacceptable'>) => row(only({ ...s.input, runs: [{ ...r, humanReview: { reviewer, decisions } }] }), 'routine');
  const x = review('person', { 'routine-1': 'acceptable', 'routine-2': 'acceptable', 'routine-3': 'unacceptable', 'ci-1': 'acceptable' });
  assert.deepEqual([x.disagreements, x.passes], [{ of: 3, differs: 2 }, 19]);
  assert.ok(codes(review('mock-producer', { 'routine-1': 'acceptable' }).reasons).includes('self-review'));
  assert.ok(codes(review('person', { nothing: 'acceptable' }).reasons).includes('human-review'));
});

test('paired comparisons use the same tasks, and a near tie names no winner', () => {
  const s = setup({ arms: ['baseline', 'retrieval', 'tools'], second: true, edit: (id) => (id === 'one-baseline' ? failFirst('routine', 12) : id === 'one-tools' ? failFirst('numerical', 1) : (r) => r) }), r = reportTrials(s.input);
  const find = (k: string, a: string, b: string) => r.comparisons.find((c) => c.taskClass === k && `${c.a.candidateId}-${c.a.arm}` === a && `${c.b.candidateId}-${c.b.arm}` === b)!;
  const clear = find('routine', 'one-baseline', 'one-retrieval');
  assert.deepEqual([clear.both, clear.onlyA, clear.onlyB, clear.neither, clear.verdict], [8, 0, 12, 0, 'b-higher']);
  near(clear.difference!, -0.6, 1e-12);
  assert.equal(find('numerical', 'one-baseline', 'one-tools').verdict, 'no-clear-difference');
  assert.equal(find('routine', 'one-baseline', 'two-baseline').verdict, 'b-higher');
  // Different model and different arm at once would say nothing about either.
  assert.equal(find('routine', 'one-baseline', 'two-tools'), undefined);
  assert.equal(r.comparisons.length, 7 * 9);
  // The same cells as the shared arm comparison.
  const runs = s.input.runs.filter((x) => x.runId.startsWith('one')), theirs = compareArms(s.benches[0]!.plan, runs.map((x) => scoreArm(x.input))).byClass.find((x) => x.arm === 'retrieval' && x.stratum === 'routine')!.paired;
  assert.deepEqual(theirs, { both: 8, onlyBaseline: 0, onlyArm: 12, neither: 0 });
  const few = reportTrials(setup({ reg: privateTasks(5), second: true, edit: (id) => (id === 'one-baseline' ? wrong : (x) => x) }).input);
  assert.ok(few.comparisons.every((c) => c.verdict === 'too-few-trials'));
  const mixed = { ...s.input, runs: s.input.runs.map((x) => (x.runId === 'one-tools' ? { ...x, input: { ...x.input, run: { ...x.input.run, evidenceClass: 'synthetic' as const } } } : x)) };
  assert.equal(reportTrials(mixed).comparisons.find((c) => c.b.arm === 'tools' && c.b.candidateId === 'one')!.verdict, 'blocked');
});

test('reports repeat exactly, and nothing real has been measured', () => {
  const s = setup();
  assert.equal(digest(reportTrials(s.input)), digest(reportTrials(structuredClone(s.input))));
  const now = currentTrials();
  assert.ok(now.status === 'blocked' && !now.qualified && now.candidates.every((c) => c.status === 'not-measured' && c.needs.length));
});

test('paired views keep counts but withhold verdicts without intervention authority', () => {
  const { input } = setup({ arms: ['baseline', 'tools'], policy: PRODUCT_POLICY });
  const result = reportTrials(input);
  assert.ok(result.comparisons.length > 0);
  assert.ok(result.comparisons.every((row) => row.n > 0 && row.verdict === 'blocked'));
});

test('exceeding the intervention limit blocks only the affected paired class', () => {
  const { input } = setup({ arms: ['baseline', 'tools'] });
  const first = input.runs[0]!, recordedBy = first.interventions!.recordedBy;
  const counts = { ...first.interventions!.counts, 'numerical-1': 1, 'numerical-2': 1, 'numerical-3': 1 };
  const results = reportTrials({ ...input, runs: [{ ...first, interventions: { recordedBy, counts } }, ...input.runs.slice(1)] }).comparisons;
  assert.equal(results.find((row) => row.taskClass === 'numerical')?.verdict, 'blocked');
  assert.equal(results.find((row) => row.taskClass === 'routine')?.verdict, 'no-clear-difference');
});
