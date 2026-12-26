// The fourth evaluation on record: frozen before its first run, and run again here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { CASES_4, file, measure, type Outcomes, outcomes } from './evaluation.ts';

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
  const canon = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  type Row = { id: string; change: unknown };
  const at = (p: string): Row[] => { const v = JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8')) as Row[] | { cases: Row[] }; return Array.isArray(v) ? v : v.cases; };
  const set = '../../../../contracts/cloudflare/verification/scorecard/evaluations/posture-findings-';
  const earlier = new Set([...at('corpus/cases.json'), ...at(`${set}2/cases.json`), ...at(`${set}3/cases.json`)].map((c) => canon(c.change))), found = (JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> }).asWritten;
  const repeated = CASES_4.filter((c) => earlier.has(canon(c.change))), fresh = [...new Map(CASES_4.filter((c) => !earlier.has(canon(c.change))).reverse().map((c) => [canon(c.change), c.id])).values()];
  assert.deepEqual([CASES_4.length, repeated.length, fresh.length], [160, 27, 130]);
  const of = (id: string) => labels[id]!.filter((l) => l[0] === 'deviation'), hit = (id: string) => of(id).filter((l) => (found[id] ?? []).some((f) => f.startsWith('deviation|') && f.split('|').slice(2).join('|') === l.slice(2).join('|')));
  const count = (rows: string[][][], critical = false): number => rows.flat().filter((l) => !critical || l[1] === 'critical').length;
  const [all, seen] = [fresh.map(of), fresh.map(hit)];
  assert.deepEqual([count(seen), count(all), count(seen, true), count(all, true)], [95, 102, 40, 43]);
});

/** Rules with another version than the evaluated one. The record stays as it is, and only the other rules have to repeat it. */
const CHANGED = RULES.filter((r) => !manifest.rules.includes(`${r.id}@${r.version}`)).map((r) => r.id as string);

test('every rule of an evaluated version gives the recorded answers again', async () => {
  const now = await outcomes(), found = JSON.parse(file('found.json')) as { asWritten: Record<string, string[]> };
  const kept = (lines: readonly string[]): string[] => lines.filter((l) => !CHANGED.includes(l.split('|')[2]!));
  const refused = Object.keys(record.asWritten.notRun), lines = (id: string): readonly string[] => { const o = now[id]!; return 'lines' in o ? o.lines : [o.notRun]; };
  assert.deepEqual(Object.fromEntries(Object.keys(now).filter((id) => !refused.includes(id)).map((id) => [id, kept(lines(id))])), Object.fromEntries(Object.entries(found.asWritten).map(([id, l]) => [id, kept(l)])));
  // The run on record refused these, because one exception was not valid. Now the exception alone falls away. The record stays.
  const deviations = (all: readonly string[]): string[] => all.filter((l) => l.startsWith('deviation|')).sort();
  assert.deepEqual([refused, refused.map((id) => deviations(lines(id)))], [['set4a-012', 'set4a-015', 'set4b-048', 'set4b-049'], refused.map((id) => deviations(labels[id]!.map((l) => l.join('|'))))]);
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
