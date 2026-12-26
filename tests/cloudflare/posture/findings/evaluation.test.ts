// The fourth and fifth evaluation on record: frozen before their first run, and run again here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { casesOf, fileOf, measure, type Outcomes, outcomes, sameAs } from './evaluation.ts';
import { CASES } from './support.ts';

const file = fileOf(4), CASES_4 = casesOf(4);

interface Manifest { digests: Record<string, string>; rules: string[]; people: number; independentReviewer: null; what: string }
const manifest = JSON.parse(file('manifest.json')) as Manifest, record = JSON.parse(file('record.json')) as { manifest: string; asWritten: { notRun: Record<string, string> } };
const { labels } = JSON.parse(file('labels.json')) as { labels: Record<string, string[][]> };

test('the cases and labels are the frozen ones, and the record does not call them independent', () => {
  assert.equal(sha256(file('manifest.json')), record.manifest);
  for (const [name, digest] of Object.entries(manifest.digests)) assert.equal(sha256(file(name === 'instructions' ? 'instructions.md' : `${name}.json`)), digest, name);
  assert.deepEqual([manifest.people, manifest.independentReviewer], [0, null]);
  assert.match(manifest.what, /not independent holdout evidence/);
});

test('the cases that repeat an earlier one are counted, and the score without them is known', () => {
  const earlier = new Set([...CASES, ...casesOf(2), ...casesOf(3)].map(sameAs)), found = (JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> }).asWritten;
  const repeated = CASES_4.filter((c) => earlier.has(sameAs(c))), fresh = [...new Map(CASES_4.filter((c) => !earlier.has(sameAs(c))).reverse().map((c) => [sameAs(c), c.id])).values()];
  assert.deepEqual([CASES_4.length, repeated.length, fresh.length], [160, 27, 130]);
  const of = (id: string) => labels[id]!.filter((l) => l[0] === 'deviation'), hit = (id: string) => of(id).filter((l) => (found[id] ?? []).some((f) => f.startsWith('deviation|') && f.split('|').slice(2).join('|') === l.slice(2).join('|')));
  const count = (rows: string[][][], critical = false): number => rows.flat().filter((l) => !critical || l[1] === 'critical').length;
  const [all, seen] = [fresh.map(of), fresh.map(hit)];
  assert.deepEqual([count(seen), count(all), count(seen, true), count(all, true)], [95, 102, 40, 43]);
});

/** Rules with another version than the evaluated one. The record stays as it is, and only the other rules have to repeat it. */
const CHANGED = RULES.filter((r) => !manifest.rules.includes(`${r.id}@${r.version}`)).map((r) => r.id as string);

test('every rule of an evaluated version gives the recorded answers again', async () => {
  const now = await outcomes(CASES_4), found = JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> };
  const kept = (lines: readonly string[]): string[] => lines.filter((l) => !CHANGED.includes(l.split('|')[2]!));
  const refused = Object.keys(record.asWritten.notRun), lines = (id: string): readonly string[] => { const o = now[id]!; return 'lines' in o ? o.lines : [o.notRun]; };
  assert.deepEqual(Object.fromEntries(Object.keys(now).filter((id) => !refused.includes(id)).map((id) => [id, kept(lines(id))])), Object.fromEntries(Object.entries(found.asWritten).map(([id, l]) => [id, kept(l)])));
  // The run on record refused these, because one exception was not valid. Now the exception alone falls away. The record stays.
  const deviations = (all: readonly string[]): string[] => all.filter((l) => l.startsWith('deviation|')).sort();
  assert.deepEqual([refused, refused.map((id) => deviations(lines(id)))], [['set4a-012', 'set4a-015', 'set4b-048', 'set4b-049'], refused.map((id) => deviations(labels[id]!.map((l) => l.join('|'))))]);
  // The cases are no longer unseen, so what a newer version gives here is a check and no score.
  assert.ok(CHANGED.length < RULES.length, 'no rule has the evaluated version any more: this record needs a successor');
});

test('the fifth set is new, unchanged and not called independent, and gives the recorded answers again', async () => {
  const of = fileOf(5), cases = casesOf(5), frozen = JSON.parse(of('manifest.json')) as Manifest, kept = JSON.parse(of('record.json')) as { manifest: string; measured: object };
  assert.equal(sha256(of('manifest.json')), kept.manifest);
  for (const [name, digest] of Object.entries(frozen.digests)) assert.equal(sha256(of(name === 'instructions' ? 'instructions.md' : `${name}.json`)), digest, name);
  assert.deepEqual([frozen.people, frozen.independentReviewer], [0, null]);
  assert.match(frozen.what, /not independent holdout evidence/);
  const earlier = new Set([...CASES, ...casesOf(2), ...casesOf(3), ...casesOf(4)].map(sameAs));
  assert.deepEqual([cases.length, new Set(cases.map(sameAs)).size, cases.filter((c) => earlier.has(sameAs(c))).length], [130, 130, 0]);
  const changed = RULES.filter((r) => !frozen.rules.includes(`${r.id}@${r.version}`)).map((r) => r.id as string), same = (lines: readonly string[]): string[] => lines.filter((l) => !changed.includes(l.split('|')[2]!));
  const now = await outcomes(cases), { asWritten } = JSON.parse(of('found.json')) as { asWritten: Record<string, string[]> };
  assert.deepEqual(Object.fromEntries(Object.entries(now).map(([id, o]) => [id, 'lines' in o ? same(o.lines) : o])), Object.fromEntries(Object.entries(asWritten).map(([id, l]) => [id, same(l)])));
  if (!changed.length) assert.deepEqual(JSON.parse(JSON.stringify(measure(now, (JSON.parse(of('labels.json')) as { labels: Record<string, string[][]> }).labels))), kept.measured);
  assert.ok(changed.length < RULES.length, 'no rule has the evaluated version any more: this record needs a successor');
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
