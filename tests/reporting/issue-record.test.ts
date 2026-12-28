// The record of all issues and the pages written from it (#1). Every fault is put in on purpose and has to be named.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { criterionState, matrix, packets, problems, Record_, stateOf, type IssueItem, type IssueRecord } from '../../scripts/issue-record.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), item = (over: Partial<IssueItem> = {}): IssueItem => ({ number: 5, name: 'A thing', session: '01', criteria: [{ text: 'It works.', state: 'pull' }], source: 'src/x/', tests: ['tests/x.test.ts', 'ml/tests/test_x.py', 'native/crates/sceno-x/tests/x.rs'], onMain: null, pulls: [9], agentReview: 'None.', personReview: null, blocker: null, note: '', ...over });
const record = (items: IssueItem[] = [item()], over: Partial<IssueRecord> = {}, checks: 'passed' | 'failed' | 'waiting' = 'waiting', state: 'open' | 'closed' = 'open'): IssueRecord => Record_.parse({
  schema: 'scenographist-model.issue-record/v1', export: { at: '2026-01-02T03:04:05Z', main: A, issues: [{ number: 5, title: 'x', state }, { number: 1, title: 'e', state: 'open' }], pulls: [{ number: 9, title: 'Do | it', head: B, base: 'main', branch: 'b', checks }] },
  tested: { main: { commit: A, product: A, result: 'All pass.', failing: [] }, stack: { commit: B, verdict: 'complete', text: 'All pass.', heads: [{ pull: 9, head: B }] } }, stages: '-', items, epics: [{ number: 1, name: 'E', children: [5], own: '-' }], outside: [], owner: [], ...over,
});
const codes = (r: IssueRecord) => problems(r).map((p) => `${p.code} ${p.issue}`);
const main = { onMain: 'abc', pulls: [], criteria: [{ text: 'It works.', state: 'main' as const }] };

test('each fault gets its code, and a record without one gets none', () => {
  const r = record();
  assert.deepEqual(codes(r), []);
  assert.deepEqual(codes(record([])), ['ISSUE_MISSING 5', 'ISSUE_MISSING 5']);
  assert.deepEqual(codes(record([item(), item()])), ['ISSUE_TWICE 5']);
  assert.deepEqual(codes(record([item(), item({ number: 6 })])), ['ISSUE_UNKNOWN 6']);
  assert.deepEqual(codes(record([item()], {}, 'waiting', 'closed')), ['CLOSED_TOO_EARLY 5', 'REVIEW_MISSING 5']);
  assert.deepEqual(codes(record([item({ ...main, closedWith: 'by a merge' })], {}, 'waiting', 'closed')), []);
  assert.deepEqual(codes(record([item({ ...main, closedWith: 'by a merge' })])), ['CLOSED_WITH_WRONG 5']);
  assert.deepEqual(codes(record([item({ criteria: [{ text: 'x', state: 'partly' }] })])), ['BLOCKER_MISSING 5']);
  assert.deepEqual(codes(record([item({ blocker: { kind: 'owner', text: 'x' } })])), ['BLOCKER_WITHOUT_CRITERION 5']);
  assert.deepEqual(codes(record([item({ pulls: [] })])), ['PULL_MISSING 5']);
  assert.deepEqual(codes(record([item({ pulls: [8] })])), ['PULL_NOT_OPEN 5']);
  assert.deepEqual(codes(record([item({ ...main, onMain: null })])), ['COMMIT_MISSING 5']);
  assert.deepEqual(codes({ ...r, tested: { ...r.tested, stack: { ...r.tested.stack, heads: [{ pull: 9, head: A }] } } }), ['STALE_HEAD 5']);
  assert.deepEqual(codes({ ...r, tested: { ...r.tested, stack: { ...r.tested.stack, heads: [] } } }), ['HEAD_NOT_TESTED 5']);
  assert.deepEqual(codes({ ...r, tested: { ...r.tested, main: { ...r.tested.main, commit: B } } }), ['RESULT_OF_ANOTHER_COMMIT 0']);
});

test('the state follows from criteria, checks and review, and not from the number of pull requests', () => {
  const s = (i: Partial<IssueItem>, checks?: 'passed' | 'failed', closed?: 'closed') => { const r = record([item(i)], {}, checks, closed); return stateOf(r.items[0]!, r); }, open = [{ text: 'x', state: 'waits' as const }];
  assert.equal(s({}), 'Awaiting integration');
  assert.equal(s({ personReview: 'u' }, 'passed'), 'Awaiting integration', 'nobody but the owner merges');
  assert.equal(s(main), 'Implemented but unreviewed');
  assert.equal(s({ ...main, personReview: 'u' }), 'Implemented and tested');
  assert.equal(s({ personReview: 'u' }, 'failed'), 'CI failing');
  assert.equal(s({ criteria: [{ text: 'x', state: 'missing' }], blocker: { kind: 'owner', text: 'x' } }, 'failed'), 'Implementation incomplete');
  for (const [kind, state] of [['owner', 'Blocked by owner decision'], ['rights', 'Blocked by rights'], ['hardware', 'Blocked by hardware or artifacts'], ['external', 'Blocked by people or a service']] as const) assert.equal(s({ criteria: open, blocker: { kind, text: 'x' } }), state);
  assert.equal(s({ ...main, personReview: 'u' }, undefined, 'closed'), 'Completed and independently verified');
  assert.equal(s({ ...main, closedWith: 'by a merge' }, undefined, 'closed'), 'Implemented but unreviewed', 'a merge closes an issue and verifies nothing');
});

test('each criterion has a state of its own, and a review by an agent moves none', () => {
  const all = (i: Partial<IssueItem>, state?: 'closed') => { const r = record([item({ criteria: (['main', 'pull', 'partly', 'waits', 'missing'] as const).map((s) => ({ text: s, state: s })), onMain: 'abc', agentReview: 'All good.', blocker: { kind: 'rights', text: 'x' }, ...i })], {}, 'passed', state); return r.items[0]!.criteria.map((c) => criterionState(c, r.items[0]!, r)); };
  assert.deepEqual(all({}), ['Implemented but unreviewed', 'Awaiting integration', 'Blocked by rights', 'Blocked by rights', 'Implementation incomplete']);
  assert.equal(all({ personReview: 'u' })[0], 'Implemented and tested');
  assert.equal(all({ personReview: 'u' }, 'closed')[0], 'Completed and independently verified');
});

test('the pages are the same twice, keep their tables, and name a command for each language', () => {
  const r = record();
  assert.equal(matrix(r), matrix(structuredClone(r)));
  assert.match(matrix(r), /\| waiting \| Do \\\| it \|/);
  for (const c of ['node bin/run-tests.mjs tests/x.test.ts', 'cd ml && uv run --locked pytest tests/test_x.py', 'cd native/crates/sceno-x && cargo test --locked']) assert.ok(packets(r).includes(c));
});

test('the record of this repository fits together, and both pages come from it', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'), r = Record_.parse(JSON.parse(read('contracts/program/issues.v1.json')));
  // Branches move on after the run that tested them. The page lists them.
  assert.deepEqual(problems(r).filter((p) => !['STALE_HEAD', 'HEAD_NOT_TESTED'].includes(p.code)), []);
  assert.equal(read('docs/completion-matrix.md'), matrix(r));
  assert.equal(read('docs/closure-packets.md'), packets(r));
});
