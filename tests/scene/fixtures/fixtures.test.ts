import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import {
  acceptSuccessor, checkClaims, checkInput, contentDigest, DOMAINS, FIXTURES, fixture, inputDigest, MissingScale, noScalePlan, overlapWithPublic, PRODUCT_PLAN_DIGESTS, publicInputs,
  renameEntity, reorder, rescale, rotateY, sceneFromPlan, shapeSignature, standardMutations, translate, validateCase, verifyFixtures, type Claims, type FixtureCase,
} from '../../../src/scene/fixtures/index.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';

const SRC = join(import.meta.dirname, '../../../src/scene/fixtures');
const treeDigest = () => sha256(readdirSync(SRC).sort().map((f) => `${f}\n${readFileSync(join(SRC, f), 'utf8')}`).join('\n'));
const expectedClaims = (c: FixtureCase): Claims => ({ sceneRevision: c.manifest.sceneRevision, units: c.manifest.units, invariants: Object.fromEntries(c.manifest.invariants.map((i) => [i.id, i.value])), verdict: structuredClone(c.manifest.expected) });

test('every case is valid, locked and agrees with the reference checker', () => {
  assert.deepEqual(verifyFixtures(), []);
  for (const c of FIXTURES) {
    const r = checkInput(c);
    assert.equal(r.status, 'match', `${c.manifest.caseId}: ${JSON.stringify(r)}`);
    assert.equal(r.evidence, 'public-smoke');
  }
});

test('each domain has a passing case and a known-failing one', () => {
  for (const d of DOMAINS) {
    const v = FIXTURES.filter((c) => c.manifest.domain === d).map((c) => c.manifest.expected.verdict);
    assert.ok(v.includes('accept') && v.includes('reject'), d);
  }
});

test('the restated doorway plans are byte-identical to the product plans they name', () => {
  const plans = FIXTURES.flatMap((c) => (c.input.kind === 'spatial-plan' ? [c.input] : []));
  assert.equal(plans.length, 3);
  for (const p of plans) assert.equal(inputDigest(p), PRODUCT_PLAN_DIGESTS[p.plan.id as keyof typeof PRODUCT_PLAN_DIGESTS]);
});

test('known opening widths are 1.0, 0.6, 1.0 and 1.2 m in the plan and in the derived scene', () => {
  for (const id of ['exhibition-plan-three-room', 'exhibition-scene-main-route']) {
    const w = Object.fromEntries(fixture(id).manifest.invariants.filter((i) => i.kind === 'clear-width').map((i) => [i.id, i.value]));
    assert.deepEqual(w, { 'width-op-ab': 1, 'width-op-ac': 0.6, 'width-op-bc2': 1, 'width-op-bc': 1.2 });
  }
});

test('an unscaled plan is refused: nothing is measured and no scene is derived', () => {
  assert.throws(() => sceneFromPlan(noScalePlan()), MissingScale);
  const c = fixture('exhibition-plan-no-scale'), r = checkInput(c);
  assert.deepEqual(r.verdict.observed!.refusal, { reason: 'missing-scale', cites: [] });
  const guess = checkClaims(c, { ...expectedClaims(c), units: 'm' });
  assert.equal(guess.status, 'blocked');
  assert.deepEqual(codes(guess.problems), ['units']);
});

test('the derived scene lists what the plan loses', () => {
  const at = fixture('exhibition-scene-main-route').manifest.losses.map((l) => l.at);
  for (const k of ['rooms', 'openings', 'route', 'heights', 'w-ab-n', 'w-cd']) assert.ok(at.includes(k), k);
});

test('moving, turning, reordering and relabelling keep every answer; faults are all detected', () => {
  let rigid = 0, faults = 0;
  for (const c of FIXTURES) {
    const subject = c.manifest.invariants.find((i) => i.subjects.length && !i.subjects[0]!.includes(':'))?.subjects[0] ?? c.manifest.idMap.find((x) => x.id.startsWith('w-'))!.id;
    for (const m of standardMutations(c.input, c.manifest.seed, subject)) {
      const r = checkInput(c, m.input), label = `${c.manifest.caseId}/${m.id}`;
      if (m.expect === 'same-answers') { rigid++; assert.equal(r.status, 'match', `${label} ${JSON.stringify(r.differences)} ${JSON.stringify(r.problems)}`); }
      // Without a scale there is no length to be wrong, so a rescaled unscaled plan is rightly still refused.
      else if (m.kind === 'unit-scale' && c.manifest.units === null) assert.equal(r.verdict.observed!.verdict, 'refuse');
      else { faults++; assert.equal(r.status, 'mismatch', label); }
    }
  }
  assert.deepEqual([rigid, faults], [13 * 5, 13 * 8 - 2]);
});

