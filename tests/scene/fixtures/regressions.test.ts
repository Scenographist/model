import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest } from '../../../src/evaluation/contracts/check.ts';
import { acceptSuccessor, caseFor, checkClaims, checkInput, FIXTURES, fixture, observe, publicInputs, validateCase, verifyFixtures, type Claims, type FixtureCase, type FixtureInput } from '../../../src/scene/fixtures/index.ts';
import { LOCK } from '../../../src/scene/fixtures/lock.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';

// Each case here once passed, or crashed. All were found by a separate review.
const c = fixture('games-passage-blocked');
const next = (edit: (x: FixtureCase) => void): FixtureCase => { const x = structuredClone(c) as FixtureCase; Object.assign(x.manifest, { version: 2, predecessor: digest(c.manifest) }); edit(x); return x; };
const review = (x: FixtureCase) => ({ reviewer: 'someone-else', manifestDigest: digest(x.manifest), reason: 'correction' });

test('a successor with nonsense in it is refused even with a review', () => {
  const ok = next(() => {});
  assert.equal(acceptSuccessor(c, ok, review(ok)).version, 2);
  const edits: [string, (m: Record<string, any>) => void][] = [
    ['units', (m) => { m.units = 'ft'; }], ['frame', (m) => { m.frame.handedness = 'left'; }], ['expected', (m) => { m.expected.verdict = 'maybe'; }], ['invariant', (m) => { m.invariants[0].kind = 'nonsense'; }], ['invariant', (m) => { m.invariants[0].tolerance = 1e9; }],
    ['invariant', (m) => { m.invariants[0].unit = 'deg'; }], ['invariant', (m) => { m.invariants = null; }], ['requirement', (m) => { m.requirements[0].radius = -1; }], ['expected', (m) => { m.expected = null; }], ['missing-field', (m) => { delete m.oracle; }],
  ];
  for (const [code, edit] of edits) { const x = next((y) => edit(y.manifest)); assert.throws(() => acceptSuccessor(c, x, review(x)), refusedWith(code), code); }
  for (const x of [null, {}, { manifest: null, input: null }, { ...c, input: { kind: 'scene', scene: {} } }]) { assert.ok(validateCase(x as unknown as FixtureCase).length > 0); assert.throws(() => acceptSuccessor(c, x as unknown as FixtureCase, null), refusedWith(codes(validateCase(x as unknown as FixtureCase))[0]!)); }
});

test('unreadable claims and inputs are blocked, not thrown', () => {
  const good: Claims = { sceneRevision: 1, units: 'm', invariants: {}, verdict: c.manifest.expected };
  for (const x of [null, undefined, 'text', {}, { ...good, invariants: null }, { ...good, verdict: null }, { ...good, verdict: { verdict: 'reject' } }]) { const r = checkClaims(c, x as Claims); assert.deepEqual([r.status, codes(r.problems), r.verdict.observed], ['blocked', ['claims-unreadable'], null]); }
  for (const x of [null, {}, { kind: 'scene' }, { kind: 'scene', scene: {} }]) assert.equal(checkInput(c, x as unknown as FixtureInput).status, 'blocked');
});

test('the lock cannot be edited in memory', () => {
  assert.throws(() => { LOCK['games-passage-blocked']!.manifest = '0'.repeat(64); }, TypeError);
  assert.deepEqual(verifyFixtures(), []);
});

test('what is handed out does not hint at the answer', () => {
  const out = publicInputs(), text = JSON.stringify(out);
  assert.ok(!/-(ok|bad)"|too-|blocked|conflict|no-scale|past-wall|main-route|side-door/.test(text));
  assert.equal(new Set(out.map((x) => caseFor(x.ref).manifest.caseId)).size, FIXTURES.length);
  for (const x of out) {
    const r = checkInput(caseFor(x.ref), x.input);
    assert.deepEqual([r.differences, r.verdict.agrees], [[], true], 'renaming changes no answer');
  }
  assert.throws(() => caseFor('case-99'), refusedWith('unknown-case'));
});

test('contested cases say so in every report', () => {
  const r = checkInput(fixture('exhibition-scene-main-route'));
  assert.match(r.disputed ?? '', /obstructed/);
  assert.equal(checkInput(c).disputed, null);
  assert.deepEqual(FIXTURES.filter((x) => checkInput(x).disputed).map((x) => x.manifest.caseId).sort(), ['architecture-door-past-wall-end', 'exhibition-plan-no-scale', 'exhibition-scene-main-route']);
  // A checker that cuts the wall properly differs from the frozen value, and the report says that the value is contested.
  const door = fixture('architecture-door-past-wall-end'), own = Object.fromEntries(door.manifest.invariants.map((i) => [i.id, i.id === 'wall-net-volume' ? 2.4 - 0.7 * 2.1 * 0.2 : i.value]));
  const d = checkClaims(door, { sceneRevision: door.manifest.sceneRevision, units: door.manifest.units, invariants: own, verdict: door.manifest.expected });
  assert.equal(d.differences.length, 1);
  assert.match(d.disputed ?? '', /2\.106/);
});

test('a door in front of its wall is not in it', () => {
  const door = fixture('architecture-door-in-wall'), at = (z: number, turn = 0, tilt = 0) => { const input = structuredClone(door.input) as any; const o = input.scene.objects.find((x: any) => x.id === 'door-1'); o.position.z = z; o.rotation.y = turn; o.rotation.x = tilt; return observe(input, [], door.manifest.requirements).verdict.verdict; };
  // Wall and door are both 0.2 m deep, so they part at 0.2 m.
  assert.deepEqual([0, 0.1, 0.19, 0.2, 1.5, -5].map((z) => at(z)), ['accept', 'accept', 'accept', 'reject', 'reject', 'reject']);
  // 1 m wide: turned by 11° it reaches 0.19 m across the wall, by 12° 0.21 m.
  assert.deepEqual([90, -90, 45, 12, 11, 180].map((turn) => at(0, turn)), ['reject', 'reject', 'reject', 'reject', 'accept', 'accept']);
  // 2.1 m high: tilted by 5° it reaches 0.18 m across the wall, by 6° 0.22 m.
  assert.deepEqual([5, 6].map((tilt) => at(0, 0, tilt)), ['accept', 'reject']);
});
