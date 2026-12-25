// The fourth evaluation on record: frozen before its first run, and run again here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { file, measure, type Outcomes, outcomes } from './evaluation.ts';

interface Manifest { digests: Record<string, string>; rules: string[]; people: number; independentReviewer: null; what: string }
const manifest = JSON.parse(file('manifest.json')) as Manifest, record = JSON.parse(file('record.json')) as { manifest: string; measured: object; asWritten: { notRun: Record<string, string> } };
const { labels } = JSON.parse(file('labels.json')) as { labels: Record<string, string[][]> };

test('the cases and labels are the frozen ones, and the record does not call them independent', () => {
  assert.equal(sha256(file('manifest.json')), record.manifest);
  for (const [name, digest] of Object.entries(manifest.digests)) assert.equal(sha256(file(name === 'instructions' ? 'instructions.md' : `${name}.json`)), digest, name);
  assert.deepEqual([manifest.people, manifest.independentReviewer], [0, null]);
  assert.match(manifest.what, /not independent holdout evidence/);
});

test('the rules still give the recorded answers and numbers, as long as they are the evaluated versions', async (t) => {
  if (RULES.map((r) => `${r.id}@${r.version}`).join() !== manifest.rules.join()) { t.diagnostic('A rule has a newer version. This record is history, and the new version has no score yet.'); return; }
  const now = await outcomes(), found = JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> };
  assert.deepEqual(Object.fromEntries(Object.entries(now).flatMap(([id, o]) => ('lines' in o ? [[id, o.lines]] : []))), found.asWritten);
  assert.deepEqual(Object.fromEntries(Object.entries(now).flatMap(([id, o]) => ('notRun' in o ? [[id, o.notRun]] : []))), record.asWritten.notRun);
  assert.deepEqual(JSON.parse(JSON.stringify(measure(now, labels))), record.measured);
});

test('the measures count what they say', () => {
  const o = (lines: string[], more: object = {}) => ({ lines, evidence: { checked: 1, wrong: [] }, leaks: 0, ...more });
  const all: Outcomes = { a: o(['deviation|low|r|t'], { evidence: { checked: 1, wrong: ['a'] } }), b: o(['deviation|high|r|x']), c: o([]), d: { notRun: 'refused' }, e: o([], { leaks: 2 }) };
  const m = measure(all, { a: [['deviation', 'critical', 'r', 't'], ['deviation', 'high', 'r', 'u']], b: [], c: [], d: [['deviation', 'critical', 'r', 't']], e: [['missing-evidence', 'not-rated', 'r', 't']] });
  assert.deepEqual(m, {
    cases: { answered: 4, refused: 1, clean: 2 }, answered: { precision: 0.5, recall: 0.5, criticalRecall: 1, falsePositiveRate: 0.5 }, strict: { recall: 0.3333, criticalRecall: 0.5 },
    severityDiffers: 1, unknown: { expected: 1, saidTheSame: 0, saidMore: 0, passedInstead: 1 }, evidence: { checked: 4, wrong: 1 }, isolationViolations: 2, byRule: { r: { expected: 2, found: 1, wrong: 1 } },
  });
});
