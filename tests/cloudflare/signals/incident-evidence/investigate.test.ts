import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EvidenceEvent } from '../../../../src/cloudflare/signals/incident-evidence/events.ts';
import { at, buckets, deployment, drift, event, facts, NOW, PAIR, read, REFS, refOf, STORY, WINDOW } from '../../../../src/cloudflare/signals/incident-evidence/fixtures.ts';
import { compare, investigate, order, type Cause, type Facts, type Investigation } from '../../../../src/cloudflare/signals/incident-evidence/investigate.ts';

const run = (o: Partial<Facts> = {}, now = NOW): Investigation => investigate(facts(o), WINDOW, now);
const state = (r: Investigation, ref: string): string => { const c = r.componentStates.find((x) => x.resourceRef === ref)!; return `${c.state} ${c.reason}`; };
const cause = (r: Investigation, code: Cause['code']): Cause | undefined => r.possibleCauses.find((c) => c.code === code);
const rising = (from: number) => buckets({ errors: (m) => (m >= from ? 250 : 5) });

test('health works without logs and says what is missing', () => {
  const r = run();
  assert.deepEqual([REFS.pages, REFS.worker, REFS.db, REFS.queue].map((x) => state(r, x)), ['healthy errors-low', 'healthy errors-low', 'unknown logs-missing', 'healthy backlog-low']);
  assert.deepEqual([r.signals, r.possibleCauses, r.missingEvidence], [[], [], ['logs-not-permitted']]);
});

test('missing metrics are unknown and never healthy', () => {
  const all = buckets();
  assert.equal(state(run({ buckets: { state: 'unavailable' } }), REFS.worker), 'unknown metrics-missing');
  assert.equal(state(run({ buckets: read(all.filter((b) => b.from !== at(40))) }), REFS.worker), 'unknown metrics-incomplete', 'a gap');
  assert.equal(state(run({ buckets: read(all.map((b) => (b.resourceRef === REFS.worker && b.from === at(40) ? { ...b, errors: null } : b))) }), REFS.worker), 'unknown metrics-incomplete');
  assert.equal(state(run({ buckets: read(all.map((b) => (b.resourceRef === REFS.queue && b.from === at(40) ? { ...b, backlog: null } : b))) }), REFS.queue), 'unknown metrics-incomplete');
  assert.equal(state(run({ buckets: read(all.map((b) => (b.resourceRef === REFS.worker ? { ...b, requests: 0, errors: 0 } : b))) }), REFS.worker), 'unknown too-little-traffic');
  const late = run({ buckets: read(all, { through: at(60) }) });
  assert.deepEqual([state(late, REFS.worker), late.missingEvidence.includes('metrics-late')], ['unknown metrics-incomplete', true]);
  assert.ok(run({ buckets: read(all, { more: true }) }).missingEvidence.includes('metrics-cut'));
  const two = run({ buckets: read([...all, { ...all[1]!, errors: 100 }]) });
  assert.deepEqual([state(two, REFS.worker), two.missingEvidence.includes('metrics-conflicting')], ['unknown metrics-incomplete', true]);
  assert.equal(state(run({ buckets: read([...all, { ...all[1]! }]) }), REFS.worker), 'healthy errors-low', 'an exact repeat is harmless');
  assert.ok(run({ buckets: read([...all, { ...all[1]!, errors: -1 }, { ...all[1]!, errors: 500 }, { ...all[1]!, resourceRef: REFS.gallery }]) }).notes.includes('metrics-dropped'));
});

test('a release and a queue delay at the same time do not establish a cause', () => {
  const r = investigate(STORY, WINDOW, NOW), release = cause(r, 'release')!, queue = cause(r, 'queue-delay')!;
  assert.deepEqual([release.level, queue.level, release.rank, queue.rank], ['correlation', 'correlation', 1, 1]);
  assert.deepEqual([release.alongside, queue.alongside], [[queue.ref], [release.ref]]);
  assert.ok(r.notes.includes('causes-not-separable') && cause(r, 'unknown'));
  assert.ok(r.signals.every((s) => s.level === 'observed'));
});

