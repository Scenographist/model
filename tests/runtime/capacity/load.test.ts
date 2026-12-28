import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { envelope, type LoadResult, type Mix, runLoad } from '../../../src/testing/capacity-load.ts';

const mix = JSON.parse(readFileSync(new URL('../../../benchmarks/capacity/mix.v1.json', import.meta.url), 'utf8')) as Mix, requests = 150;
const sound = { overcommitted: 0, startedTwice: 0, foreignScope: 0, ranAfterRefusal: 0, leftOver: 0 };
const books = ({ machine: { overcommitted, startedTwice, foreignScope, ranAfterRefusal, leftOver } }: LoadResult): object => ({ overcommitted, startedTwice, foreignScope, ranAfterRefusal, leftOver });

test('under a mixed load no memory is promised twice, nothing runs twice, and every no has a name', async () => {
  for (const load of [...mix.concurrency.map((clients) => ({ clients })), { perMinute: 60 }]) {
    const r = await runLoad(mix, load, { requests });
    assert.deepEqual(books(r), sound, JSON.stringify(load));
    assert.equal(r.receipts, requests, 'one receipt for each request');
    assert.equal(r.rows.reduce((n, row) => n + row.asked, 0), requests);
    for (const row of r.rows) {
      assert.equal(row.done + [...Object.values(row.refused), ...Object.values(row.failed)].reduce((a, b) => a + b, 0), row.asked);
      for (const code of Object.keys(row.refused)) assert.match(code, /^(?:CANCELLED|DEADLINE_UNREACHABLE|DEADLINE_PASSED|QUEUE_FULL|PROJECT_QUEUE_FULL)$/);
    }
  }
});

test('the books of the machine do see it when nobody governs', async () => {
  assert.ok((await runLoad(mix, { clients: 8 }, { requests, governed: false })).machine.overcommitted > 0);
});

test('the same seed gives the same run', async () => {
  assert.deepEqual(await runLoad(mix, { clients: 4 }, { requests: 60 }), await runLoad(mix, { clients: 4 }, { requests: 60 }));
});

test('the envelope ends before the first rate that misses a target', async () => {
  const good = await runLoad(mix, { perMinute: 4 }, { requests: 60 }), at = (perMinute: number, refusedShare: number): LoadResult => ({ ...good, load: { perMinute }, refusedShare, lateShare: 0 });
  const targets = { ...mix.targets, shortQuestionFirstTextP95Ms: 1e9 }, m = { ...mix, targets };
  assert.deepEqual(envelope(m, [at(8, 0), at(2, 0), at(4, 0.5)]), { rates: [{ perMinute: 2, misses: [] }, { perMinute: 4, misses: ['refused'] }, { perMinute: 8, misses: [] }], safePerMinute: 2, saturatedAtPerMinute: 4 });
  assert.deepEqual([envelope(m, [at(2, 1)]).safePerMinute, envelope(m, [at(2, 0)]).saturatedAtPerMinute], [null, null]);
});
