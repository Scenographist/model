import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assignSplits, candidateDigest, digest, distinctTasks, insideGit, judge, lineageGroups, qualificationBlockers, register, scoreArm, sha256, SMOKE_CANARY, smokeDrafts, validateExpected, verifySplits, type Expected, type ScoreInput, type SideEvidence, type TaskManifest } from '../../../src/evaluation/contracts/index.ts';
import { bench, codes, input, refusedWith, run } from './helpers.ts';

// Each case here was once accepted, or crashed. All were found by a separate review.
const b = bench(), good = run(b, 'baseline');
const scored = (over: Partial<ScoreInput>, arm = good): string[] => { const s = scoreArm(input(b, arm, over)); assert.equal(s.comparable, false); return codes(s.problems); };

test('a leak check needs the text it claims to have searched', () => {
  assert.equal(scoreArm(input(b, good)).comparable, true);
  assert.deepEqual(scored({ visible: [] }), ['prompt-not-supplied']);
  assert.deepEqual(scored({ visible: b.visible.map((v) => (v.where.startsWith('prompt:') ? { ...v, text: 'another prompt' } : v)) }), ['prompt-not-supplied']);
  assert.deepEqual(scored({ visible: [...b.visible, { where: 'corpus:extra', text: 'x' }] }, run(b, 'retrieval')), ['corpus-changed']);
  const s = scoreArm(input(b, good, { visible: b.visible.filter((v) => !v.where.startsWith('file:')) }));
  assert.ok(s.scopeUnchecked.length > 0 && codes(qualificationBlockers(s, b.plan, b.reg.tasks)).includes('scope-not-checked'));
});

test('an edited split lock is refused when scoring', () => {
  assert.ok(scored({ lock: { ...b.lock, seed: 'other' } }).includes('splits-changed'));
  const zero = { ...b.lock, tasksDigest: '0'.repeat(64) }, c = bench();
  c.lock = zero;
  c.plan = { ...c.plan, splitsDigest: sha256('x') };
  assert.ok(codes(scoreArm(input(c, run(c, 'baseline'))).problems).includes('splits-changed'));
  assert.ok(scored({ registered: b.reg.tasks.slice(1) }).includes('unregistered-task'));
});

test('a holdout needs an opening for this candidate and no other', () => {
  const s = { ...scoreArm(input(b, good)), split: 'holdout' as const }, me = candidateDigest(b.plan), open = (candidate: string) => b.reg.tasks.map((t) => ({ taskId: t.id, candidateDigest: candidate, openedBy: 'custodian' }));
  const found = (o: ReturnType<typeof open>) => codes(qualificationBlockers(s, b.plan, b.reg.tasks, [], o)).filter((x) => x.startsWith('holdout'));
  assert.deepEqual([found([]), found(open(me)), found([...open(me), ...open(sha256('earlier'))])], [['holdout-opening-not-recorded'], [], ['holdout-spent']]);
});

test('unreadable results are reported, not thrown', () => {
  const results = (edit: (r: (typeof good.results)[0]) => unknown) => ({ run: { ...good, results: good.results.map((r, i) => (i ? r : edit(r))) } }) as unknown as Partial<ScoreInput>;
  for (const over of [results(() => null), results((r) => ({ ...r, response: { status: 'completed', output: 5 } })), results((r) => ({ ...r, usage: null })), { vault: { ...b.reg.vault, canary: null } }, { vault: null }, { visible: null }, { visible: [null] }, { run: null }]) assert.ok(scored(over as unknown as Partial<ScoreInput>).length > 0);
  for (const response of [null, {}, { status: 'completed' }]) assert.ok(scored({ vault: { ...b.reg.vault, answers: b.reg.vault.answers.map((a) => ({ ...a, negativeControl: { response, side: null } })) } } as unknown as Partial<ScoreInput>).includes('negative-control'));
  assert.deepEqual(codes(validateExpected({ kind: 'geometric-invariant', invariants: [null] }, 'x')), ['expected']);
});

test('a blank answer is no answer, and a decimal bound is inside its interval', () => {
  assert.deepEqual(codes(validateExpected({ kind: 'exact', answer: ' ' }, 'x')), ['expected']);
  const at = (value: number, tolerance: number, output: string) => judge({ kind: 'numeric-interval', value, tolerance, unit: 'm' }, { status: 'completed', output }).outcome;
  assert.deepEqual([at(1, 0.1, '1.1 m'), at(0.9, 0.01, '0.91 m'), at(1, 0.1, '1.1000001 m'), at(0, 0, '1e-15 m')], ['pass', 'pass', 'fail', 'fail']);
});

test('a path is judged by where it would be created', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'inside-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'repo/.git'), { recursive: true });
  symlinkSync(join(root, 'repo'), join(root, 'out'));
  assert.deepEqual([insideGit(join(root, 'out/new/deep')), insideGit(join(root, 'elsewhere/new'))], [true, false]);
});

