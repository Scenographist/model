import assert from 'node:assert/strict';
import test from 'node:test';
import { RULE_IDS, RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { findingsOfAll, score } from './evaluate.ts';
import { CASES, FOUND_V1, LABELS, setup, worldOf } from './support.ts';

test('the corpus has the size that #62 asks for, and covers every rule in both directions', () => {
  const { labels } = LABELS.get('author')!;
  assert.deepEqual(Object.keys(labels), CASES.map((c) => c.id));
  assert.ok(CASES.length >= 100 && Object.values(labels).filter((l) => !l.length).length >= 40);
  assert.equal(new Set(CASES.map((c) => JSON.stringify(c.change))).size, CASES.length);
  const seen = (cls: string): Set<string> => new Set(Object.values(labels).flat().filter((l) => l[0] === cls).map((l) => l[2]!));
  for (const cls of ['deviation', 'missing-evidence']) assert.deepEqual([...seen(cls)].sort(), [...RULE_IDS].sort(), cls);
  assert.deepEqual(RULES.map((r) => r.id), RULE_IDS);
});

/**
 * Labels made for version 1 of the rules, with their score. The labels, the
 * findings of that version and the score stay as they are. Later rules are not
 * scored against them: whoever changed the rules had seen them by then.
 */
const VERSION_1: Readonly<Record<string, object>> = {
  'session-6': { cases: 145, cleanCases: 43, truePositives: 64, falsePositives: 16, falseNegatives: 18, recall: 0.7805, criticalExpected: 26, criticalFound: 20, cleanCasesWithADeviation: 0, falsePositiveRate: 0 },
};
for (const [name, missed] of Object.entries(VERSION_1)) {
  test(`the labels of "${name}" were NOT met by version 1, and the record says so`, () => {
    const { by: _by, differing, ...counts } = score(LABELS.get(name)!, new Map(Object.entries(FOUND_V1.findings)));
    assert.deepEqual([counts, differing.length], [missed, 30]);
  });
}

for (const [name, labels] of [...LABELS].filter(([n]) => !Object.hasOwn(VERSION_1, n))) {
  test(`against the labels of "${name}": every critical deviation, 95% recall, 5% false positives`, async () => {
    const s = score(labels, await findingsOfAll());
    assert.equal(s.criticalFound, s.criticalExpected);
    assert.ok(s.criticalExpected > 0 && s.recall >= 0.95 && s.falsePositiveRate <= 0.05, JSON.stringify(s));
    // The author's labels say what the rules are meant to do, so any difference is a defect in one of them.
    if (name === 'author') assert.deepEqual(s.differing, []);
  });
}

test('the score counts what it says', () => {
  const labels = { by: 'test', labels: { a: [['deviation', 'critical', 'r', 't'], ['deviation', 'high', 'r', 'u']], b: [], c: [], d: [['missing-evidence', 'not-rated', 'r', 't']] } };
  const s = score(labels, new Map([['a', ['deviation|low|r|t']], ['b', ['deviation|high|r|x', 'deviation|high|r|y']], ['c', []], ['d', ['deviation|high|r|t']]]));
  const { differing, ...counts } = s;
  assert.deepEqual(counts, { by: 'test', cases: 4, cleanCases: 2, truePositives: 1, falsePositives: 3, falseNegatives: 1, recall: 0.5, criticalExpected: 1, criticalFound: 1, cleanCasesWithADeviation: 1, falsePositiveRate: 0.5 });
  assert.deepEqual(differing.map((d) => d.id), ['a', 'b', 'd']);
  assert.throws(() => score({ by: 'x', labels: {} }, new Map([['a', []]])), /no label for a/);
});

test('one case gives the same findings twice', async () => {
  const run = async () => { const s = setup(worldOf(CASES[1]!.change)); return s.assess(); };
  assert.deepEqual(await run(), await run());
});