test('two deployments at the same time stay equal until versions can be compared', () => {
  const pages = deployment(59, { ref: refOf('pages deployment'), resourceRef: REFS.pages, versionRef: null }), worker = deployment(58);
  const same = run({ buckets: read(rising(70)), changes: read([worker, pages]) }), both = same.possibleCauses.filter((c) => c.code === 'release');
  assert.deepEqual(both.map((c) => [c.rank, c.level]), [[1, 'correlation'], [1, 'correlation']]);
  assert.ok(same.missingEvidence.includes('no-version-comparison'));

  // Half of the traffic still goes to the old version, and only the new one fails.
  const versions = (fresh: number, old: number) => read(buckets({ errors: (m) => (m >= 70 ? 250 : 5), versions: (m) => (m >= 60 ? { [REFS.v1]: { requests: 100, errors: old }, [REFS.v2]: { requests: 100, errors: fresh } } : {}) }));
  const split = run({ buckets: versions(50, 0), changes: read([worker, pages]) }), [first] = split.possibleCauses;
  assert.deepEqual([first!.changeRef, first!.level, first!.rank, split.possibleCauses[1]!.rank], [worker.ref, 'hypothesis', 1, 2]);
  assert.ok(first!.supporting.some((x) => split.signals.find((s) => s.ref === x)?.code === 'version-differs'));

  // Both versions fail alike, so the new one is not the reason.
  const alike = run({ buckets: versions(25, 25), changes: read([worker, pages]) }), c = alike.possibleCauses.find((x) => x.changeRef === worker.ref)!;
  assert.deepEqual([c.level, c.contrary.length, alike.possibleCauses[0]!.changeRef], ['correlation', 1, pages.ref]);
});

test('time order: a later change is ruled out, and an unclear clock decides nothing', () => {
  const later = run({ buckets: read(rising(60)), changes: read([deployment(90)]) });
  assert.deepEqual([cause(later, 'release'), later.notes.includes('later-changes-ruled-out')], [undefined, true]);
  // The change is in the same five minutes as the first errors.
  const near = run({ buckets: read(rising(60)), changes: read([deployment(62)]) });
  assert.equal(cause(near, 'release')!.order, 'uncertain');
  // Twenty minutes before, but the clock may be off by half an hour.
  const skewed = run({ buckets: read(rising(80)), changes: read([deployment(60, { offByMs: 30 * 60_000 })]) });
  assert.deepEqual([cause(skewed, 'release')!.order, cause(skewed, 'release')!.level], ['uncertain', 'correlation']);
  const unknown = run({ buckets: read(rising(80)), changes: read([deployment(20, { offByMs: null })]) });
  assert.deepEqual([cause(unknown, 'release')!.order, unknown.missingEvidence.includes('clock-uncertain')], ['uncertain', true]);
  assert.deepEqual([order({ from: 0, to: 1 }, { from: 2, to: 3 }), order({ from: 2, to: 3 }, { from: 0, to: 1 }), order({ from: 0, to: 2 }, { from: 2, to: 3 })], ['before', 'after', 'uncertain']);
});

test('errors that were there before a change speak against it', () => {
  const r = run({ buckets: read(buckets({ errors: (m) => (m >= 20 ? 250 : 5) })), changes: read([drift(10), deployment(100)]) });
  assert.deepEqual(r.possibleCauses.map((c) => c.code), ['configuration', 'unknown'], 'the deployment came later');
  // Always failing at the same rate, before and after the change.
  const old = run({ buckets: read(buckets({ errors: () => 250 })), changes: read([deployment(1)]) });
  assert.ok(old.missingEvidence.includes('cohort-too-small'), 'nothing to compare with');
  assert.deepEqual([compare({ requests: 1_000, errors: 5 }, { requests: 1_000, errors: 10 }), compare({ requests: 1_000, errors: 6 }, { requests: 1_000, errors: 10 }), compare({ requests: 1_000, errors: 0 }, { requests: 1_000, errors: 9 }), compare({ requests: 99, errors: 0 }, { requests: 1_000, errors: 900 })], ['risen', 'not-risen', 'not-risen', 'insufficient']);
});

