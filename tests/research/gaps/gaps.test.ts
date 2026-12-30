import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MemoryReader } from '../../../src/memory/reader.ts';
import { judge, remember, responseProblems, Suggestions, type TaskResult, type Trial } from '../../../src/research/gaps/answer.ts';
import { fromCurriculum } from '../../../src/research/gaps/curriculum.ts';
import { buildQueue, exportDrafts, type Draft, type Signal } from '../../../src/research/gaps/queue.ts';
import { leaks, seal } from '../../../src/research/gaps/sealed.ts';
import { ask, FakeAuthority, repair } from '../../memory/fixtures.ts';
import { productModules } from '../product-modules.ts';
import { hex, input, mechanism, OLD, PIN, response, signal } from './helpers.ts';

const V = { productSha: PIN, model: 'local@1' } as const;
const refuses = (code: string, run: () => unknown): void => { assert.throws(run, (e: { code?: string }) => { assert.equal(e.code, code); return true; }); };
const only = (signals: readonly Signal[], over = {}): Draft => { const q = buildQueue(input(signals, over)); assert.equal(q.drafts.length, 1, JSON.stringify(q.excluded)); return q.drafts[0] as Draft; };
const none = (signals: readonly Signal[], over = {}): object => { const q = buildQueue(input(signals, over)); assert.deepEqual([q.drafts, q.deferred], [[], []]); return q.excluded; };

// ------------------------------------------------------------------ one request per gap

test('repeated failures give one request that leads back to each of them', () => {
  const d = only([signal(1), signal(2, { source: 'receiver-loss', severity: 'high' }), signal(3, { source: 'unsupported-claim' })]);
  assert.deepEqual([d.status, d.occurrences, d.severity, d.productSha, d.recurred], ['draft', 3, 'high', PIN, false]);
  assert.deepEqual(d.evidence, [1, 2, 3].map((n) => hex(`receipt ${n}`)).sort());
  assert.deepEqual(d.sources, ['failed-task', 'receiver-loss', 'unsupported-claim']);
  for (const text of [d.decision, d.expertise, d.primarySource, d.counterexample.required, d.stopRule, d.evaluation, ...d.promotion]) assert.ok(text.length > 10);
  assert.deepEqual(d.reviewer.notBy, ['checker', 'runner']);
  // More evidence later does not make a second request.
  assert.equal(only([signal(1), signal(2), signal(9)]).id, d.id);
});

test('duplicates count once: the same receipt, or one task reported by several tools', () => {
  assert.deepEqual(none([signal(1), signal(1), signal(1, { observedAt: 500 })]), { duplicate: 2, 'seen-once': 1 });
  assert.deepEqual(none([signal(1), signal(1, { receipt: hex('other tool') })]), { 'seen-once': 2 });
});

test('a single critical failure is enough', () => {
  assert.equal(only([signal(1, { severity: 'critical' })]).occurrences, 1);
});

test('another mechanism, domain or deficit is another gap', () => {
  const pair = (over: Partial<Signal>, n: number) => [signal(n, over), signal(n + 1, over)];
  const q = buildQueue(input([...pair({}, 1), ...pair({ mechanism: 'axis-swap' }, 3), ...pair({ domain: 'import' }, 5), ...pair({ deficit: 'no-counterexample' }, 7)]));
  assert.equal(new Set(q.drafts.map((d) => d.id)).size, 4);
});

test('the order of arrival changes nothing, and a full queue says what it left out', () => {
  const all = [...['critical', 'low', 'high', 'high'].flatMap((severity, i) => [0, 1, ...(i === 3 ? [2] : [])].map((n) => signal(i * 10 + n, { severity: severity as Signal['severity'], domain: `domain-${i}` }))), signal(1), signal(11, { task: 'held-out' })];
  const one = buildQueue(input(all, { limit: 2 }));
  assert.deepEqual(one.drafts.map((d) => d.domain), ['domain-0', 'domain-3']);
  assert.equal(one.deferred.length, 2);
  for (let n = 0; n < 20; n++) assert.deepEqual(buildQueue(input([...all].sort((a, b) => (hex(`${n}${JSON.stringify(a)}`) < hex(`${n}${JSON.stringify(b)}`) ? -1 : 1)), { limit: 2 })), one);
  for (const limit of [0, 101, 1.5]) refuses('queue-limit-invalid', () => buildQueue(input([], { limit })));
});

