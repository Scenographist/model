import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EvaluationRefused } from '../../src/evaluation/contracts/index.ts';
import { currentReadiness } from '../../src/evaluation/readiness/index.ts';
import { reportTrials } from '../../src/evaluation/trials/index.ts';
import { BUNDLE_SCHEMA, latency, money, redact, render, SAMPLE_NOW, sampleAssignment, sampleBundle, sampleReceipt, summarise, validateBundle, writeReport, type Approval, type Assignment, type Bundle, type Only, type Receipt, type Summary } from '../../src/reporting/index.ts';
import { main } from '../../src/reporting/main.ts';
import { codes, refusedWith } from '../evaluation/contracts/helpers.ts';
import { failFirst, privateTasks, setup } from '../evaluation/trials/helpers.ts';

const approval: Approval = sampleBundle().approvals[0]!;
const bundle = (assignments: Assignment[], receipts: Receipt[], over: Partial<Bundle> = {}): Bundle => ({ schema: BUNDLE_SCHEMA, assignments, receipts, approvals: [approval], milestones: [], ...over });
const sum = (b: Bundle, only: Only = {}): Summary => summarise({ bundle: b, readiness: currentReadiness(), now: SAMPLE_NOW, only });
const [a, b, c] = ['a', 'b', 'c'].map((x) => sampleAssignment(x)) as [Assignment, Assignment, Assignment];
const cost = (micros: number, currency = 'USD') => ({ cost: { micros, currency, priceSource: 'invented-prices', pricedAt: '2026-01-05T00:00:00Z' } });

test('the sample totals recompute from its receipts', () => {
  const raw = sampleBundle(), s = sum(raw), once = [...new Map(raw.receipts.map((r) => [r.id, r])).values()];
  assert.deepEqual(validateBundle(raw), []);
  assert.deepEqual([s.totals.assigned, s.totals.receipts, s.totals.repeatedDeliveries, s.totals.unmetered], [102, 100, 1, 1]);
  assert.deepEqual(s.totals.missing, ['routine-invented-large-22', 'routine-invented-large-23', 'routine-invented-large-24']);
  for (const currency of ['USD', 'EUR']) assert.equal(s.totals.costs.filter((x) => x.currency === currency).reduce((n, x) => n + x.micros, 0), once.reduce((n, r) => n + (r.cost?.currency === currency ? r.cost.micros : 0), 0));
  const g = s.groups.find((x) => x.taskClass === 'routine' && x.model.id === 'invented-small')!;
  // 24 tasks: one passes on its second attempt, one times out. 25 attempts at 0.02 over 23 accepted.
  assert.deepEqual([g.firstPass.met, g.accepted.met, g.attempts, g.outcomes.timeout], [22, 23, 25, 1]);
  assert.deepEqual(g.costPerAccepted, { micros: (25 * 20_000) / 23, currency: 'USD', accepted: 23 });
  const n = s.groups.find((x) => x.taskClass === 'numerical')!;
  assert.deepEqual([n.geometry.tp, n.geometry.fp, n.geometry.tn, n.geometry.fn], [80, 6, 100, 1]);
  assert.deepEqual([n.receiver.material, n.temporalErrorMs.worst, n.reviewMinutes.total], [{ met: 50, of: 60, rate: 50 / 60 }, 2, 102]);
});

