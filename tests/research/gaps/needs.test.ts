import assert from 'node:assert/strict';
import test from 'node:test';
import { FINDINGS, sortFindings, type Finding } from '../../../src/research/gaps/needs.ts';
import { buildQueue, type Verified } from '../../../src/research/gaps/queue.ts';
import { seal } from '../../../src/research/gaps/sealed.ts';
import { hex, input, signal } from './helpers.ts';

const finding = (n: number, over: Partial<Finding> = {}): Finding => {
  const { source: _a, deficit: _b, issue: _c, ...facts } = signal(n);
  return { ...facts, kind: 'no-admitted-source', issue: 10, answerWasThere: null, ...over };
};
const rules = input([]);
const queue = (list: readonly Finding[], over = {}) => buildQueue(input(sortFindings(list, rules).signals, over));

test('a bad search is work for an engineer, and an answer that is not there is a gap', () => {
  const s = sortFindings([finding(1, { kind: 'retrieval-miss', answerWasThere: true }), finding(2, { kind: 'retrieval-miss', answerWasThere: false }), finding(3, { kind: 'retrieval-miss' }), finding(4, { kind: 'missing-tool' })], rules);
  assert.deepEqual(s.engineering.map((e) => [e.kind, e.receipt]), [['retrieval-miss', hex('receipt 1')], ['missing-tool', hex('receipt 4')]]);
  assert.deepEqual(s.signals.map((x) => [x.source, x.deficit, x.receipt]), [['no-source-found', 'no-primary-source', hex('receipt 2')]]);
  assert.deepEqual(s.unclear, [{ issue: 10, receipt: hex('receipt 3') }]);
});

test('a defect goes to an engineer, doubt is looked into first, and replaced knowledge asks for nothing', () => {
  const s = sortFindings([finding(1, { kind: 'engineering-defect' }), finding(2, { kind: 'uncertain-evidence' }), finding(3, { kind: 'superseded-knowledge', replacedBy: hex('newer') }), finding(4, { kind: 'superseded-knowledge' }), finding(5, { kind: 'superseded-knowledge', replacedBy: hex('receipt 5') })], rules);
  assert.deepEqual([s.signals, s.engineering.map((e) => e.receipt), s.superseded], [[], [hex('receipt 1')], [{ issue: 10, receipt: hex('receipt 3'), by: hex('newer') }]]);
  assert.deepEqual(s.unclear.map((u) => u.receipt), [2, 4, 5].map((n) => hex(`receipt ${n}`)));
});

test('every other finding reaches the queue with its issue, and two of them make one request', () => {
  for (const kind of FINDINGS.filter((k) => k !== 'retrieval-miss' && !['missing-tool', 'engineering-defect', 'uncertain-evidence', 'superseded-knowledge'].includes(k))) {
    const q = queue([finding(1, { kind, issue: 34 }), finding(2, { kind, issue: 8 })]);
    assert.equal(q.drafts.length, 1, `${kind} ${JSON.stringify(q.excluded)}`);
    assert.deepEqual(q.drafts[0]?.issues, [8, 34]);
  }
});

test('nothing is asked that reviewed material answers, until that material falls', () => {
  const list = [finding(1), finding(2)], { mechanism, domain, deficit } = queue(list).drafts[0] as { mechanism: string; domain: string; deficit: Verified['deficit'] };
  const known = (usable: boolean): Verified => ({ mechanism, domain, deficit, id: 'm_1', usable, at: 1_000 });
  assert.deepEqual([queue(list, { verified: [known(true)] }).drafts.length, queue(list, { verified: [known(true)] }).excluded], [0, { 'already-verified': 2 }]);
  assert.equal(queue(list, { verified: [known(false)] }).drafts.length, 1);
  assert.deepEqual(queue(list, { verified: [{ ...known(true), at: 0 }] }).drafts.map((d) => d.recurred), [true], 'it failed again after the material was there');
  assert.equal(queue(list, { verified: [{ ...known(true), at: list[0]?.observedAt }] }).drafts[0]?.occurrences, 1, 'one failure after the answer is enough');
  assert.equal(queue(list, { verified: [{ ...known(true), at: 10_001 }] }).drafts.length, 1, 'an answer from the future');
  assert.equal(queue(list, { verified: [{ ...known(true), domain: 'elsewhere' }] }).drafts.length, 1);
});

test('no finding of any kind gets past the rules of the queue, and only counts are left', () => {
  const other = 'f'.repeat(40), denied = { ...finding(1).rights, retrieval: 'denied' } as const;
  for (const kind of FINDINGS) for (const [over, reason] of [
    [{ task: 'held-out' }, 'holdout-task'], [{ verifiedBy: 'runner' }, 'not-verified'], [{ project: 'client-x' }, 'private-context'], [{ rights: denied }, 'rights-missing'],
    [{ issue: 0 }, 'malformed'], [{ pull: undefined as never }, 'malformed'], [{ rights: undefined as never }, 'malformed'], [{ productSha: other }, 'other-product-commit'], [{ pull: { number: 7, head: other } }, 'stale-pull-request'], [{ mechanism: '42.7-kn' }, 'leaked-answer'],
  ] as const) assert.deepEqual(sortFindings([finding(1, { kind, ...over })], rules), { signals: [], engineering: [], unclear: [], superseded: [], excluded: { [reason]: 1 } }, `${kind} ${reason}`);
  assert.deepEqual(queue([finding(1)]).excluded, { 'seen-once': 1 });
});

test('different questions are not merged, and one answer does not close the other', () => {
  assert.deepEqual(queue([finding(1, { kind: 'missing-benchmark' }), finding(2, { kind: 'model-limit' })]).excluded, { 'seen-once': 2 });
  assert.deepEqual(queue([finding(1), finding(2, { kind: 'unresolved-decision' })]).excluded, { 'seen-once': 2 });
});

test('a finding is told once, and an issue number can leak too', () => {
  assert.deepEqual(sortFindings([finding(1, { kind: 'missing-tool' }), finding(1, { kind: 'missing-tool' })], rules), { signals: [], engineering: [{ issue: 10, kind: 'missing-tool', mechanism: 'unit-loss', receipt: hex('receipt 1') }], unclear: [], superseded: [], excluded: { duplicate: 1 } });
  assert.deepEqual(sortFindings([finding(1, { issue: 3048 })], { ...rules, sealed: seal([], ['3048']) }).excluded, { 'leaked-answer': 1 });
});