// ------------------------------------------------------------------ what stays out

test('each kind of unusable signal is left out, and only counted', () => {
  const pair = (over: Partial<Signal>) => [signal(1, over), signal(2, over)];
  const denied = { ...signal(1).rights, retrieval: 'denied' } as const;
  for (const [signals, reason] of [
    [pair({ project: 'client-x' }), 'private-context'], [pair({ rights: denied }), 'rights-missing'], [pair({ rights: { ...signal(1).rights, evaluation: 'denied' } }), 'rights-missing'], [pair({ verifiedBy: 'runner' }), 'not-verified'],
    [pair({ productSha: OLD }), 'other-product-commit'], [pair({ mechanism: 'nobody-described-this' }), 'unknown-mechanism'], [pair({ severity: 'huge' as never }), 'malformed'],
    [[signal(1, { task: 'held-out' }), signal(2, { task: 'held-out' })], 'holdout-task'],
  ] as const) assert.deepEqual(none(signals), { [reason]: 2 });
  assert.doesNotMatch(JSON.stringify(buildQueue(input(pair({ project: 'client-x' })))), /client-x/);
});

test('a failure on a pull request counts only at its current head', () => {
  const on = (head: string) => [signal(1, { pull: { number: 7, head } }), signal(2, { pull: { number: 7, head } })];
  assert.deepEqual(none(on(OLD), { pullHeads: new Map([[7, PIN]]) }), { 'stale-pull-request': 2 });
  assert.deepEqual(none(on(PIN)), { 'stale-pull-request': 2 });
  only(on(PIN), { pullHeads: new Map([[7, PIN]]) });
});

test('a request that would give away a sealed answer is stopped', () => {
  const pair = [signal(1), signal(2)], with_ = (decision: string) => ({ mechanisms: [mechanism('unit-loss', { decision })] });
  for (const text of ['Is it true that the receiver ASSUMES centimetres, and scales by 100?', 'Does the capacity reach 42.7 kN?']) assert.deepEqual(none(pair, with_(text)), { 'leaked-answer': 2 });
  only(pair, with_('What does the receiver assume?'));
  const sealed = seal([], ['one two three four five six', '', '7']);
  assert.deepEqual(['two three four five six', 'one two three four', 'six five four three two', '7', '17'].map((t) => leaks(t, sealed)), [true, false, false, true, false]);
});

test('active assignments and settled findings are not asked again, unless the failure came back', () => {
  const pair = [signal(1), signal(2)], known = { mechanism: 'unit-loss', domain: 'export', deficit: 'no-primary-source' } as const, correction = { ...known, receipt: hex('fix'), productSha: PIN, at: 102 };
  assert.deepEqual(none(pair, { assignments: [{ ...known, id: 'a1' }] }), { 'already-assigned': 2 });
  only(pair, { assignments: [{ ...known, id: 'a1', domain: 'import' }] });
  assert.deepEqual(none(pair, { corrections: [correction] }), { 'already-corrected': 2 });
  assert.equal(only(pair, { corrections: [{ ...correction, productSha: OLD }] }).recurred, false);
  const again = buildQueue(input([...pair, signal(3), signal(4)], { corrections: [correction] }));
  assert.deepEqual([again.drafts[0]?.recurred, again.drafts[0]?.occurrences, again.excluded], [true, 2, { 'already-corrected': 2 }]);
});

