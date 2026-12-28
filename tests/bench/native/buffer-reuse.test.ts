// The judge of reused geometry (#326): the frozen limits, wrong receipts, and the receipt that is kept.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judge, quantile, type ReuseManifest, type ReuseReceipt, type ReuseResult } from '../../../src/bench/native/buffer-reuse.ts';
import { digestJson } from '../../../src/core/digest.ts';

const folder = new URL('../../../benchmarks/native/', import.meta.url), json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, folder), 'utf8'));
const manifest = json('buffer-reuse.v1.json') as ReuseManifest;
const times = (ms: number): number[] => new Array<number>(20).fill(ms);
const result = (workload: string, change: Partial<ReuseResult> = {}): ReuseResult => ({ workload, ms: { cold: times(6), warm: times(3), incumbent: times(9) }, attempts: 69, wrong: 0, geometryBytes: 100, questionBytes: 0, geometryBytesSentAgain: 0, heldBytes: 100, ...change });
const receipt = (change: Partial<ReuseResult> = {}): ReuseReceipt => ({ manifestSha256: digestJson(manifest), results: manifest.workloads.map((w, i) => result(w.id, i ? {} : change)) });
const missed = (change: Partial<ReuseResult>): readonly string[] => judge(manifest, receipt(change))[0]!.missed;

test('the limits are those that were written before the code', () => {
  assert.equal(digestJson(manifest), '177f61fcce0ba8758bf1fac3857412e3b235b2fb79c6b26309faa9740bc36f52');
  assert.deepEqual(Object.values(manifest.limits).map((l) => l.value), [0, 3, 0, 268435456]);
  assert.deepEqual(manifest.queries, [1, 10, 100]);
});

test('exactly the limit is met, and one step beyond it is not', () => {
  assert.deepEqual(missed({}), []);
  assert.deepEqual(missed({ ms: { cold: times(6), warm: times(3.001), incumbent: times(9) } }), ['3.00 times as fast, the limit is 3']);
  assert.deepEqual(missed({ wrong: 1 }), ['1 of 69 answers are wrong']);
  assert.deepEqual(missed({ geometryBytesSentAgain: 1 }), ['1 bytes of the geometry were sent again']);
  assert.deepEqual([missed({ heldBytes: 268435456 }), missed({ heldBytes: 268435457 })], [[], ['268435457 bytes are held']]);
  // The middle counts, so a few slow questions do not decide, and are still to be seen in the 95th percentile.
  const v = judge(manifest, receipt({ ms: { cold: times(6), warm: [...times(3).slice(2), 50, 50], incumbent: times(9) } }))[0]!;
  assert.deepEqual([v.missed, v.p50.warm, v.p95.warm, v.warmSpeedup, v.coldSpeedup], [[], 3, 50, 3, 1.5]);
});

test('a receipt with other limits, other workloads or no times is refused', () => {
  const good = receipt();
  for (const bad of [{ ...good, manifestSha256: '0'.repeat(64) }, { ...good, results: good.results.slice(1) }, { ...good, results: good.results.toReversed() }, receipt({ ms: { cold: times(1), warm: [], incumbent: times(1) } }), receipt({ ms: { cold: times(1), warm: times(0), incumbent: times(1) } }), receipt({ ms: { cold: times(1), warm: times(Number.NaN), incumbent: times(1) } })]) assert.throws(() => judge(manifest, bad), { code: 'BENCHMARK_MANIFEST' });
});

test('a 95th percentile needs 20 values', () => {
  assert.deepEqual([quantile([], 0.5), quantile(times(1).slice(1), 0.95), quantile(times(1), 0.95), quantile([3, 1, 2], 0.5), quantile([4, 1, 2, 3], 0.5)], [null, null, 1, 2, 2]);
});

test('the kept receipt is judged anew: its verdicts are those of the document', () => {
  const files = readdirSync(new URL('receipts/', folder)).filter((f) => f.endsWith('buffer-reuse.json'));
  assert.equal(files.length, 1);
  const kept = json(`receipts/${files[0]}`) as ReuseReceipt & { clean: boolean; commit: string }, verdicts = judge(manifest, kept), text = readFileSync(new URL('../../docs/native-migration/buffer-reuse.md', folder), 'utf8');
  assert.ok(kept.clean && /^[0-9a-f]{40}$/.test(kept.commit));
  for (const v of verdicts) {
    const row = text.split('\n').find((l) => l.startsWith(`| \`${v.workload}\` |`))!;
    assert.ok(row.includes(`| ${v.warmSpeedup.toFixed(2)} |`) && row.trimEnd().endsWith(v.missed.length ? `not met: ${v.missed.join('; ')} |` : 'met |'), row);
  }
});