test('cost per accepted counts failed attempts and is N/A whenever it would mislead', () => {
  const per = (as: Assignment[], rs: Receipt[], over?: Partial<Bundle>) => sum(bundle(as, rs, over)).groups[0]!.costPerAccepted;
  assert.deepEqual(per([a, b], [sampleReceipt('a', 1, 'pass', cost(10)), sampleReceipt('b', 1, 'fail', cost(30))]), { micros: 40, currency: 'USD', accepted: 1 });
  assert.deepEqual(per([a], [sampleReceipt('a', 1, 'fail', cost(0))]), { notAvailable: ['nothing-accepted'] });
  assert.deepEqual(per([a, b], [sampleReceipt('a'), sampleReceipt('b', 1, 'fail', { cost: null })]), { notAvailable: ['cost-not-metered'] });
  assert.deepEqual(per([a, b], [sampleReceipt('a')]), { notAvailable: ['receipts-missing'] });
  assert.deepEqual(per([a], [sampleReceipt('a', 1, 'fail'), sampleReceipt('a', 3)]), { notAvailable: ['nothing-accepted', 'receipts-missing'] });
  assert.deepEqual(per([a, b], [sampleReceipt('a'), sampleReceipt('b', 1, 'pass', cost(5, 'EUR'))]), { notAvailable: ['mixed-currency'] });
  // Work on an invalid run is shown apart.
  const s = sum(bundle([a, b], [sampleReceipt('a', 1, 'pass', cost(10)), sampleReceipt('b', 1, 'contaminated', cost(90))])).groups[0]!;
  assert.deepEqual([s.costPerAccepted, s.costs[0]!.micros, s.costs[0]!.invalidMicros, s.firstPass.of], [{ micros: 10, currency: 'USD', accepted: 1 }, 100, 90, 2]);
  const html = render(sum(bundle([a], [sampleReceipt('a', 1, 'fail', cost(0))])));
  assert.match(html, /N\/A<\/span> <small>nothing accepted/);
  assert.equal(money(500, 'USD'), '0.00050 USD');
  assert.equal(money(0, 'USD'), '0.00 USD');
});

test('a receipt delivered twice counts once, and a changed or competing one is refused', () => {
  const r = sampleReceipt('a', 1, 'pass', cost(10)), twice = sum(bundle([a], [r, structuredClone(r)]));
  assert.deepEqual([twice.totals.receipts, twice.totals.costs[0]!.micros, twice.groups[0]!.accepted.met], [1, 10, 1]);
  assert.deepEqual(codes(validateBundle(bundle([a], [r, { ...r, outcome: 'fail' }]))), ['receipt-changed']);
  assert.deepEqual(codes(validateBundle(bundle([a], [r, { ...r, id: 'other' }]))), ['attempt-reported-twice']);
});

test('acceptance needs a pass, another person and a current approval', () => {
  const accepted = (r: Partial<Receipt>, ap: Partial<Approval> | null = {}, at: Assignment = a) => { const g = sum(bundle([at], [sampleReceipt('a', 1, r.outcome ?? 'pass', r)], { approvals: ap ? [{ ...approval, ...ap }] : [] })).groups[0]!; return [g.accepted.met, g.approvalLapsed, g.tasks[0]!.approval]; };
  assert.deepEqual(accepted({}), [1, 0, 'current']);
  assert.deepEqual(accepted({ review: { by: 'mock-producer', decision: 'accept', minutes: 1 } }), [0, 0, 'current']);
  assert.deepEqual(accepted({ outcome: 'fail', review: { by: 'reviewer', decision: 'accept', minutes: 1 } }), [0, 0, 'current']);
  assert.deepEqual(accepted({}, null), [0, 1, 'removed']);
  assert.deepEqual(accepted({}, { revokedAt: '2026-01-09T00:00:00Z' }), [0, 1, 'revoked']);
  assert.deepEqual(accepted({}, { expiresAt: '2026-01-10T00:00:00Z' }), [0, 1, 'expired']);
  assert.deepEqual(accepted({}, { commit: 'b'.repeat(40) }), [0, 1, 'other-commit']);
  assert.deepEqual(accepted({}, { at: '2026-02-01T00:00:00Z' }), [0, 1, 'not-yet']);
  assert.deepEqual(accepted({}, {}, { ...a, approval: null }), [0, 1, 'none']);
});

test('a mandatory failure shows whatever else passed and whatever is filtered', () => {
  const s = sum(sampleBundle(), { class: 'routine' });
  assert.ok(s.groups.every((g) => g.taskClass === 'routine'));
  assert.deepEqual(s.mandatory.map((m) => [m.task, m.state]), [['security-small-7', 'fail']]);
  assert.match(render(s), /security-small-7/);
  // Passing the second time does not remove it, and neither does losing the receipt.
  const sec = ['a', 'b'].map((x) => sampleAssignment(x, { taskClass: 'security' }));
  assert.deepEqual(sum(bundle(sec, [sampleReceipt('a', 1, 'fail'), sampleReceipt('a', 2)])).mandatory.map((m) => m.state), ['fail', 'missing']);
  assert.ok(!('rate' in s.totals) && !JSON.stringify(s.totals).includes('rate'), 'no combined pass rate exists');
  assert.throws(() => sum(sampleBundle(), { colour: 'red' } as Only), refusedWith('dimension'));
});