test('conflicting editions become part of the question', () => {
  const at = (n: number, edition: string) => signal(n, { source: 'stale-standard', standard: { name: 'format-x', edition } });
  const d = only([at(1, '2024'), at(2, '2019'), at(3, '2024')]);
  assert.deepEqual(d.conflicts, [{ standard: 'format-x', editions: ['2019', '2024'] }]);
  assert.match(d.decision, /^First settle which edition applies: format-x 2019 or 2024\. Then: Which unit/);
  assert.deepEqual(only([at(1, '2024'), at(2, '2024')]).conflicts, []);
});

test('drafts are written once, for the owner only, and never into a repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gaps-')), queue = buildQueue(input([signal(1), signal(2)])), file = join(dir, 'drafts.json');
  try {
    assert.deepEqual([exportDrafts(file, queue), exportDrafts(file, queue)], ['written', 'unchanged']);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).drafts[0].status, 'draft');
    refuses('output-holds-other-bytes', () => exportDrafts(file, buildQueue(input([]))));
    refuses('private-output-inside-a-repository', () => exportDrafts(join(import.meta.dirname, 'drafts.json'), queue));
  } finally { rmSync(dir, { recursive: true }); }
});

// ------------------------------------------------------------------ answers

const request = only([signal(1), signal(2)]), sealed = input([]).sealed;
const memory = (authority: FakeAuthority) => new MemoryReader({ authority, policy: { decide: () => ({ allow: true, reason: '' }) }, now: () => 0, holdout: new Set(['held-out']) });

test('a verified answer reaches memory, and is usable only once admitted', () => {
  const answer = response(request), admitted = new FakeAuthority([answer.record]), pending = new FakeAuthority([]);
  for (const [authority, status] of [[admitted, 'found'], [pending, 'insufficient-evidence']] as const) {
    const reader = memory(authority);
    assert.deepEqual(remember(reader, request, answer, sealed).problems, []);
    assert.equal(reader.recall(ask()).status, status);
  }
});

test('an unverified answer cannot enter memory, even if it is admitted by mistake', () => {
  const good = response(request), ce = good.counterexample as NonNullable<typeof good.counterexample>, review = good.review as NonNullable<typeof good.review>;
  for (const [over, problem] of [
    [{ request: 'gap_other' }, 'other-request'], [{ sources: [] }, 'no-primary-source'], [{ sources: [{ digest: hex('blog'), primary: false, edition: null }] }, 'no-primary-source'],
    [{ counterexample: null }, 'no-counterexample'], [{ counterexample: { ...ce, outcome: 'refuted' } }, 'refuted'], [{ review: null }, 'no-review'], [{ review: { ...review, decision: 'reject' } }, 'review-rejected'],
    [{ by: 'reviewer-one' }, 'not-independent'], [{ counterexample: { ...ce, by: 'reviewer-one' } }, 'not-independent'], [{ review: { ...review, by: 'checker' } }, 'not-independent'], [{ counterexample: { ...ce, by: 'agent-one' } }, 'not-independent'],
    [{ modelGenerated: true }, 'origin-hidden'], [{ record: repair() }, 'other-product-commit'], [{ review: { ...review, receipt: hex('another') } }, 'review-of-another-record'],
    [{ record: { ...good.record, summary: 'The receiver assumes centimetres and scales.' } }, 'leaked-answer'], [{ record: { ...good.record, sourceTasks: ['held-out'] } }, 'leaked-answer'],
  ] as const) {
    const bad = { ...good, ...over } as typeof good, reader = memory(new FakeAuthority([bad.record])), r = remember(reader, request, bad, sealed);
    assert.ok(!r.accepted && r.problems.includes(problem), `${problem}: ${r.problems}`);
    assert.deepEqual([reader.records().length, reader.recall(ask()).status], [0, 'insufficient-evidence']);
  }
  // Complete on paper, but memory finds no isolated reproduction.
  const thin = remember(memory(new FakeAuthority([])), request, { ...good, record: { ...good.record, reproduction: null } }, sealed);
  assert.deepEqual([thin.accepted, thin.id, thin.problems], [false, null, ['no-independent-reproduction']]);
});