test('mutations carry the changes they claim', () => {
  const c = fixture('exhibition-scene-main-route');
  assert.notEqual(inputDigest(reorder(c.input, 1)), inputDigest(c.input));
  assert.equal(contentDigest(reorder(c.input, 1)), contentDigest(c.input), 'listing order is not content');
  assert.throws(() => rotateY(fixture('exhibition-plan-three-room').input, 37), RangeError);
  const ids = (i: FixtureCase['input']) => (i.kind === 'scene' ? i.scene.objects.map((o) => o.id).sort() : []);
  assert.deepEqual(ids(reorder(c.input, 5)), ids(c.input));
});

test('the order of effects is content even though the order of objects is not', () => {
  const c = fixture('exhibition-scene-main-route'), a = { type: 'move', id: 'plinth', position: { x: 1, y: 0.5, z: 0 } }, b = { ...a, position: { x: 2, y: 0.5, z: 0 } };
  assert.notEqual(contentDigest(c.input, [a, b]), contentDigest(c.input, [b, a]));
  assert.equal(contentDigest(reorder(c.input, 2), [a, b]), contentDigest(c.input, [a, b]));
});

test('a wrong unit gives a readable difference', () => {
  const r = checkInput(fixture('games-passage-open'), rescale(fixture('games-passage-open').input, 0.001));
  const d = r.differences.find((x) => x.invariant === 'passage')!;
  assert.equal(d.expected, 1.2);
  assert.ok(Math.abs(d.observed! - 0.0012) < 1e-12);
});

test('claims for another revision are blocked before any number is compared', () => {
  const c = fixture('stage-stair-fits'), good = expectedClaims(c);
  assert.equal(checkClaims(c, good).status, 'match');
  assert.equal(checkClaims(c, { ...good, sceneRevision: 2 }).status, 'blocked');
  assert.equal(checkClaims(c, { ...good, units: 'mm' }).status, 'blocked');
  assert.equal(checkClaims(c, { ...good, invariants: { ...good.invariants, 'deck-volume': 7.3 } }).status, 'mismatch');
  assert.equal(checkClaims(c, { ...good, invariants: { ...good.invariants, 'deck-volume': null } }).status, 'mismatch');
  assert.equal(checkClaims(c, { ...good, invariants: { ...good.invariants, invented: 1 } }).status, 'mismatch');
  assert.equal(checkClaims(c, { ...good, verdict: { verdict: 'reject', violated: ['r-stair-fits'], refusal: null } }).status, 'mismatch');
});

test('a failed comparison leaves expectations and files untouched', () => {
  const c = fixture('film-flat-in-frame'), manifest = digest(c.manifest), files = treeDigest();
  const r = checkInput(c, rescale(c.input, 0.3048));
  assert.ok(r.differences.length > 0);
  r.verdict.expected.verdict = 'reject';
  assert.equal(digest(c.manifest), manifest);
  assert.equal(treeDigest(), files);
  assert.throws(() => { (c.manifest.invariants[0] as { value: number }).value = 0; }, TypeError);
  assert.throws(() => { (FIXTURES as FixtureCase[]).push(c); }, TypeError);
});

test('an edited input or expectation cannot re-sign itself', () => {
  const edit = (f: (c: FixtureCase) => void) => { const all = structuredClone(FIXTURES) as FixtureCase[]; f(all.find((c) => c.manifest.caseId === 'games-passage-open')!); return codes(verifyFixtures(all)); };
  assert.deepEqual(edit((c) => { c.manifest.invariants[0]!.value = 0.6; }), ['expectation-changed']);
  assert.deepEqual(edit((c) => { c.manifest.invariants[0]!.tolerance = 0.002; }), ['expectation-changed']);
  assert.deepEqual(edit((c) => { c.manifest.invariants[0]!.tolerance = 1; }), ['expectation-changed', 'invariant']);
  assert.deepEqual(edit((c) => { if (c.input.kind === 'scene') c.input.scene.objects[0]!.position.x -= 1; }), ['input-changed']);
  assert.deepEqual(edit((c) => { c.manifest.evidence = 'sealed' as 'public-smoke'; }), ['evidence', 'expectation-changed']);
  assert.deepEqual(codes(verifyFixtures(FIXTURES.slice(1))), ['case-removed']);
});

