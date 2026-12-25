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

/** Rules with another version than the evaluated one. The record stays as it is, and only the other rules have to repeat it. */
const CHANGED = RULES.filter((r) => !manifest.rules.includes(`${r.id}@${r.version}`)).map((r) => r.id as string);

test('every rule of an evaluated version gives the recorded answers again', async () => {
  const now = await outcomes(), found = JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> };
  const kept = (lines: readonly string[]): string[] => lines.filter((l) => !CHANGED.includes(l.split('|')[2]!));
  assert.deepEqual(Object.fromEntries(Object.entries(now).flatMap(([id, o]) => ('lines' in o ? [[id, kept(o.lines)]] : []))), Object.fromEntries(Object.entries(found.asWritten).map(([id, l]) => [id, kept(l)])));
  assert.deepEqual(Object.fromEntries(Object.entries(now).flatMap(([id, o]) => ('notRun' in o ? [[id, o.notRun]] : []))), record.asWritten.notRun);
  const measured = JSON.parse(JSON.stringify(measure(now, labels))) as object;
  if (!CHANGED.length) assert.deepEqual(measured, record.measured);
  // The cases are no longer unseen, so what a newer version gives here is a check and no score.
  assert.ok(CHANGED.length < RULES.length, 'no rule has the evaluated version any more: this record needs a successor');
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