test('missing attempts, rejected passes and trial failures are all on the mandatory list', () => {
  const sec = sampleAssignment('a', { taskClass: 'security' }), states = (rs: Receipt[]) => sum(bundle([sec], rs)).mandatory.map((m) => [m.state, m.attempt]);
  assert.deepEqual(states([sampleReceipt('a', 2)]), [['missing', 1]]);
  assert.deepEqual(states([sampleReceipt('a', 1, 'pass', { review: { by: 'reviewer', decision: 'reject', minutes: 1 } })]), [['rejected-in-review', 1]]);
  assert.deepEqual(states([sampleReceipt('a')]), []);
  const trials = reportTrials(setup({ reg: privateTasks(3), edit: () => failFirst('security', 1) }).input), s = summarise({ bundle: bundle([], []), readiness: currentReadiness(), trials, now: SAMPLE_NOW });
  assert.deepEqual(s.mandatory.map((m) => [m.from, m.task]), [['trials', 'one-baseline/security-1']]);
  assert.ok(render(s).includes('one-baseline/security-1') && !render(redact(s)).includes('security-1'));
});

test('a later failure undoes an earlier acceptance', () => {
  const met = (...rs: Receipt[]) => sum(bundle([a], rs)).groups[0]!.accepted.met;
  assert.equal(met(sampleReceipt('a'), sampleReceipt('a', 2, 'fail', { review: { by: 'reviewer', decision: 'reject', minutes: 1 } })), 0);
  assert.equal(met(sampleReceipt('a'), sampleReceipt('a', 2, 'skipped')), 1, 'an invalid run decides nothing');
});

test('a filter value is checked, so it cannot carry a name into a shared copy', () => {
  for (const only of [{ device: 'private-box' }, { class: 'project-name' }, { model: 'gpu.acme.ai' }, { commit: 'main' }]) assert.throws(() => sum(sampleBundle(), only), refusedWith('dimension-value'));
  const named = bundle([sampleAssignment('a', { model: { ...a.model, quantization: 'client-tuned' } })], []);
  assert.ok(!JSON.stringify(redact(sum(named))).includes('client-tuned'));
});

test('oversized and deeply nested input is refused', () => {
  let deep: unknown = 1;
  for (let i = 0; i < 20_000; i++) deep = [deep];
  assert.ok(codes(validateBundle(bundle([a], [{ ...sampleReceipt('a'), at: deep } as unknown as Receipt]))).includes('receipt'));
  assert.deepEqual(codes(validateBundle(bundle([a], Array.from({ length: 50_001 }, () => sampleReceipt('a'))))), ['too-large']);
});

test('a run cut off at its limit is a lower bound, not a time', () => {
  const done = (ms: number) => ({ ms, censored: false }), cut = (ms: number) => ({ ms, censored: true });
  assert.deepEqual(latency([done(10), done(20), cut(30)]), { runs: 3, censored: 1, p50: { ms: 20, atLeast: false }, p95: { ms: 30, atLeast: true } });
  assert.deepEqual(latency([cut(5), done(10), done(20)]).p50, { ms: 10, atLeast: true });
  assert.deepEqual(latency([]), { runs: 0, censored: 0, p50: null, p95: null });
  const t = sampleReceipt('a', 1, 'timeout');
  assert.deepEqual(codes(validateBundle(bundle([a], [{ ...t, latency: { ...t.latency!, censored: false } }]))), ['timeout-not-censored']);
});

test('anything not measured says so, with its denominator', () => {
  const none = { schemaValid: null, tests: null, citations: null, reruns: null, latency: null, tokens: null, peakMemoryBytes: null, cost: null } as const;
  const g = sum(bundle([a, b, c], [sampleReceipt('a', 1, 'pass', none), sampleReceipt('b')])).groups[0]!;
  assert.deepEqual([g.assigned, g.withReceipt, g.tests.runs, g.tokens.runs, g.schemaValid.of, g.energyJoules.total, g.geometry.precision], [3, 2, 1, 1, 1, null, null]);
  const empty = sum(bundle([], []));
  assert.deepEqual([empty.groups, empty.totals.assigned], [[], 0]);
  assert.match(render(empty), /No tasks have been assigned/);
  assert.ok(!/NaN|undefined|Infinity/.test(render(empty) + render(sum(sampleBundle()))));
});