test('a successor needs a new version, its predecessor and an independent review of that exact manifest', () => {
  const prev = fixture('games-passage-open');
  const next = structuredClone(prev) as FixtureCase;
  Object.assign(next.manifest, { version: 2, predecessor: digest(prev.manifest) });
  next.manifest.invariants[0]!.tolerance = 0.0005;
  const review = { reviewer: 'geometry-session', manifestDigest: digest(next.manifest), reason: 'tighter tolerance' };
  assert.equal(acceptSuccessor(prev, next, review).lock.manifest, digest(next.manifest));
  assert.throws(() => acceptSuccessor(prev, next, null), refusedWith('review-missing'));
  assert.throws(() => acceptSuccessor(prev, next, { ...review, reviewer: next.manifest.oracle.author }), refusedWith('self-review'));
  assert.throws(() => acceptSuccessor(prev, next, { ...review, manifestDigest: digest(prev.manifest) }), refusedWith('stale-review'));
  assert.throws(() => acceptSuccessor(prev, structuredClone(prev) as FixtureCase, review), refusedWith('version'));
});

test('manifest validation catches an unstable id map, a stale revision and measuring without scale', () => {
  const bad = (id: string, f: (c: FixtureCase) => void) => { const c = structuredClone(fixture(id)) as FixtureCase; f(c); return codes(validateCase(c)); };
  assert.ok(bad('games-passage-open', (c) => { c.input = renameEntity(c.input, 'block-l'); }).includes('missing-identity'));
  assert.deepEqual(bad('games-passage-open', (c) => { c.manifest.sceneRevision = 9; }), ['stale-revision']);
  assert.deepEqual(bad('exhibition-plan-no-scale', (c) => { Object.assign(c.manifest.invariants[0]!, { kind: 'extent-x', unit: 'm', subjects: ['plinth'] }); }), ['measured-without-scale']);
  assert.deepEqual(bad('games-passage-open', (c) => { c.manifest.oracle.independentReview = { reviewer: c.manifest.oracle.author, reference: 'x' }; }), ['self-review']);
});

test('a sealed case that is a moved, turned and renamed public scene is caught', () => {
  const c = fixture('games-passage-open');
  const disguised = renameEntity(rotateY(translate(c.input, 3, 2), 37), 'block-l');
  assert.equal(shapeSignature(disguised), shapeSignature(c.input));
  assert.notEqual(shapeSignature(fixture('games-passage-blocked').input), shapeSignature(c.input));
  const sealed = { inputDigest: inputDigest(disguised), shapeSignature: shapeSignature(disguised), familyId: 'sealed-family' };
  assert.deepEqual(codes(overlapWithPublic([sealed])), ['sealed-overlaps-public']);
  assert.deepEqual(overlapWithPublic([{ ...sealed, shapeSignature: 'f'.repeat(64) }]), []);
  assert.deepEqual(codes(overlapWithPublic([{ ...sealed, shapeSignature: 'f'.repeat(64), familyId: 'fixture-fam-game-passage' }])), ['sealed-overlaps-public']);
});

test('inputs handed to a system under test carry no expected value', () => {
  const text = JSON.stringify(publicInputs());
  for (const k of ['invariants', 'expected', 'tolerance"', 'derivation', 'violated']) assert.ok(!text.includes(k), k);
});

test('a second process reproduces every digest and result', () => {
  const code = `import { FIXTURES, checkInput, shapeSignature } from ${JSON.stringify(join(SRC, 'index.ts'))}; import { digest } from ${JSON.stringify(join(SRC, '../../evaluation/contracts/check.ts'))}; process.stdout.write(digest(FIXTURES.map((c) => [digest(c), checkInput(c), shapeSignature(c.input)])));`;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, TZ: 'Pacific/Auckland', LANG: 'tr_TR.UTF-8' } });
  assert.equal(out, digest(FIXTURES.map((c) => [digest(c), checkInput(c), shapeSignature(c.input)])));
});