test('an answer about conflicting editions must settle one of them', () => {
  const at = (n: number, edition: string) => signal(n, { standard: { name: 'format-x', edition } }), r = only([at(1, '2019'), at(2, '2024')]);
  assert.deepEqual(responseProblems(r, response(r), sealed), []);
  for (const edition of [null, '1999']) assert.deepEqual(responseProblems(r, response(r, { sources: [{ digest: hex('spec'), primary: true, edition }] }), sealed), ['edition-not-settled']);
});

// ------------------------------------------------------------------ promotion and return

const results = (rows: readonly (readonly [boolean, boolean, boolean?])[]): TaskResult[] => rows.map(([baseline, candidate, safety], i) => ({ task: `t${i}`, baseline, candidate, safety: safety ?? false }));
const trial = (rows: Parameters<typeof results>[0], over: Partial<Trial> = {}): Trial => { const r = results(rows); return { family: 'fresh', seenFamilies: new Set(['old']), tasks: r.map((x) => x.task), results: r, thresholds: { minTasks: 4, minGain: 0.25, maxRegressions: 1 }, ...over }; };
const F = false, T = true;

test('a change is offered for admission only after a real gain on a fresh family', () => {
  assert.deepEqual(judge(trial([[F, T], [F, T], [T, T], [F, F]])), { verdict: 'offer-for-admission', gain: 0.5, regressions: [], reason: null });
  assert.equal(judge(trial([[T, T], [T, T], [F, F], [F, F]])).verdict, 'no-improvement');
  assert.equal(judge(trial([[F, T], [F, T], [F, T], [T, F], [T, F], [F, T]])).verdict, 'regression');
  // Four gains don't make up for one lost safety case.
  assert.deepEqual(judge(trial([[F, T], [F, T], [F, T], [F, T], [T, F, T]])), { verdict: 'catastrophic-regression', gain: 0.6, regressions: ['t4'], reason: 'safety-case-lost' });
});

test('a trial that can not be judged promotes nothing', () => {
  const rows = [[F, T], [F, T], [F, T], [F, T]] as const, whole = trial(rows);
  for (const [over, reason] of [
    [{ thresholds: null }, 'thresholds-not-set'], [{ thresholds: { minTasks: 4, minGain: 0, maxRegressions: 0 } }, 'thresholds-invalid'], [{ seenFamilies: new Set(['fresh']) }, 'family-already-seen'], [{ results: whole.results.slice(1) }, 'results-incomplete'],
    [{ results: [...whole.results.slice(1), whole.results[1] as TaskResult] }, 'results-incomplete'], [{ thresholds: { minTasks: 5, minGain: 0.1, maxRegressions: 0 } }, 'too-few-tasks'],
  ] as const) assert.deepEqual([judge(trial(rows, over)).verdict, judge(trial(rows, over)).reason], ['not-evaluable', reason]);
});

test('going back never brings back what was withdrawn', () => {
  const gone = new Set<string>(), s = new Suggestions((m) => !gone.has(m), () => V);
  for (const [id, memories] of [['v1', ['m1']], ['v2', ['m2']], ['v3', ['m2', 'm3']]] as const) assert.equal(s.activate({ id, memories, testedWith: V }, 'offer-for-admission', true), true);
  assert.equal(s.active()?.id, 'v3');
  s.end('v3'); assert.equal(s.active()?.id, 'v2');
  // v2 rests on a memory that is withdrawn, so the return goes one further.
  gone.add('m2'); assert.equal(s.active()?.id, 'v1');
  gone.add('m1'); assert.equal(s.active(), null);
  assert.equal(new Suggestions(() => { throw new Error('authority down'); }, () => V).activate({ id: 'x', memories: ['m'], testedWith: V }, 'offer-for-admission', true), false);
});