test('models, devices, revisions, runtimes and evidence stay in separate groups', () => {
  const variants = [a, { ...b, model: { ...b.model, quantization: 'q4' } }, { ...c, device: { kind: 'cpu' as const, name: 'cpu' } }, sampleAssignment('d', { commit: 'd'.repeat(40) }), sampleAssignment('e', { runtime: { name: 'mock-runtime', version: '2' } }), sampleAssignment('f', { evidenceClass: 'measured', device: { kind: 'cpu', name: 'cpu' } })];
  assert.equal(sum(bundle(variants, [])).groups.length, 6);
  assert.equal(sum(bundle(variants, []), { device: 'cpu' }).groups.length, 2);
  assert.deepEqual(codes(validateBundle(bundle([sampleAssignment('m', { evidenceClass: 'measured' })], []))), ['mock-marked-measured']);
});

test('hostile labels, extra fields and private details are refused without being repeated', () => {
  const bad = ['<script>alert(1)</script>', '../../etc', 'a b', '10.0.0.12', 'db.example.internal', 'db1.CORP', 'gpu.acme.ai', 'localhost', 'localhost:8080', 'fe80::1', 'ip-10-0-0-12', 'gpu.example.com:8080', 'sk-ABCDEF', 'hf_abc', 'AIzaSyA', 'glpat-abc', `x${'a1'.repeat(16)}`, 'person@example.com', ['', 'home', 'person', 'file'].join('/'), ''];
  for (const v of bad) {
    const e = validateBundle(bundle([sampleAssignment('a', { purpose: v })], []));
    assert.deepEqual(codes(e), ['label'], v);
    if (v) assert.ok(!JSON.stringify(e).includes(v));
  }
  assert.deepEqual(validateBundle(bundle([sampleAssignment('a', { model: { ...a.model, id: 'invented-1.5b' } })], [])), []);
  const extra = validateBundle(bundle([a], [{ ...sampleReceipt('a'), 'secret prompt text': 1 } as unknown as Receipt]));
  assert.ok(extra.length && !JSON.stringify(extra).includes('secret prompt text'));
  assert.deepEqual(codes(validateBundle(bundle([a], [sampleReceipt('a', 1, 'pass', { commit: 'c'.repeat(40) })]))), ['stale-commit']);
  assert.deepEqual(codes(validateBundle(bundle([a], [sampleReceipt('zz')]))), ['unassigned']);
  // The page escapes even what validation would have stopped.
  const s = sum(sampleBundle()), html = render({ ...s, groups: s.groups.map((g) => ({ ...g, purpose: '<img src=x onerror="x">\'`' })) });
  assert.ok(!html.includes('<img') && html.includes('&#60;img'));
});

test('the dashboard shows each area by class and refuses any other shape of trial report', () => {
  const trials = reportTrials(setup({ edit: () => failFirst('ci', 5) }).input), show = (t: unknown) => summarise({ bundle: bundle([], []), readiness: currentReadiness(), trials: t as typeof trials, now: SAMPLE_NOW });
  const html = render(show(trials)), from = html.slice(html.indexOf('By area and class'));
  assert.ok(from.includes('15 of 20') && from.includes('sealed') && !from.includes(`of ${20 * 7}`));
  const c = trials.candidates[0]!, edit = (over: object) => ({ ...trials, candidates: [{ ...c, ...over }] }), found = (t: unknown) => { try { show(t); return []; } catch (e) { return (e as EvaluationRefused).found.map((p) => p.code); } };
  assert.deepEqual(found(trials), []);
  // The first shape pooled the classes of an area and named none.
  assert.deepEqual(found({ ...trials, schema: 'sceno.model.trial-report/v1' }), ['trial-report-schema']);
  assert.deepEqual(found(edit({ areas: c.areas.map(({ taskClass: _, ...a }) => a) })), ['trial-report-schema']);
  assert.deepEqual(found(edit({ areas: c.areas.slice(1) })), ['areas-do-not-add-up']);
  assert.deepEqual(found(edit({ areas: [...c.areas, c.areas[0]!] })), ['trial-report-rows', 'areas-do-not-add-up']);
  assert.deepEqual(found(edit({ rate: 0.9 })), ['classes-pooled']);
  assert.deepEqual(found(edit({ split: 'public and sealed' })), ['trial-report-schema']);
  assert.deepEqual(found(edit({ classes: c.classes.map((x) => (x.taskClass === 'ci' ? { ...x, rate: 1 } : x)) })), ['trial-report-rates']);
});

