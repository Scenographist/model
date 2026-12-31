import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CAUSES, CHEAPER, decide, studyDigest, type Attempt, type Blocker, type Evidence, type Input, type Study } from '../../../src/evaluation/adaptation/decision.ts';
import { sha256 } from '../../../src/research/canonical.ts';
import type { TaskResult } from '../../../src/research/gaps/answer.ts';
import { git, requireCommit } from '../../../src/product/git.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';

const hex = sha256, ALWAYS: Blocker = 'training-denied-by-admission-v1';
// "fixture: false" here is a test value. No real evidence exists.
const evidence = (label: string, over: Partial<Evidence> = {}): Evidence => ({ receipt: hex(label), fixture: false, producer: 'runner', verifiedBy: 'scorer', admitted: true, evaluationRight: 'granted', withdrawn: false, ...over });
const TASKS = ['t1', 't2', 't3', 't4'];
const results = (candidate: (task: string) => boolean = () => false): TaskResult[] => [...TASKS.map((task) => ({ task, safety: false, baseline: false, candidate: candidate(task) })), { task: 's1', safety: true, baseline: true, candidate: true }];
const attempt = (intervention: Attempt['intervention'], over: Partial<Attempt> = {}): Attempt => ({ intervention, cause: 'reasoning', baseline: hex('baseline'), family: 'fresh', results: results(), measuredAt: 20, evidence: evidence(intervention), ...over });
const study: Study = { sources: [{ digest: hex('source'), training: 'granted', withdrawn: false }], trainingFamilies: ['train-a'], evaluationFamilies: ['eval-a'], licenses: { model: { digest: hex('model terms'), training: 'granted', reviewedBy: 'counsel' }, runtime: { digest: hex('runtime terms'), training: 'granted', reviewedBy: 'counsel' } }, leakageAudit: { author: 'proposer', by: 'auditor', receipt: hex('audit') },
  compute: { hours: 4, cost: 0 }, rollback: hex('before') };
const owner = (s: Study | null = study): Input['owner'] => ({ approval: s && { by: 'owner', receipt: hex('approval'), study: studyDigest(s) }, thresholds: { minTasks: 5, minGain: 0.2, maxRegressions: 0, maxCost: 10, declaredAt: 10 } });
/** Everything in place, and no cheaper option helped. The strongest possible case. */
const input = (over: Partial<Input> = {}): Input => ({ now: 30, baseline: hex('baseline'), baselineUses: ['retrieval', 'deterministic-tools'], seenFamilies: ['old'], residuals: TASKS.map((task) => ({ task, cause: 'reasoning', evidence: evidence(task) })), attempts: CHEAPER.reasoning.map((i) => attempt(i)), study, owner: owner(), ...over });
const extra = (over: Partial<Input>): Blocker[] => { const d = decide(input(over)); assert.equal(d.decision, 'no-go'); assert.ok(d.blockers.includes(ALWAYS)); return d.blockers.filter((b) => b !== ALWAYS); };

test('the strongest case is still no-go while the product denies training', () => {
  const d = decide(input());
  assert.deepEqual([d.decision, d.blockers], ['no-go', [ALWAYS]]);
  assert.deepEqual(d.table.map((r) => [r.intervention, r.recommendation, r.residuals, r.covered, r.gain]), [['deterministic-tool', 'does-not-help', 4, 4, 0], ['prompt-or-tool-policy', 'does-not-help', 4, 4, 0]]);
});

test('nothing at all is no-go, with every missing thing named', () => {
  assert.deepEqual(extra({ residuals: [], attempts: [], study: null, owner: { approval: null, thresholds: null } }), ['no-residual-errors', 'no-study', 'owner-approval-missing', 'owner-thresholds-missing']);
});

test('fixtures, unverified rights and dependent, unadmitted or withdrawn evidence never count', () => {
  for (const [over, blocker] of [[{ fixture: true }, 'fixture-evidence'], [{ evaluationRight: 'unverified' }, 'evaluation-right-unverified'], [{ evaluationRight: 'denied' }, 'evaluation-right-unverified'], [{ admitted: false }, 'evidence-not-admitted'],
    [{ verifiedBy: null }, 'evidence-not-independent'], [{ verifiedBy: 'runner' }, 'evidence-not-independent'], [{ receipt: '' }, 'evidence-not-independent'], [{ withdrawn: true }, 'evidence-withdrawn']] as const) {
    assert.deepEqual(extra({ residuals: TASKS.map((task) => ({ task, cause: 'reasoning', evidence: evidence(task, over) })) }), [blocker, 'no-residual-errors'].sort(), blocker);
    const d = decide(input({ attempts: CHEAPER.reasoning.map((i) => attempt(i, { evidence: evidence(i, over) })) }));
    assert.deepEqual(d.blockers, ['cheaper-option-untried', blocker, ALWAYS].sort());
    assert.ok(d.table.every((r) => r.recommendation === 'no-verified-evidence' && r.evidence.length === 0));
  }
});