test('a release pair is a hypothesis only when it is known to be incompatible', () => {
  const incompatible = { ...PAIR, state: 'incompatible' as const, reasons: ['api-contract-mismatch'] }, o = { buckets: read(rising(70)), changes: read([deployment(58)]) };
  assert.equal(cause(run({ ...o, pair: read([incompatible]) }), 'release-pair')!.level, 'hypothesis');
  assert.equal(cause(run({ buckets: read(rising(70)), pair: read([incompatible]) }), 'release-pair')!.level, 'correlation', 'without a deployment time');
  assert.equal(cause(run({ ...o, changes: read([deployment(72)]), pair: read([incompatible]) }), 'release-pair')!.level, 'correlation', 'the order is not clear');
  const brief = cause(run({ buckets: read(buckets({ errors: (m) => (m >= 30 && m < 35 ? 80 : 5) })), changes: read([deployment(24)]), pair: read([incompatible]) }), 'release-pair')!;
  assert.deepEqual([brief.level, brief.contrary.length], ['correlation', 1], 'the errors went away, and the pair did not');
  const unknown = run({ ...o, pair: { state: 'unavailable' } });
  assert.deepEqual([unknown.releasePair.state, unknown.missingEvidence.includes('release-pair-unknown'), cause(unknown, 'release-pair')], ['unknown', true, undefined]);
  assert.equal(run({ ...o, pair: read([PAIR, incompatible]) }).releasePair.state, 'unknown', 'two answers are no answer');
});

test('database errors are read from text, so they never become more than a correlation', () => {
  const trace = (n: number) => ({ correlationRef: refOf(`trace ${n}`) }), log = [1, 2, 3].flatMap((n) => [event('d1-error', 'schema', 71, n, trace(n)), event('worker-error', 'exception', 71, n, trace(n))]);
  const r = run({ buckets: read(rising(75)), events: read(log) }), db = cause(r, 'database')!;
  assert.deepEqual([db.level, db.order, db.supporting.length], ['correlation', 'before', 8]);
  assert.equal(state(r, REFS.db), 'degraded database-errors');
  assert.equal(r.signals.find((s) => s.code === 'd1-error-schema')!.basis, 'text');
  // One trace with two versions of the same Worker cannot be one request.
  const bad = run({ buckets: read(rising(75)), events: read([...log, event('worker-error', 'exception', 71, 8, { ...trace(1), versionRef: REFS.v1 }), event('worker-error', 'exception', 71, 9, { ...trace(1), versionRef: REFS.v2 })]) });
  assert.ok(bad.missingEvidence.includes('trace-conflict'));
  assert.equal(cause(bad, 'database')!.supporting.length, 6);
});

test('late, cut and forged log events are named', () => {
  const late = run({ events: read<EvidenceEvent>([], { through: at(100) }) });
  assert.deepEqual([late.missingEvidence, state(late, REFS.db)], [['logs-late'], 'unknown logs-missing']);
  const e = event('worker-error', 'exception', 30);
  const odd = run({ events: read([e, e, { ...e, code: 'other' }, event('worker-error', 'exception', 500), event('worker-error', 'exception', 40, 0, { resourceRef: REFS.gallery })]) });
  assert.deepEqual([odd.signals, odd.missingEvidence], [[], ['conflicting-events', 'events-from-the-future']]);
});

test('only a person makes a cause verified, and not against the evidence', () => {
  const plain = investigate(STORY, WINDOW, NOW), release = cause(plain, 'release')!, reviews = [{ causeRef: release.ref, reviewRef: refOf('review') }];
  const done = investigate({ ...STORY, reviews }, WINDOW, NOW);
  assert.deepEqual([cause(done, 'release')!.level, cause(done, 'release')!.reviewRef, cause(done, 'unknown'), cause(done, 'queue-delay')!.level], ['verified', refOf('review'), undefined, 'correlation']);
  // Errors that did not rise after the change.
  const o = { buckets: read(buckets({ errors: (m) => (m >= 30 && m < 35 ? 80 : 5) })), changes: read([deployment(24)]) }, c = cause(run(o), 'release')!;
  assert.equal(c.contrary.length, 1);
  const against = run({ ...o, reviews: [{ causeRef: c.ref, reviewRef: refOf('review') }] });
  assert.deepEqual([cause(against, 'release')!.level, against.notes.includes('review-contradicted')], ['correlation', true]);
});

test('ten thousand events and many changes stay bounded', () => {
  const many = Array.from({ length: 10_001 }, (_, i) => event('worker-error', 'exception', 10 + (i % 100), i));
  const t = performance.now(), r = run({ buckets: read(rising(100)), events: read(many), changes: read(Array.from({ length: 201 }, (_, i) => deployment(10 + (i % 80), { ref: refOf(`d${i}`) }))) });
  assert.ok(performance.now() - t < 5_000);
  assert.equal(r.signals.find((s) => s.code === 'worker-error-exception')!.count, 10_000);
  assert.ok(['events-cut', 'changes-cut', 'causes-cut'].every((m) => r.missingEvidence.includes(m)));
  assert.equal(r.possibleCauses.length, 41, 'forty and the unknown one');
});
