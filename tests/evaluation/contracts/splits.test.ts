import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignSplits, findDuplicates, holdoutProblems, lineageGroups, sha256, TASK_FAMILIES, TASK_SCHEMA, validateTask, verifySplits, type TaskFamily, type TaskManifest } from '../../../src/evaluation/contracts/index.ts';
import { codes, refusedWith } from './helpers.ts';

const manifest = (id: string, over: Partial<TaskManifest> = {}): TaskManifest => ({
  schema: TASK_SCHEMA, id, family: 'geometry', taskClass: 'numerical', difficulty: 'moderate', startSha: 'a'.repeat(40), evidenceScope: ['shared'], allowedTools: [],
  budgets: { maxOutputTokens: 1, maxWallMs: 1, maxToolCalls: 0 }, outcomeType: 'exact', visibility: 'private', promptDigest: sha256(id), inputDigest: null,
  lineage: { sourceFamily: id, issue: null, patches: [], variantOf: null },
  oracle: { id: `o-${id}`, revision: 1, custodian: 'custodian', author: 'author', commitment: sha256(`c${id}`), negativeControl: sha256(`n${id}`) }, ...over,
});
const many = (n: number, families: readonly TaskFamily[] = ['geometry']): TaskManifest[] =>
  families.flatMap((family) => Array.from({ length: n }, (_, i) => manifest(`${family}-${String(i).padStart(3, '0')}`, { family, taskClass: family === 'security' ? 'security' : family === 'rights' ? 'provenance' : family === 'ci' ? 'ci' : 'routine' })));

test('every family validates and a fixed-class family cannot take a lower bar', () => {
  for (const t of many(1, TASK_FAMILIES)) assert.deepEqual(validateTask(t), []);
  assert.deepEqual(codes(validateTask(manifest('x', { family: 'security', taskClass: 'routine' }))), ['class-relabelled']);
});

test('manifests are closed and reject unsafe scope, short SHAs and a control equal to the answer', () => {
  assert.deepEqual(codes(validateTask({ ...manifest('x'), answer: 'leak' })), ['unknown-field']);
  assert.deepEqual(codes(validateTask(manifest('x', { startSha: 'abc123' }))), ['start-sha']);
  assert.deepEqual(codes(validateTask(manifest('x', { evidenceScope: ['../secrets'] }))), ['evidence-scope']);
  const o = manifest('x').oracle;
  assert.deepEqual(codes(validateTask(manifest('x', { oracle: { ...o, negativeControl: o.commitment } }))), ['negative-control']);
});

test('assignment ignores input order, follows the seed and meets the shares per family', () => {
  const tasks = many(50, ['geometry', 'audio']);
  const a = assignSplits(tasks, 's1');
  assert.deepEqual(assignSplits([...tasks].reverse(), 's1'), a);
  assert.notDeepEqual(assignSplits(tasks, 's2').assignment, a.assignment);
  for (const f of ['geometry', 'audio']) {
    const n = (s: string) => tasks.filter((t) => t.family === f && a.assignment[t.id] === s).length;
    assert.deepEqual([n('development'), n('sealed'), n('holdout')], [20, 20, 10]);
  }
  assert.deepEqual(verifySplits(tasks, a), []);
});

test('no shared source, issue, patch, input or parent crosses a split, over 40 seeds', () => {
  const tasks = many(24).map((t, i) => manifest(t.id, { lineage: { sourceFamily: `src-${i % 12}`, issue: i % 7 === 0 ? '#416' : null, patches: i % 5 === 0 ? ['ABCDEF'] : [], variantOf: i === 23 ? 'geometry-001' : null }, inputDigest: i === 2 || i === 9 ? sha256('same') : null }));
  for (let s = 0; s < 40; s++) assert.deepEqual(verifySplits(tasks, assignSplits(tasks, `seed-${s}`)), []);
  // Hand-moving one member is caught.
  const lock = assignSplits(tasks, 's'), id = 'geometry-023', now = lock.assignment[id];
  const moved = { ...lock, assignment: { ...lock.assignment, [id]: now === 'sealed' ? 'development' as const : 'sealed' as const } };
  assert.ok(codes(verifySplits(tasks, moved)).includes('lineage-crosses-split'));
});