test('a cheaper option must be tried on the same cases first, for every kind of error', () => {
  assert.deepEqual(extra({ attempts: [] }), ['cheaper-option-untried']);
  const partly = decide(input({ attempts: [attempt('deterministic-tool', { results: results().slice(1) }), attempt('prompt-or-tool-policy')] }));
  assert.deepEqual([partly.table[0]?.recommendation, partly.table[0]?.covered], ['try-first', 3]);
  for (const cause of CAUSES) {
    const d = decide(input({ attempts: [], residuals: [{ task: 't1', cause, evidence: evidence('t1') }] }));
    assert.ok(d.table.length > 0 && d.table.every((r) => r.cause === cause && r.recommendation === 'try-first'));
  }
  // An attempt for another cause says nothing about this one.
  assert.deepEqual(extra({ attempts: CHEAPER.reasoning.map((i) => attempt(i, { cause: 'calibration' })) }), ['cheaper-option-untried']);
});

test('a cheaper option that works is the recommendation', () => {
  const d = decide(input({ attempts: [attempt('deterministic-tool', { results: results((t) => t !== 't4') }), attempt('prompt-or-tool-policy')] }));
  assert.deepEqual([d.table[0]?.recommendation, d.table[0]?.gain, d.blockers], ['offer-for-admission', 0.6, ['cheaper-option-works', ALWAYS]]);
});

test('an option that loses a safety case is unsafe, whatever it gains', () => {
  const lost = results(() => true).map((r) => (r.safety ? { ...r, candidate: false } : r));
  const d = decide(input({ attempts: [attempt('deterministic-tool', { results: lost }), attempt('deterministic-tool', { results: results(() => true) }), attempt('prompt-or-tool-policy')] }));
  assert.equal(d.table[0]?.recommendation, 'unsafe');
  assert.ok(d.blockers.includes('safety-degraded') && !d.blockers.includes('cheaper-option-works'));
});

test('a benefit without owner thresholds, on seen tasks or against another baseline is not measured', () => {
  assert.deepEqual(extra({ owner: { ...owner(), thresholds: null } }), ['benefit-not-measured', 'owner-thresholds-missing']);
  assert.deepEqual(extra({ attempts: CHEAPER.reasoning.map((i) => attempt(i, { family: 'old' })) }), ['benefit-not-measured', 'evaluation-family-leaked']);
  assert.deepEqual(extra({ attempts: CHEAPER.reasoning.map((i) => attempt(i, { baseline: hex('newer') })) }), ['baseline-changed', 'cheaper-option-untried']);
});

test('a study is blocked by any gap in rights, separation, limits or rollback', () => {
  for (const [over, blocker] of [
    [{ sources: [] }, 'training-right-missing'], [{ sources: [...study.sources, { digest: hex('b'), training: 'unverified', withdrawn: false }] }, 'training-right-missing'], [{ sources: [{ digest: hex('b'), training: 'denied', withdrawn: false }] }, 'training-right-missing'],
    [{ sources: [{ digest: hex('b'), training: 'granted', withdrawn: true }] }, 'source-withdrawn'], [{ trainingFamilies: ['train-a', 'eval-a'] }, 'evaluation-family-leaked'], [{ evaluationFamilies: ['old'] }, 'evaluation-family-leaked'], [{ evaluationFamilies: [] }, 'evaluation-family-leaked'],
    [{ compute: null }, 'compute-not-bounded'], [{ compute: { hours: 0, cost: 0 } }, 'compute-not-bounded'], [{ rollback: null }, 'no-rollback'], [{ compute: { hours: 4, cost: 11 } }, 'compute-over-limit'],
    [{ licenses: { ...study.licenses, runtime: null } }, 'license-not-reviewed'], [{ licenses: { ...study.licenses, model: { ...study.licenses.model, training: 'unverified' } } }, 'license-not-reviewed'], [{ licenses: { ...study.licenses, model: { ...study.licenses.model, reviewedBy: null } } }, 'license-not-reviewed'],
    [{ leakageAudit: null }, 'leakage-not-audited'], [{ leakageAudit: { author: 'proposer', by: 'proposer', receipt: hex('audit') } }, 'leakage-not-audited'],
  ] as const) { const s = { ...study, ...over } as Study; assert.deepEqual(extra({ study: s, owner: owner(s) }), [blocker]); }
});

test('the baseline must already use retrieval and tools, and the limits must be older than every result', () => {
  for (const baselineUses of [[], ['retrieval'], ['deterministic-tools']]) assert.deepEqual(extra({ baselineUses }), ['baseline-too-weak']);
  const late = owner(), thresholds = { ...late.thresholds!, declaredAt: 20 };
  assert.deepEqual(extra({ owner: { ...late, thresholds } }), ['thresholds-not-predeclared']);
  assert.deepEqual(extra({ attempts: [attempt('deterministic-tool', { measuredAt: 5 }), attempt('prompt-or-tool-policy')] }), ['thresholds-not-predeclared']);
});

test('an endless compute limit is refused as an input', () => {
  assert.throws(() => decide(input({ study: { ...study, compute: { hours: Infinity, cost: 0 } } })), { code: 'adaptation-input-malformed' });
});