test('the page asks for nothing outside itself', () => {
  const html = render(sum(sampleBundle()));
  assert.ok(!/<script|<link|<img|<iframe|@import|url\(|https?:|\bon\w+=/i.test(html));
  assert.match(html, /default-src 'none'/);
});

test('readiness, trials, milestones and historical levels are separate views', () => {
  const trials = reportTrials(setup({ reg: privateTasks(3) }).input), s = summarise({ bundle: sampleBundle(), readiness: currentReadiness(), trials, now: SAMPLE_NOW }), html = render(s);
  const at = ['Product readiness, L0 to L5', 'Comparative trials', 'Delivery milestones', 'Historical levels'].map((h) => html.indexOf(`<h2>${h}</h2>`));
  assert.ok(at.every((x, i) => x > (at[i - 1] ?? 0)));
  assert.equal(s.historical, null);
  assert.ok(html.includes('too-few-trials') && html.includes('This report qualifies nothing'));
  assert.ok(s.readiness.gates.every((g) => g.state === 'blocked'), 'finished milestones do not move a gate');
});

test('a shared copy holds no name that was not allowed', () => {
  const trials = reportTrials(setup({ reg: privateTasks(3) }).input), s = summarise({ bundle: sampleBundle(), readiness: currentReadiness(), trials, now: SAMPLE_NOW, only: { purpose: 'pilot-rehearsal' } });
  const text = (allow?: Set<string>) => { const r = redact(s, allow); return JSON.stringify(r) + render(r); };
  const names = ['invented-small', 'invented-large', 'security-small-7', 'sample-approval-2', 'invented-prices', 'pilot-rehearsal', 'mock-runtime', 'mock-device', 'invented-milestone', 'product-owner', 'mock-producer', 'reviewer"', a.commit, a.commit.slice(0, 12), a.model.digest.slice(0, 12), s.inputDigest];
  for (const n of names) assert.ok(!text().includes(n), n);
  assert.ok(text(new Set(['invented-small'])).includes('invented-small') && !text(new Set(['invented-small'])).includes('invented-large'));
  const r = redact(s);
  assert.deepEqual([r.mandatory.length, r.totals.accepted, r.groups.length], [s.mandatory.length, s.totals.accepted, s.groups.length]);
});

test('files are written privately, once, and never inside a checkout', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'report-')), dir = join(root, 'out'), s = sum(sampleBundle());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeReport(dir, s);
  assert.deepEqual(readdirSync(dir).sort(), ['report.html', 'shared-report.html', 'shared-summary.json', 'summary.json']);
  assert.equal(statSync(join(dir, 'report.html')).mode & 0o077, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')), JSON.parse(JSON.stringify(s)));
  assert.throws(() => writeReport(dir, s), refusedWith('output-exists'));
  assert.throws(() => writeReport(join(import.meta.dirname, 'out'), s), EvaluationRefused);
  assert.equal(render(s), render(sum(sampleBundle())));
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {});
  assert.equal(main(['--sample', join(root, 'two'), '--only', 'class=security']), 0);
  assert.equal(main([join(root, 'nothing.json'), join(root, 'three')]), 1);
  assert.deepEqual([main([]), main(['--sample', join(root, 'x'), '--only', 'class'])], [2, 2]);
});

test('a later receipt cannot count as accepted across an unreported attempt', () => {
  const group = sum(bundle([a], [sampleReceipt('a', 2)])).groups[0]!;
  assert.equal(group.withReceipt, 1);
  assert.equal(group.accepted.met, 0);
  assert.equal(group.approvalLapsed, 0);
  assert.deepEqual(group.costPerAccepted, { notAvailable: ['nothing-accepted', 'receipts-missing'] });
});