test('exact, renumbered and reworded prompts are linked; unrelated ones are not', () => {
  const base = 'Measure the clear width of the opening between the entrance hall and the first exhibition room, using the frozen plan, and report it in metres.';
  const d = findDuplicates(new Map([
    ['a', `${base} The minimum is 0.9 m.`], ['b', `  ${base.toUpperCase()} The minimum is 0.9 m `], ['c', `${base} The minimum is 1.25 m.`],
    ['d', `Please ${base} The minimum is 0.9 m. Thanks.`], ['e', 'Which cue fires first after the visitor enters the second room when the sound bed has already looped twice?'],
  ]));
  const kind = (x: string, y: string) => d.find((p) => p.a === x && p.b === y)?.kind;
  assert.equal(kind('a', 'b'), 'exact');
  assert.equal(kind('a', 'c'), 'template');
  assert.equal(kind('a', 'd'), 'near');
  assert.ok(d.every((p) => p.a !== 'e' && p.b !== 'e'));
  const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => manifest(id));
  assert.deepEqual(lineageGroups(tasks, d).map((g) => g.taskIds), [['a', 'b', 'c', 'd'], ['e']]);
  assert.deepEqual(verifySplits(tasks, assignSplits(tasks, 's', { duplicates: d }), d), []);
});

test('one public member makes its whole lineage public', () => {
  const tasks = [manifest('a', { visibility: 'public', lineage: { sourceFamily: 'doorway', issue: null, patches: [], variantOf: null } }), manifest('b', { lineage: { sourceFamily: 'Doorway', issue: null, patches: [], variantOf: null } }), manifest('c')];
  const lock = assignSplits(tasks, 's');
  assert.equal(lock.assignment.a, 'public-smoke');
  assert.equal(lock.assignment.b, 'public-smoke');
  assert.notEqual(lock.assignment.c, 'public-smoke');
});

test('a lock survives added tasks, and a late link or publication is refused, not repaired', () => {
  const tasks = many(10), lock = assignSplits(tasks, 's');
  const grown = [...tasks, ...many(20).slice(10)];
  const next = assignSplits(grown, 's', { previous: lock });
  for (const t of tasks) assert.equal(next.assignment[t.id], lock.assignment[t.id]);
  assert.deepEqual(codes(verifySplits(grown, lock)), ['tasks-changed', 'unassigned-task']);
  const dev = tasks.find((t) => lock.assignment[t.id] === 'development')!, sealed = tasks.find((t) => lock.assignment[t.id] === 'sealed')!;
  assert.throws(() => assignSplits([...tasks, manifest('bridge', { lineage: { sourceFamily: dev.id, issue: null, patches: [], variantOf: sealed.id } })], 's', { previous: lock }), refusedWith('lineage-crosses-split'));
  assert.throws(() => assignSplits(tasks.map((t) => (t.id === sealed.id ? { ...t, visibility: 'public' as const } : t)), 's', { previous: lock }), refusedWith('sealed-case-published'));
});

test('a holdout is spent by the first candidate that opens it', () => {
  const tasks = many(20), lock = assignSplits(tasks, 's'), h = tasks.find((t) => lock.assignment[t.id] === 'holdout')!.id, s = tasks.find((t) => lock.assignment[t.id] === 'sealed')!.id;
  const opened = [{ taskId: h, candidateDigest: sha256('one'), openedBy: 'custodian' }];
  assert.deepEqual(holdoutProblems(lock, opened, sha256('one'), [h]), []);
  assert.deepEqual(codes(holdoutProblems(lock, opened, sha256('two'), [h])), ['holdout-spent']);
  assert.deepEqual(codes(holdoutProblems(lock, [], sha256('one'), [s])), ['not-a-holdout']);
});