test('two spellings of one commit or issue are one origin', () => {
  const t = b.reg.tasks[0]!, make = (id: string, l: Partial<TaskManifest['lineage']>): TaskManifest => ({ ...t, id, promptDigest: sha256(id), lineage: { sourceFamily: id, issue: null, patches: [], variantOf: null, ...l } });
  const n = (...l: Partial<TaskManifest['lineage']>[]) => { const ts = l.map((x, i) => make(`t${i}`, x)); return [lineageGroups(ts).length, distinctTasks(ts).length]; };
  const full = 'abcdef0123456789abcdef0123456789abcdef01';
  assert.deepEqual(n({ patches: [full] }, { patches: [full.slice(0, 9)] }), [1, 1]);
  assert.deepEqual(n({ issue: 'owner/repo#612' }, { issue: '#612' }), [1, 1]);
  assert.deepEqual(n({ issue: 'owner/repo#612' }, { issue: 'https://github.com/owner/repo/issues/612' }), [1, 1]);
  assert.deepEqual(n({ issue: 'owner/repo#612' }, { issue: 'owner/other#612' }), [2, 2]);
  assert.deepEqual(n({ sourceFamily: 'same' }, { sourceFamily: 'same' }), [1, 2]);
});

test('a producer cannot supply the human decision or the image metric on its own output', () => {
  const [one, two] = smokeDrafts(), draft = (d: typeof one, expected: Expected, side: SideEvidence) => ({ ...d!, outcomeType: expected.kind as 'perceptual', answer: { ...d!.answer, expected, negativeControl: { response: { status: 'completed' as const, output: '' }, side } } });
  const c = bench({}, register([
    draft(one, { kind: 'human-decision', decision: 'accept' }, { kind: 'human-decision', decision: 'reject', recordedBy: 'curator' }),
    draft(two, { kind: 'perceptual', metric: 'ssim', comparator: '>=', threshold: 0.98 }, { kind: 'perceptual', metric: 'ssim', value: 0.1, recordedBy: 'curator' }),
  ], 'evaluation-custodian', SMOKE_CANARY));
  const by = (who: unknown) => scoreArm(input(c, run(c, 'baseline'), { side: { [one!.id]: { kind: 'human-decision', decision: 'accept', recordedBy: who }, [two!.id]: { kind: 'perceptual', metric: 'ssim', value: 0.99, recordedBy: 'curator' } } as Record<string, SideEvidence> }));
  const fair = by('curator'), own = by('mock-producer'), nobody = by(undefined);
  assert.deepEqual([fair.comparable, fair.counts.pass, fair.sideRecordedBy], [true, 2, { [one!.id]: 'curator', [two!.id]: 'curator' }]);
  assert.deepEqual([own.comparable, codes(own.problems), own.tasks.map((t) => t.outcome)], [false, ['self-recorded-evidence'], ['blocked', 'pass']]);
  assert.deepEqual([codes(nobody.problems), nobody.tasks[0]!.outcome], [['side-evidence'], 'blocked']);
});

test('two variants of a prompt cannot sit in different splits unseen', () => {
  // Same question, other number, and nothing in the lineage that links them.
  const drafts = ['0.9 m', '1.2 m'].map((w, i) => ({ ...smokeDrafts()[5]!, id: `door-${i}`, visibility: 'private' as const, prompt: `Give the clear width of the only door in the north wall when its leaf is ${w} wide.`, lineage: { sourceFamily: `scene-${i}`, issue: null, patches: [], variantOf: null }, answer: { ...smokeDrafts()[5]!.answer, salt: sha256(`s${i}`) } }));
  const { tasks, prompts } = register(drafts, 'evaluation-custodian', SMOKE_CANARY), split = (lock: ReturnType<typeof assignSplits>) => new Set(Object.values(lock.assignment)).size;
  const blind = assignSplits(tasks, 's'), seen = assignSplits(tasks, 's', { prompts });
  assert.deepEqual([split(blind), blind.promptsChecked, split(seen), seen.promptsChecked, seen.duplicates.length], [2, false, 1, true, 1]);
  // The lock itself remembers the pair, so moving one member is noticed without the prompts.
  assert.deepEqual(codes(verifySplits(tasks, { ...seen, assignment: blind.assignment })), ['lineage-crosses-split']);
  assert.throws(() => assignSplits(tasks, 's', { prompts: new Map([...prompts].slice(1)) }), refusedWith('prompt-not-supplied'));
  assert.throws(() => assignSplits(tasks, 's', { prompts, previous: blind }), refusedWith('lineage-crosses-split'));
  // A split made blind can be scored, but it qualifies nothing.
  const lock = { ...b.lock, promptsChecked: false }, plan = { ...b.plan, splitsDigest: digest(lock) }, c = { ...b, lock, plan }, s = scoreArm(input(c, run(c, 'baseline')));
  assert.equal(s.comparable, true); assert.ok(codes(qualificationBlockers(s, plan, b.reg.tasks)).includes('variants-not-checked'));
});

test('a score is judged with its own plan and tasks only', () => {
  const s = scoreArm(input(b, good)), found = codes(qualificationBlockers(s, { ...b.plan, seed: 8 }, []));
  assert.ok(found.includes('plan-mismatch') && found.includes('tasks-changed'));
});
