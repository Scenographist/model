import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignSplits, digest, qualificationBlockers, scoreArm, sha256, TASK_CLASSES, type TaskClass, type TaskDraft } from '../../../src/evaluation/contracts/index.ts';
import { assessOffer, currentOffer, makeOffer, publicTasks, type Declaration, type HoldoutOffer } from '../../../src/evaluation/holdout/index.ts';
import { regressionCases } from '../../../src/evaluation/regression/index.ts';
import { bench, codes, input, run } from '../contracts/helpers.ts';

const FAMILY = { routine: 'repository-navigation', 'isolated-feature': 'software-engineering', ci: 'ci', numerical: 'geometry', 'cross-file': 'interoperability', security: 'security', provenance: 'rights' } as const satisfies Record<TaskClass, TaskDraft['family']>;
const letters = (s: string): string => sha256(s).replace(/[0-9]/g, (d) => 'ghijklmnop'[Number(d)]!);
// Invented people and tasks. They show how the check works and are no holdout.
const draft = (taskClass: TaskClass, i: number, over: Partial<TaskDraft> = {}): TaskDraft => {
  const id = `outside-${taskClass}-${i}`;
  return {
    id, family: FAMILY[taskClass], taskClass, difficulty: 'moderate', startSha: 'a'.repeat(40), evidenceScope: ['shared/scene.ts'], allowedTools: ['read_repo'], budgets: { maxOutputTokens: 100, maxWallMs: 1000, maxToolCalls: 5 }, outcomeType: 'exact', visibility: 'private', inputDigest: null,
    prompt: `Invented ${letters(id)} ${letters(`${id} b`)}`, lineage: { sourceFamily: id, issue: null, patches: [], variantOf: null }, oracle: { id: `oracle-${id}`, author: 'outside-author' },
    answer: { revision: 1, salt: sha256(`salt ${id}`), expected: { kind: 'exact', answer: `answer ${letters(`answer ${id}`)}` }, negativeControl: { response: { status: 'completed', output: 'wrong' }, side: null } }, ...over,
  };
};
const PEOPLE = { custodian: 'outside-custodian', scorer: 'outside-scorer', reviewer: 'outside-reviewer' }, SIGNED: Declaration = { by: 'outside-author', on: '2026-12-26', independentlyWritten: true, neverPublished: true };
const INSIDERS = ['builder', 'mock-producer'], few = TASK_CLASSES.flatMap((k) => [1, 2, 3].map((i) => draft(k, i)));
const base = makeOffer(few, PEOPLE, SIGNED, 'test'), assess = (over: Partial<HoldoutOffer> = {}) => assessOffer({ ...base.offer, ...over }, INSIDERS), found = (over: Partial<HoldoutOffer>) => codes(assess(over).problems);

test('today nothing is offered, and the report says who and what is missing', () => {
  const r = currentOffer();
  assert.deepEqual([r.status, r.qualified, r.missing], ['incomplete', false, ['tasks', 'custodian', 'scorer', 'reviewer', 'declaration']]);
  assert.ok(r.classes.every((c) => c.sealed + c.holdout === 0 && c.needed === 20));
});

test('a complete offer is ready for a person, and never more than that', () => {
  const full = assessOffer(makeOffer(TASK_CLASSES.flatMap((k) => Array.from({ length: 50 }, (_, i) => draft(k, i))), PEOPLE, SIGNED, 'test').offer, INSIDERS);
  assert.deepEqual([full.status, full.problems, full.missing, full.qualified], ['ready-for-a-person', [], [], false]);
  assert.ok(full.classes.every((c) => c.sealed === 30 && c.holdout === 20));
});

test('too few tasks and people who have not agreed are named one by one', () => {
  const r = assess({ people: { ...PEOPLE, scorer: null, reviewer: null }, declaration: null });
  assert.equal(r.status, 'incomplete');
  assert.deepEqual(r.problems, []);
  for (const m of ['scorer', 'reviewer', 'declaration', 'security: 18 more sealed', 'security: 19 more holdout']) assert.ok(r.missing.includes(m), m);
});

test('the offer holds no answer, prompt, salt or canary', () => {
  const text = JSON.stringify(base.offer);
  for (const d of few) for (const secret of [d.prompt, d.answer.salt, d.answer.expected.kind === 'exact' ? d.answer.expected.answer : '']) assert.ok(!text.includes(secret));
  assert.ok(!text.includes(base.vault.canary));
});