test('a new product commit or model ends a suggestion for good', () => {
  for (const next of [{ ...V, productSha: OLD }, { ...V, model: 'local@2' }, { ...V, model: null }]) {
    let now: { productSha: string; model: string | null } = V;
    const s = new Suggestions(() => true, () => now);
    s.activate({ id: 'v1', memories: ['m1'], testedWith: V }, 'offer-for-admission', true);
    now = next; assert.equal(s.active(), null);
    now = V; assert.equal(s.active(), null, 'it does not come back with the old version');
    assert.equal(s.activate({ id: 'v2', memories: ['m1'], testedWith: next }, 'offer-for-admission', true), false);
  }
});

test('a request says what is measured, what it may be used for, and keeps its fingerprint across commits', () => {
  const at = (sha: string, over = {}) => only([1, 2].map((n) => signal(n, { productSha: sha })), { productSha: sha, ...over }), d = at(PIN);
  assert.deepEqual([d.acceptance, d.rights], [mechanism('unit-loss').acceptance, { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'denied', training: 'denied' }]);
  assert.ok(d.fingerprint === at(OLD).fingerprint && d.id !== at(OLD).id && d.fingerprint !== only([1, 2].map((n) => signal(n, { domain: 'other' }))).fingerprint);
  for (const acceptance of [undefined, { ...d.acceptance, metric: ' ' }, { ...d.acceptance, value: NaN }, { ...d.acceptance, cases: 0 }, { ...d.acceptance, direction: 'better' }])
    assert.deepEqual(none([signal(1), signal(2)], { mechanisms: [mechanism('unit-loss', { acceptance: acceptance as never })] }), { 'not-measurable': 2 });
  assert.deepEqual(none([signal(1), signal(2)], { mechanisms: [mechanism('unit-loss', { acceptance: { ...d.acceptance, metric: 'at 42.7 kN' } })] }), { 'leaked-answer': 2 });
});

test('only an admitted offer becomes active', () => {
  const s = new Suggestions(() => true, () => V);
  for (const verdict of ['no-improvement', 'regression', 'catastrophic-regression', 'not-evaluable'] as const) assert.equal(s.activate({ id: 'a', memories: ['m'], testedWith: V }, verdict, true), false);
  assert.equal(s.activate({ id: 'a', memories: ['m'], testedWith: V }, 'offer-for-admission', false), false);
  assert.equal(s.activate({ id: 'a', memories: [], testedWith: V }, 'offer-for-admission', true), false);
  assert.equal(s.active(), null);
});

// ------------------------------------------------------------------ the product's gap finder

const facts = (task: string) => { const { source: _s, domain: _d, productSha: _p, task: _t, pull: _u, standard: _e, ...rest } = signal(Number(task.slice(-1))); return rest; };

test('only research requests with known facts become signals', () => {
  const r = (kind: string, evidence: string[], schema = 'sceno.intelligence.research-request/v0') => ({ schema, kind, capability: 'export', level: 1, evidence });
  const found = fromCurriculum([r('research', ['task-1', 'task-2', 'unknown']), r('wait', ['task-3']), r('research', ['task-4'], 'other/v9')], PIN, (t) => (t === 'unknown' ? null : facts(t)));
  assert.deepEqual(found.map((s) => s.task), ['task-1', 'task-2']);
  assert.deepEqual(only(found).domain, 'export');
});

