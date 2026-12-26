import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AREAS, byArea, empty } from '../../scripts/measure-conformance.ts';
import { CHECKS, type Row } from '../../src/cloudflare/verification/conformance/index.ts';

const row = (check: string, profile: string, outcome: Row['outcome']): Row => ({ operation: 'a.b/c', risk: 'R', profile, providerDigest: '0', check, outcome, detail: null });

test('every check of the suite belongs to exactly one area', () => {
  const listed = Object.values(AREAS).flat();
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual(CHECKS.map((c) => c.name).filter((n) => !listed.includes(n)), []);
});

test('a row that belongs to no profile counts once, and each outcome in its own column', () => {
  const areas = byArea([row('coverage', 'all', 'tested'), row('coverage', 'all', 'tested'), row('errors', 'x', 'failed'), row('errors', 'y', 'skipped'), row('behaviour', 'all', 'blocked')]);
  assert.deepEqual(areas['Contract compliance'], { tested: 1, failed: 1, blocked: 0, notApplicable: 1 });
  assert.equal(areas['Operations the suite cannot drive']!.blocked, 1);
});

test('two runs that disagree about one row, and a check of no area, are errors', () => {
  assert.throws(() => byArea([row('coverage', 'all', 'tested'), row('coverage', 'all', 'failed')]), /two ways/);
  assert.throws(() => byArea([row('new', 'x', 'tested')]), /no area/);
});

test('an area or suite in which nothing was judged is named', () => {
  const all = byArea([]), named = empty(all, { Writes: { tested: 0 }, Jobs: { tested: 3 } });
  assert.deepEqual(named, [...Object.keys(all).slice(0, 9), 'Writes']);
  assert.ok(!empty(byArea([row('errors', 'x', 'tested')]), {}).includes('Contract compliance'));
  assert.ok(!empty(byArea([row('errors', 'x', 'failed')]), {}).includes('Contract compliance'));
});
