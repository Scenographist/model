// The second calculations of the disputed answers, and what they may not do.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digest } from '../../../src/evaluation/contracts/check.ts';
import { checkClaims, checkInput, DISPUTED } from '../../../src/scene/fixtures/compare.ts';
import { DOMAINS, type FixtureCase } from '../../../src/scene/fixtures/contract.ts';
import { LOCK } from '../../../src/scene/fixtures/lock.ts';
import { acceptSuccessor, fixture, verifyFixtures } from '../../../src/scene/fixtures/registry.ts';
import { refusedWith } from '../../evaluation/contracts/helpers.ts';
import { ledger, reachable, witnesses } from '../../../src/scene/fixtures/witnesses.ts';

const read = (f: string) => readFileSync(new URL(`../../../src/scene/fixtures/${f}`, import.meta.url), 'utf8');

test('every disputed case has a witness bound to the frozen input and answer, and stays disputed', () => {
  const rows = witnesses();
  assert.deepEqual(rows.map((w) => w.caseId).sort(), Object.keys(DISPUTED).sort());
  for (const w of rows) {
    assert.deepEqual([w.inputDigest, w.manifestDigest], [LOCK[w.caseId]!.input, LOCK[w.caseId]!.manifest], w.caseId);
    assert.deepEqual([w.status, w.independentReview, w.version], ['disputed', null, 1]);
    assert.equal(w.readings.filter((r) => r.matchesFrozen).length, 1, 'one reading gives the frozen answer, the other does not');
    assert.ok(w.readings.every((r) => r.ways.length >= 2));
    assert.match(checkInput(fixture(w.caseId)).disputed ?? '', /./);
  }
});

test('the answers, worked out by hand beside the code', () => {
  const [route, door, plan] = witnesses().map((w) => w.readings.map((r) => r.answer));
  // Leg (9, 3) → (10, 6): x = 9 + t, z = 3 + 3t. The plinth spans z 5.1 to 5.7, so t from 0.7 to 0.9; there x is 9.7 to 9.9, inside 9.6 to 10.4.
  assert.deepEqual(route, ['accept', 'reject']);
  assert.equal(witnesses()[0]!.readings[1]!.ways[2]!.value, 0.2);
  // Wall 4 · 3 · 0.2 = 2.4. In it is 2 − 1.3 = 0.7 of the door: 0.7 · 2.1 · 0.2 = 0.294. The whole door is 0.42.
  assert.deepEqual(door, [2.106, 1.98]);
  assert.deepEqual(plan, [3, 11]);
});

test('the walking grid knows a gap from a wall', () => {
  const wall = (gap: number) => [{ x0: 0, x1: 2 - gap / 2, z0: 1.9, z1: 2.1 }, { x0: 2 + gap / 2, x1: 4, z0: 1.9, z1: 2.1 }], walk = (gap: number) => reachable(wall(gap), { w: 4, d: 4 }, 0.45, 0.05, { x: 2, z: 1 })({ x: 2, z: 3 });
  assert.deepEqual([walk(0), walk(0.6), walk(0.8), walk(0.9), walk(1.2)], [false, false, false, true, true]);
  assert.equal(reachable(wall(1.2), { w: 4, d: 4 }, 0.45, 0.05, { x: 0.1, z: 1 })({ x: 2, z: 3 }), false, 'a start against the edge is no start');
});

test('a mismatch gives a difference and changes no expected file', () => {
  const files = ['lock.ts', 'domains.ts', 'compare.ts', 'doorway.ts'], before = files.map(read);
  const c = fixture('architecture-door-past-wall-end'), own = checkInput(c);
  const claims = { sceneRevision: 1, units: 'm', invariants: { 'wall-net-volume': 2.106, 'door-offset': Math.sqrt(3.4425) }, verdict: own.verdict.observed! };
  const r = checkClaims(c, claims);
  assert.deepEqual([r.status, r.differences.map((d) => [d.invariant, d.expected, d.observed, d.unit])], ['mismatch', [['wall-net-volume', 1.98, 2.106, 'm3']]]);
  assert.match(r.disputed!, /2\.106/, 'the report says that this answer is contested');
  witnesses(); ledger();
  assert.deepEqual(files.map(read), before);
  assert.deepEqual(verifyFixtures(), []);
});

test('a witness does not replace the review of a successor', () => {
  const old = fixture('architecture-door-past-wall-end'), m = old.manifest;
  const next: FixtureCase = { input: old.input, manifest: { ...m, version: 2, predecessor: digest(m), invariants: m.invariants.map((i) => (i.id === 'wall-net-volume' ? { ...i, value: 2.106, derivation: '2.4 - 0.7 x 2.1 x 0.2' } : i)) } };
  assert.throws(() => acceptSuccessor(old, next, null), refusedWith('review-missing'));
  assert.throws(() => acceptSuccessor(old, next, { reviewer: m.oracle.author, manifestDigest: digest(next.manifest), reason: 'witness' }), refusedWith('self-review'));
});

test('the ledger names source, digests, rights and revision of every case, and both outcomes in every domain', () => {
  const rows = ledger();
  assert.equal(rows.length, Object.keys(LOCK).length);
  for (const r of rows) {
    assert.deepEqual([r.inputDigest, r.manifestDigest], [LOCK[r.caseId]!.input, LOCK[r.caseId]!.manifest]);
    assert.ok(r.rights && r.author && /^[0-9a-f]{40}$/.test(r.productSha) && r.sceneRevision >= 1);
    assert.equal(r.independentReview, null);
  }
  for (const d of DOMAINS) assert.deepEqual([...new Set(rows.filter((r) => r.domain === d).map((r) => r.expected === 'accept'))].sort(), [false, true], d);
});