test('the pinned product gap finder feeds the queue', async (t) => {
  const load = await productModules(t);
  if (!load) return t.skip('set SCENO_PRODUCT_PATH to a clone that holds the pinned commit');
  const { discoverGaps, routeResearch } = await load('curriculum') as { discoverGaps: (i: object) => object; routeResearch: (r: object, c: object) => [] };
  const curriculum = { schema: 'sceno.intelligence.curriculum/v0', capabilities: [{ id: 'export', levels: 1, requires: [] }], mastery: { threshold: 0.8, minTasks: 3 }, approvedSources: ['spec'] };
  const digest = hex('generation'), tasks = [1, 2, 3].map((n) => ({ id: `task-${n}`, capability: 'export', level: 1, introducedRound: 2 }));
  const report = discoverGaps({ curriculum, generation: { digest, round: 1, entries: [] }, approved: [digest], entries: [], tasks, results: tasks.map((t, i) => ({ generation: digest, task: t.id, passed: i === 2 })) });
  const d = only(fromCurriculum(routeResearch(report, curriculum), PIN, facts));
  assert.deepEqual([d.domain, d.occurrences], ['export', 2]);
});

test('within one severity a returned failure comes first, then the more frequent one', () => {
  // Enough domains that an order by ID alone would not pass by chance.
  const many = [0, 1, 2, 3, 4, 5].flatMap((d) => [...Array(d + 2).keys()].map((n) => signal(d * 10 + n, { domain: `domain-${d}` })));
  assert.deepEqual(buildQueue(input(many)).drafts.map((d) => d.domain), [5, 4, 3, 2, 1, 0].map((d) => `domain-${d}`));
  const correction = { mechanism: 'unit-loss', domain: 'domain-1', deficit: 'no-primary-source', receipt: hex('fix'), productSha: PIN, at: 1 } as const;
  assert.deepEqual(buildQueue(input(many, { corrections: [correction] })).drafts.map((d) => d.domain).slice(0, 2), ['domain-1', 'domain-5']);
});

test('a new product commit is a new question, and whoever raised a gap may not test the answer', () => {
  const at = (sha: string) => only([1, 2].map((n) => signal(n, { productSha: sha })), { productSha: sha });
  assert.notEqual(at(PIN).id, at(OLD).id);
  assert.deepEqual(at(PIN).counterexample.notBy, ['checker', 'runner']);
});

test('a sealed answer hidden in the name of a standard is stopped too', () => {
  for (const standard of [{ name: '42.7-kn', edition: '2024' }, { name: 'load', edition: '42.7-kn' }]) assert.deepEqual(none([signal(1, { standard }), signal(2, { standard })]), { 'leaked-answer': 2 });
});

test('unplanned results void a trial, and a suggestion cannot be replaced under its own name', () => {
  const t = trial([[F, T], [F, T], [F, T], [F, T]]);
  assert.equal(judge({ ...t, results: [...t.results, { task: 'extra', safety: false, baseline: false, candidate: true }] }).reason, 'results-incomplete');
  const s = new Suggestions(() => true, () => V);
  s.activate({ id: 'v1', memories: ['m1'], testedWith: V }, 'offer-for-admission', true);
  assert.equal(s.activate({ id: 'v1', memories: ['m9'], testedWith: V }, 'offer-for-admission', true), false);
  assert.deepEqual(s.active()?.memories, ['m1']);
});

test('restoring an availability signal cannot reactivate a withdrawn suggestion', () => {
  const usable = new Set(['previous-memory', 'current-memory']);
  const versions = { productSha: 'a'.repeat(40), model: 'fixture-model' };
  const suggestions = new Suggestions((memory) => usable.has(memory), () => versions);
  assert.equal(suggestions.activate({ id: 'previous', memories: ['previous-memory'], testedWith: versions }, 'offer-for-admission', true), true);
  assert.equal(suggestions.activate({ id: 'current', memories: ['current-memory'], testedWith: versions }, 'offer-for-admission', true), true);
  usable.delete('current-memory');
  assert.equal(suggestions.active()?.id, 'previous');
  usable.add('current-memory');
  assert.equal(suggestions.active()?.id, 'previous');
  assert.equal(suggestions.activate({ id: 'unavailable', memories: ['unknown-memory'], testedWith: versions }, 'offer-for-admission', true), false);
  usable.add('unknown-memory');
  assert.equal(suggestions.active()?.id, 'previous');
});
