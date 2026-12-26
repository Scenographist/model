// Recorded evaluations: the files are unchanged, and the score follows from them. The score is counted again here, by other code.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';

const ROOT = new URL('../../../../contracts/cloudflare/verification/scorecard/evaluations/', import.meta.url);
type Lines = Record<string, string[]>;
type Label = string[];
interface Record_ { id: string; independentReviewer: string | null; spent: boolean; judgesDisagree?: string[]; digests: Record<string, string>; asWritten: { score: Record<string, number>; notRun: Record<string, string> }; afterRepairs: Record_['asWritten'] }

function count(labels: Record<string, Label[]>, found: Lines) {
  const n = { cases: 0, cleanCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0, criticalExpected: 0, criticalFound: 0, cleanCasesWithADeviation: 0 };
  for (const [id, lines] of Object.entries(found)) {
    const want = labels[id]!.filter((l) => l[0] === 'deviation'), got = lines.filter((l) => l.startsWith('deviation|')).map((l) => l.split('|').slice(2).join('|'));
    const hit = want.filter((l) => got.includes(l.slice(2).join('|'))), critical = (l: Label): boolean => l[1] === 'critical';
    n.cases += 1; n.truePositives += hit.length; n.falseNegatives += want.length - hit.length; n.falsePositives += got.length - hit.length;
    n.criticalExpected += want.filter(critical).length; n.criticalFound += hit.filter(critical).length;
    if (!labels[id]!.length) { n.cleanCases += 1; if (got.length) n.cleanCasesWithADeviation += 1; }
  }
  return n;
}

for (const name of readdirSync(ROOT)) {
  test(`evaluation ${name}: files unchanged, score counted again`, () => {
    const text = (file: string): string => readFileSync(new URL(`${name}/${file}.json`, ROOT), 'utf8'), record = JSON.parse(text('record')) as Record_;
    for (const [file, digest] of Object.entries(record.digests)) assert.equal(sha256(text(file)), digest, file);
    const cases = JSON.parse(text('cases')) as { id: string }[], { labels } = JSON.parse(text('labels')) as { labels: Record<string, Label[]> };
    const repairs = JSON.parse(text('repairs')) as Record<string, { labels: Label[] }>, found = JSON.parse(text('found')) as { asWritten: Lines; afterRepairs: Lines };
    const fixed = Object.fromEntries(Object.entries(labels).map(([id, l]) => [id, repairs[id]?.labels ?? l]));
    const second = { ...found.asWritten, ...found.afterRepairs };
    for (const [part, want, got] of [[record.asWritten, labels, found.asWritten], [record.afterRepairs, fixed, second]] as const) {
      const { recall, falsePositiveRate: _rate, ...counts } = part.score, mine = count(want, got);
      assert.deepEqual(counts, mine);
      assert.equal(recall, Math.round((mine.truePositives / (mine.truePositives + mine.falseNegatives)) * 1e4) / 1e4);
      // Nothing is dropped in silence.
      assert.deepEqual([...Object.keys(got), ...Object.keys(part.notRun)].sort(), cases.map((c) => c.id).sort());
    }
    // A repair may change a name, never whether something is wrong or how bad it is.
    for (const [id, r] of Object.entries(repairs)) assert.deepEqual(r.labels.map((l) => l.slice(0, 3)), labels[id]!.map((l) => l.slice(0, 3)), id);
    assert.ok(record.spent && record.independentReviewer === null);
    // A second judge has answered every case too.
    if (record.digests['labels-second']) {
      const second = (JSON.parse(text('labels-second')) as { labels: Record<string, Label[]> }).labels, lines = (l: Label[]): string => l.map((x) => x.join('|')).sort().join('\n');
      assert.deepEqual(Object.keys(second).sort(), Object.keys(labels).sort());
      // Where the judges disagree, the record names the case.
      assert.deepEqual(Object.keys(labels).filter((id) => lines(labels[id]!) !== lines(second[id]!)), record.judgesDisagree ?? []);
    }
  });
}