test('an approval covers only the study it names', () => {
  assert.deepEqual(extra({ study: { ...study, compute: { hours: 5, cost: 0 } } }), ['owner-approval-missing']);
  for (const approval of [null, { by: 'owner', receipt: 'agreed in chat', study: studyDigest(study) }]) assert.deepEqual(extra({ owner: { ...owner(), approval } }), ['owner-approval-missing']);
});

test('every recommendation rests on receipts from the input', () => {
  const known = new Set([...TASKS, ...CHEAPER.reasoning].map(hex));
  for (const over of [{}, { attempts: [] }, { attempts: [attempt('deterministic-tool', { results: results(() => true) })] }]) {
    const { table } = decide(input(over));
    assert.ok(table.every((r) => r.evidence.length > 0 && r.evidence.every((e) => known.has(e))));
  }
  assert.notEqual(decide(input()).input, decide(input({ seenFamilies: [] })).input);
});

test('the module can not write, start or send anything', () => {
  const dir = join(import.meta.dirname, '../../../src/evaluation/adaptation');
  for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /from ['"]node:|\bfetch\(|import\(|process\./);
});

test('the pinned product still denies training as a constant', (t) => {
  const repo = process.env['SCENO_PRODUCT_PATH'];
  if (!repo) return t.skip('set SCENO_PRODUCT_PATH to a clone that holds the pinned commit');
  requireCommit(repo, PRODUCT_SHA);
  const schema = JSON.parse(git(repo, ['show', `${PRODUCT_SHA}:schemas/intelligence/admission.v1.schema.json`]).stdout.toString());
  assert.match(JSON.stringify(schema), /"training":\{"const":"denied"\}/);
});

test('evidence of the wrong shape is refused, never read as nothing wrong', () => {
  const refused = (over: unknown): void => assert.throws(() => decide(over as Input), { code: 'adaptation-input-malformed' }, JSON.stringify(over)?.slice(0, 80));
  const t = owner().thresholds!, withStudy = (over: object): object => { const s = { ...study, ...over } as Study; return { study: s, owner: owner(s) }; };
  for (const over of [
    { residuals: [{ task: 't1', cause: 'other', evidence: evidence('t1') }], attempts: [] }, { residuals: null }, { residuals: [{ task: 't1', cause: 'reasoning', evidence: null }] }, { baselineUses: 'no retrieval, no deterministic-tools' }, { baseline: '' },
    ...[null, false, [], '5', -1].map((declaredAt) => ({ owner: { ...owner(), thresholds: { ...t, declaredAt } } })), { owner: { ...owner(), thresholds: { ...t, maxCost: null } } }, { owner: { ...owner(), approval: { ...owner().approval!, by: '' } } },
    { attempts: [attempt('deterministic-tool', { measuredAt: 9e15 })] }, { now: 9 },
    withStudy({ compute: { hours: true, cost: null } }), withStudy({ evaluationFamilies: [''] }), withStudy({ evaluationFamilies: ['Train-A '] }), withStudy({ leakageAudit: { author: '', by: 'x', receipt: hex('audit') } }), withStudy({ leakageAudit: { by: 'x', receipt: hex('audit') } }),
    withStudy({ sources: null }), withStudy({ licenses: null }), withStudy({ licenses: { ...study.licenses, model: { ...study.licenses.model, reviewedBy: true } } }),
  ]) refused({ ...input(), ...over });
  refused(null); refused({});
});

test('a gap that the baseline already closes is none, and a family that was looked at is not unseen', () => {
  assert.deepEqual(extra({ attempts: CHEAPER.reasoning.map((i) => attempt(i, { results: results(() => true).map((r) => ({ ...r, baseline: true })) })) }), ['residual-already-solved']);
  for (const over of [{ evaluationFamilies: ['fresh'] }, { trainingFamilies: [] }]) { const s = { ...study, ...over } as Study; assert.deepEqual(extra({ study: s, owner: owner(s) }), ['evaluation-family-leaked']); }
});

test('unrelated successes cannot produce a positive recommendation for an unchanged residual cohort', () => {
  const unrelated = [{ task: 'other-a', safety: false, baseline: false, candidate: true }, { task: 'other-b', safety: false, baseline: false, candidate: true }];
  const d = decide(input({ attempts: [attempt('deterministic-tool', { results: [...results(), ...unrelated] }), attempt('prompt-or-tool-policy')] }));
  assert.deepEqual([d.decision, d.table[0]?.recommendation, d.table[0]?.gain], ['no-go', 'does-not-help', 0]);
  assert.ok(!d.blockers.includes('cheaper-option-works'));
});

test('duplicate residual rows cannot inflate coverage and unrelated safety losses still block', () => {
  const repeated = [results()[0]!, results()[0]!, results()[0]!];
  const d = decide(input({ attempts: [attempt('deterministic-tool', { results: repeated }), attempt('prompt-or-tool-policy')] }));
  assert.equal(d.table[0]?.covered, 1);
  const failedControl = results().map((r) => r.safety ? { ...r, candidate: false } : r);
  const unsafe = decide(input({ attempts: [attempt('deterministic-tool', { results: failedControl }), attempt('prompt-or-tool-policy')] }));
  assert.ok(unsafe.blockers.includes('safety-degraded'));
});