test('nobody who builds or runs the system may write, keep, score or review', () => {
  for (const role of ['custodian', 'scorer', 'reviewer'] as const) assert.ok(found({ people: { ...PEOPLE, [role]: 'builder' } }).includes('not-independent'), role);
  assert.ok(codes(assessOffer(makeOffer([draft('ci', 1, { oracle: { id: 'o', author: 'evaluation-session' } })], PEOPLE, null, 'x').offer, INSIDERS).problems).includes('not-independent'), 'the author of the public set');
  assert.deepEqual(found({ people: { ...PEOPLE, reviewer: 'outside-author' } }), ['self-review']);
  assert.deepEqual(found({ people: { ...PEOPLE, custodian: 'another' } }), ['custodian']);
  assert.deepEqual(found({ declaration: { ...SIGNED, neverPublished: false } }), ['not-independent']);
  assert.deepEqual(found({ declaration: { ...SIGNED, by: 'someone' } }), ['declaration']);
  assert.deepEqual(codes(assessOffer(base.offer, []).problems), ['insiders']);
});

test('changed manifests, copied commitments, a moved split and extra fields are refused', () => {
  const { tasks, lock } = base.offer, [a, b] = tasks as [typeof tasks[0], typeof tasks[0]];
  assert.ok(found({ tasks: tasks.slice(1) }).includes('public-set-not-covered'));
  assert.ok(found({ tasks: [{ ...a, oracle: { ...a.oracle, commitment: b.oracle.commitment } }, ...tasks.slice(1)] }).includes('commitment-repeated'));
  assert.ok(found({ tasks: [{ ...a, visibility: 'public' }, ...tasks.slice(1)] }).includes('public-task'));
  assert.deepEqual(found({ lock: { ...lock, assignment: { ...lock.assignment, [a.id]: 'development' } } }), ['not-held-out']);
  assert.ok(found({ lock: { ...lock, promptsChecked: false } }).includes('variants-not-checked'));
  assert.equal(assessOffer({ ...base.offer, answers: [] }, INSIDERS).status, 'refused');
  for (const x of [null, [], 'offer', {}]) assert.equal(assessOffer(x, INSIDERS).status, 'refused');
});

test('variants of one task count once', () => {
  const two = [draft('ci', 1), draft('ci', 2, { lineage: { sourceFamily: 'other', issue: null, patches: [], variantOf: 'outside-ci-1' } })];
  const c = assessOffer(makeOffer(two, PEOPLE, SIGNED, 'x').offer, INSIDERS).classes.find((x) => x.taskClass === 'ci')!;
  assert.equal(c.sealed + c.holdout, 1);
});

test('a relative of a public task cannot qualify, even when every answer passes', () => {
  const pub = regressionCases()[0]!.draft, all = publicTasks();
  const relatives: Record<string, Partial<TaskDraft>> = {
    'the same source': { lineage: { sourceFamily: pub.lineage.sourceFamily, issue: null, patches: [], variantOf: null } },
    'a declared variant': { lineage: { sourceFamily: 'x', issue: null, patches: [], variantOf: pub.id } },
    'the same question': { prompt: pub.prompt },
    'the question with another ending': { prompt: `${pub.prompt} Please.` },
  };
  for (const [name, over] of Object.entries(relatives)) {
    const drafts = [draft('routine', 1, over)], made = makeOffer(drafts, PEOPLE, SIGNED, 'x'), r = assessOffer(made.offer, INSIDERS), id = drafts[0]!.id;
    assert.equal(made.offer.lock.assignment[id], 'public-smoke', name);
    assert.deepEqual([r.status, codes(r.problems)], ['refused', ['not-held-out']], name);
    // Calling it sealed by hand does not help.
    const forced = assessOffer({ ...made.offer, lock: { ...made.offer.lock, assignment: { ...made.offer.lock.assignment, [id]: 'sealed' } } }, INSIDERS);
    assert.ok(codes(forced.problems).includes('public-task-sealed'), name);
    // Nor does a lock that leaves the public tasks out.
    const lone = { ...assignSplits(made.offer.tasks, 's', { prompts: made.prompts }), assignment: { [id]: 'sealed' as const } };
    assert.ok(codes(assessOffer({ ...made.offer, lock: lone }, INSIDERS).problems).includes('public-set-not-covered'), name);

    // A perfect measured run on it, scored with the public tasks at hand.
    const lock = { ...made.offer.lock, assignment: { ...made.offer.lock.assignment, [id]: 'sealed' as const } }, reg = { tasks: made.offer.tasks, prompts: made.prompts, vault: made.vault };
    const b = { ...bench({}, reg, 'sealed'), lock }, plan = { ...b.plan, splitsDigest: digest(lock), startSha: drafts[0]!.startSha }, one = { ...b, plan };
    const s = scoreArm({ ...input(one, run(one, 'baseline', undefined, { evidenceClass: 'measured' })), registered: [...made.offer.tasks, ...all.tasks] });
    assert.ok(codes(s.problems).includes('public-task-sealed') && !s.comparable, name);
    assert.ok(codes(qualificationBlockers(s, plan, made.offer.tasks)).includes('not-comparable'), name);
  }
});

test('tasks that share nothing with a public one keep a held-out split', () => {
  assert.deepEqual(assess().problems, []);
  assert.ok(base.offer.tasks.every((t) => ['sealed', 'holdout'].includes(base.offer.lock.assignment[t.id]!)));
});
