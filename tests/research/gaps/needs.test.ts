import assert from 'node:assert/strict';
import test from 'node:test';
import { FINDINGS, sortFindings, type Finding } from '../../../src/research/gaps/needs.ts';
import { buildQueue, type Verified } from '../../../src/research/gaps/queue.ts';
import { hex, input, PIN, signal } from './helpers.ts';

const finding = (n: number, over: Partial<Finding> = {}): Finding => {
  const { source: _a, deficit: _b, productSha: _c, pull: _d, issue: _e, ...facts } = signal(n);
  return { ...facts, kind: 'no-admitted-source', issue: 10, answerWasThere: null, ...over };
};
const queue = (list: readonly Finding[], over = {}) => buildQueue(input(sortFindings(list, PIN).signals, over));

test('a bad search is work for an engineer, and an answer that is not there is a gap', () => {
  const s = sortFindings([finding(1, { kind: 'retrieval-miss', answerWasThere: true }), finding(2, { kind: 'retrieval-miss', answerWasThere: false }), finding(3, { kind: 'retrieval-miss' }), finding(4, { kind: 'missing-tool' })], PIN);
  assert.deepEqual(s.engineering.map((e) => [e.kind, e.receipt]), [['retrieval-miss', hex('receipt 1')], ['missing-tool', hex('receipt 4')]]);
  assert.deepEqual(s.signals.map((x) => [x.source, x.deficit, x.receipt]), [['no-source-found', 'no-primary-source', hex('receipt 2')]]);
  assert.deepEqual(s.unclear, [{ issue: 10, receipt: hex('receipt 3') }]);
});

test('every other finding reaches the queue with its issue, and two of them make one request', () => {
  for (const kind of FINDINGS.filter((k) => k !== 'retrieval-miss' && k !== 'missing-tool')) {
    const q = queue([finding(1, { kind, issue: 34 }), finding(2, { kind, issue: 8 })]);
    assert.equal(q.drafts.length, 1, `${kind} ${JSON.stringify(q.excluded)}`);
    assert.deepEqual(q.drafts[0]?.issues, [8, 34]);
  }
});

test('nothing is asked that reviewed material answers, until that material falls', () => {
  const list = [finding(1), finding(2)], { mechanism, domain, deficit } = queue(list).drafts[0] as { mechanism: string; domain: string; deficit: Verified['deficit'] };
  const known = (usable: boolean): Verified => ({ mechanism, domain, deficit, id: 'm_1', usable });
  assert.deepEqual([queue(list, { verified: [known(true)] }).drafts.length, queue(list, { verified: [known(true)] }).excluded], [0, { 'already-verified': 2 }]);
  assert.equal(queue(list, { verified: [known(false)] }).drafts.length, 1);
  assert.equal(queue(list, { verified: [{ ...known(true), domain: 'elsewhere' }] }).drafts.length, 1);
});

test('the rules of the queue still hold for a finding', () => {
  const pair = (over: Partial<Finding>) => queue([finding(1, over), finding(2, over)]).excluded;
  assert.deepEqual(pair({ verifiedBy: 'runner' }), { 'not-verified': 2 });
  assert.deepEqual(pair({ project: 'client-x' }), { 'private-context': 2 });
  assert.deepEqual(pair({ issue: 0 }), { malformed: 2 });
  assert.deepEqual(queue([finding(1)]).excluded, { 'seen-once': 1 });
});
