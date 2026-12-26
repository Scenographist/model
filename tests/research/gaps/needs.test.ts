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

test('a finding that may not be told, or that says less, never hides the one that counts', () => {
  const wrong = [{ productSha: 'f'.repeat(40) }, { verifiedBy: 'runner' }, { kind: 'retrieval-miss', answerWasThere: null }] as const, right = { kind: 'retrieval-miss', answerWasThere: false } as const;
  for (const over of wrong) for (const list of [[finding(1, { ...right, ...over }), finding(1, right)], [finding(1, right), finding(1, { ...right, ...over })]]) assert.equal(sortFindings(list, rules).signals.length, 1, JSON.stringify(over));
  const named = finding(1, { kind: 'superseded-knowledge', replacedBy: hex('newer') });
  assert.equal(sortFindings([finding(1, { kind: 'superseded-knowledge' }), named], rules).superseded.length, 1);
});

test('one failure that holds up two issues names both and counts once', () => {
  const list = [finding(1, { issue: 8 }), finding(1, { issue: 34 }), finding(2, { issue: 34 })];
  for (const order of [list, [...list].reverse()]) assert.deepEqual(queue(order).drafts.map((d) => [d.issues, d.occurrences]), [[[8, 34], 2]]);
});

test('a failure dated in the future asks for nothing', () => {
  const observedAt = rules.now + 1;
  assert.deepEqual(sortFindings([finding(1, { severity: 'critical', observedAt })], rules).excluded, { malformed: 1 });
  assert.deepEqual(buildQueue(input([signal(1, { severity: 'critical', observedAt })])).excluded, { malformed: 1 });
});

test('a correction or an answer that leads nowhere closes nothing', () => {
  const list = [finding(1), finding(2)], { mechanism, domain, deficit } = queue(list).drafts[0]!, gap = { mechanism, domain, deficit };
  assert.equal(queue(list, { corrections: [{ ...gap, receipt: '', productSha: rules.productSha, at: 1_000 }] }).drafts.length, 1);
  assert.equal(queue(list, { verified: [{ ...gap, id: ' ', usable: true, at: 1_000 }] }).drafts.length, 1);
});

test('one receipt can show two gaps', () => {
  const both = queue([finding(1, { severity: 'critical' }), finding(1, { severity: 'critical', kind: 'unresolved-decision' })]);
  assert.deepEqual([both.drafts.map((d) => d.deficit).sort(), both.excluded], [['decision-open', 'no-primary-source'], {}]);
});

test('the finished request is checked for sealed answers, whoever or whatever spells them', () => {
  assert.deepEqual(queue([finding(1, { severity: 'critical', producer: '42.7-kn' })]).excluded, { 'leaked-answer': 1 });
  const said = (n: number, edition: string) => finding(n, { kind: 'conflicting-evidence' as never, standard: { name: '42.7', edition } });
  const q = buildQueue(input([1, 2].map((n) => ({ ...signal(n), standard: said(n, n === 1 ? 'kn' : 'lbf').standard }))));
  assert.deepEqual([q.drafts, q.excluded], [[], { 'leaked-answer': 2 }]);
});

test('a request that no issue waits for is not made, and a broken item stops no other', () => {
  const { issue: _, ...alone } = signal(1, { severity: 'critical' });
  assert.deepEqual(buildQueue(input([alone])).excluded, { 'no-issue': 1 });
  const broken = [null, { ...signal(3), rights: null }, { ...signal(4), observedAt: NaN }, { ...signal(5), issue: undefined }] as never[];
  const q = buildQueue(input([...broken, signal(1), signal(2)]));
  assert.deepEqual([q.drafts.length, q.excluded], [1, { malformed: 4 }]);
  assert.deepEqual(sortFindings([null, { ...finding(1), rights: null }] as never[], rules).excluded, { malformed: 2 });
  assert.throws(() => buildQueue(input([signal(1)], { mechanisms: [{ ...input([]).mechanisms[0]!, expertise: ' ' }] })), { code: 'mechanism-incomplete' });
});

test('a short sealed answer does not stop requests that only count or grade alike', () => {
  for (const answer of ['2', '40', 'medium', 'draft', 'granted']) assert.equal(buildQueue(input([signal(1), signal(2)], { sealed: seal([], [answer]) })).drafts.length, 1, answer);
  assert.deepEqual(sortFindings([finding(1, { kind: 'missing-tool', observedAt: rules.now + 1 })], rules).excluded, { malformed: 1 });
});
