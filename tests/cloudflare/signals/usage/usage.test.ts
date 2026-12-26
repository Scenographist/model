import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { amount, divide, money, parse, quantity, show, split } from '../../../../src/cloudflare/signals/usage/amount.ts';
import { FACTS, METERS, OWNER, PERIOD, REFS, rule, DAY } from '../../../../src/cloudflare/signals/usage/fixtures.ts';
import { checkRates, rateFor, RATES, type Metric, type Rate } from '../../../../src/cloudflare/signals/usage/rates.ts';
import { Alerts, checkBudget, detect, type Sample } from '../../../../src/cloudflare/signals/usage/signals.ts';
import { allocate, billed, costPerTask, estimate, forProject, latest, measure, price, total, type Charge, type Line, type Meter, type Task } from '../../../../src/cloudflare/signals/usage/usage.ts';

const day = (s: string): number => Date.parse(`${s}T00:00:00.000Z`);
const rate = (metric: Metric, from = '2027-01-10', to = '2027-02-09', since = '2026-03-10'): Rate => { const r = rateFor(metric, day(from), day(to), since); assert.ok(typeof r !== 'string', String(r)); return r; };
const cost = (metric: Metric, q: string): string => money(price(quantity(q), rate(metric)));
const line = (o: Partial<Line> = {}): Line => ({ metric: 'workers.requests', basis: 'estimated', currency: 'USD', amount: amount('1'), bound: 'exact', coverage: 'complete', rateId: 'x', notes: [], ...o });
const measured = (metric: Metric, meters: readonly Meter[] = METERS, resources = [...new Set(meters.filter((m) => m.metric === metric).map((m) => m.resourceRef))]) => measure(metric, meters, PERIOD, resources, PERIOD.to);

test('numbers are exact, and a number that does not fit is refused', () => {
  assert.equal(amount('0.1') + amount('0.2'), amount('0.3'));
  assert.equal(quantity('12.5'), 12_500_000n);
  for (const bad of ['', '1e3', '.5', '01', '1,5', '+1', 'NaN', '0.0000001', '1 ', '9'.repeat(19)]) assert.throws(() => quantity(bad), /USAGE_NUMBER/, bad);
  assert.deepEqual([5n, 15n, 25n, -5n, -15n, 14n].map((n) => divide(n, 10n)), [0n, 2n, 2n, 0n, -2n, 1n], 'half to even');
  assert.deepEqual([money(amount('1.99999')), money(amount('-0.5')), money(amount('-0.50001')), show(5n, 6), show(1_234n, 3, 0)], ['1.9999', '-0.5000', '-0.5001', '0.000005', '1'], 'never above the true amount');
  assert.equal(parse('-1.5', 2), -150n);
});

test('the examples of the published price pages come out the same', () => {
  // docs/workers/platform/pricing.mdx, examples 1, 3, 4 and 5, without the $5 plan fee.
  assert.deepEqual([cost('workers.requests', '15000000'), cost('workers.cpu-ms', '105000000')], ['1.5000', '1.5000']);
  assert.equal(cost('workers.cpu-ms', '129600000'), '1.9920');
  assert.deepEqual([cost('workers.requests', '100000000'), cost('workers.cpu-ms', '700000000')], ['27.0000', '13.4000']);
  assert.equal(cost('workers.cpu-ms', '140000000'), '2.2000');
  // docs/r2/pricing.mdx: 1,000 GB-months at the new price, $18.315 there shown as $18.32, and 300 million reads.
  assert.equal(money(price(quantity('1000'), rate('r2.storage-standard', '2027-01-10', '2027-02-09', '2027-01-05'))), '18.3150');
  assert.equal(cost('r2.class-b', '300000000'), '104.4000');
  // partials/workers/queues_pricing.mdx: ((messages × 3) − 1,000,000) / 1,000,000 × $0.40 for one million messages.
  assert.equal(cost('queues.operations', '3000000'), '0.8000');
});

test('the edge of the free quantity: nothing, one unit, and rounding up', () => {
  assert.deepEqual(['0', '9999999', '10000000'].map((q) => cost('workers.requests', q)), ['0.0000', '0.0000', '0.0000']);
  assert.equal(show(price(quantity('10000001'), rate('workers.requests')), 15, 9), '0.000000300');
  // R2 bills the next whole unit: 1,000,001 above the free million is two million.
  assert.deepEqual([cost('r2.class-a', '1000000'), cost('r2.class-a', '1000001'), cost('r2.class-a', '2000001')], ['0.0000', '4.5000', '9.0000']);
  assert.deepEqual([cost('r2.storage-standard', '10'), cost('r2.storage-standard', '11.1')], ['0.0000', '0.0300']);
  assert.equal(cost('d1.storage', '5.5'), '0.3750', 'D1 is not rounded up');
});

test('a price holds only for the days its source covers', () => {
  const at = (m: Metric, from: string, to: string, since: string | null = '2026-03-10'): unknown => { const r = rateFor(m, day(from), day(to), since); return typeof r === 'string' ? r : r.price; };
  assert.equal(at('r2.storage-standard', '2027-01-10', '2027-02-09'), '0.015', 'an older subscription keeps its price');
  assert.equal(at('r2.storage-standard', '2027-01-10', '2027-02-09', '2027-01-02'), '0.0185');
  assert.equal(at('r2.storage-standard', '2027-03-15', '2027-03-30'), '0.0185');
  assert.equal(at('r2.storage-standard', '2027-03-01', '2027-03-31'), 'price-changes-in-period');
  assert.equal(at('r2.storage-standard', '2027-01-10', '2027-02-09', null), 'subscription-day-unknown');
  assert.equal(at('workers.requests', '2026-11-01', '2026-12-01'), 'price-not-dated', 'nobody read the price then');
  assert.equal(at('workers.requests', '2026-12-10', '2027-01-09'), 'price-not-dated', 'half a period is not enough');
  assert.equal(at('workers.requests', '2027-03-20', '2027-04-19'), 'price-not-dated', 'the price has to be read again');
  assert.equal(at('ai.neurons', '2027-01-10', '2027-02-09'), 'price-not-listed');
  checkRates(RATES);
  const r = RATES[0]!;
  assert.throws(() => checkRates([r, r]), /used twice/);
  assert.throws(() => checkRates([r, { ...r, id: 'b' }]), /overlap/);
  assert.throws(() => price(quantity('20000000'), { ...r, price: '0.000000001' }), /USAGE_RATES/);
});

test('repeats count once, a later revision wins, and one id for two things is not trusted', () => {
  const m = METERS[0]!, other = METERS[1]!;
  assert.deepEqual([measured('workers.requests', [m, other, { ...m }]).quantity, measured('workers.requests', [m, other, { ...m }]).notes], [quantity('15000000'), ['repeats-dropped']]);
  assert.equal(measured('workers.requests', [{ ...m, revision: 2, quantity: '10000000' }, m, other]).quantity, quantity('16000000'));
  const c = measured('workers.requests', [m, other, { ...m, quantity: '1' }]);
  assert.deepEqual([c.quantity, c.coverage, c.notes], [quantity('6000000'), 'partial', ['conflicting-meters']]);
  assert.deepEqual(latest([m, { ...m, quantity: '1' }]).conflicts, [m.id]);
  // A later revision settles a contradiction, in any order of arrival.
  const a = { ...m, quantity: '1' }, b = { ...m, quantity: '2' }, last = { ...m, revision: 2 };
  for (const all of [[a, b, last], [last, a, b], [a, last, b]]) assert.deepEqual([latest(all).items, latest(all).conflicts], [[last], []]);
});

test('a record that cannot be put in order or in a period is reported, and never disappears', () => {
  const m = METERS[0]!, other = METERS[1]!, no = undefined as never, clean = measured('workers.requests');
  const odd: Partial<Meter>[] = [{ revision: no }, { revision: NaN }, { revision: 1.5 }, { from: NaN }, { to: no }, { to: m.from }, { id: '' }, { quantity: 5 as never }, { quantity: '1e3' }, { final: no }, { metric: 'workers.other' as never }, { resourceRef: no }];
  for (const o of odd) {
    const r = measured('workers.requests', [m, other, { ...m, id: 'odd', ...o }], [REFS.stageApi, REFS.galleryApi]), e = estimate(r, PERIOD, { subscribedOn: '2026-03-10' });
    assert.deepEqual([r.quantity, r.coverage, r.notes, e.bound], [clean.quantity, 'partial', ['unreadable-meters'], 'unknown'], JSON.stringify(o));
  }
  assert.equal(measured('workers.cpu-ms', [...METERS, { ...m, id: 'odd', revision: NaN }]).coverage, 'complete', 'it names another metric');

  const c: Charge = { id: 'c', revision: 1, metric: 'workers.requests', resourceRef: null, period: PERIOD, currency: 'USD', amount: '1.50', state: 'invoiced' };
  const wrong: Partial<Charge>[] = [{ revision: no }, { revision: NaN }, { period: { from: NaN, to: NaN } }, { period: no }, { amount: 70 as never }, { amount: '70,0' }, { metric: 'other' as never }, { state: 'paid' as never }, { currency: no }];
  for (const o of wrong) { const b = billed([c, { ...c, id: 'odd', ...o }], PERIOD, true); assert.deepEqual([b.lines.length, b.coverage, b.notes, b.unreadable], [1, 'partial', ['unreadable-charges'], [null]], JSON.stringify(o)); }
  assert.deepEqual([billed([null as never, c], PERIOD, true).unreadable, billed([c, { ...c, id: 'odd', revision: NaN, period: { from: PERIOD.to, to: PERIOD.to + DAY } }], PERIOD, true).coverage], [[null], 'complete'], 'one of another period does not count');
  assert.equal(total([line(), line({ bound: 'unknown' })]).bound, 'unknown');
});

test('missing usage is missing, a gap is partial, and an overlap is no number at all', () => {
  const m = METERS[0]!, half = PERIOD.from + 15 * DAY;
  assert.deepEqual([measured('workers.requests', [], [REFS.stageApi]).quantity, measured('workers.requests', [], [REFS.stageApi]).coverage], [null, 'missing']);
  const first = { ...m, id: 'a', to: half }, second = { ...m, id: 'b', from: half };
  assert.equal(measured('workers.requests', [first, second]).coverage, 'complete');
  assert.deepEqual([measured('workers.requests', [first]).coverage, measured('workers.requests', [second]).coverage, measured('workers.requests', [m], [REFS.stageApi, REFS.galleryApi]).coverage, measured('workers.requests', [m], [REFS.galleryApi]).coverage], ['partial', 'partial', 'partial', 'partial']);
  assert.deepEqual([measured('workers.requests', [first, { ...second, from: half - 1 }]).quantity, measured('workers.requests', [{ ...m, quantity: '-1' }]).quantity, measured('workers.requests', [{ ...m, from: m.from - 1 }]).quantity], [null, null, null]);
  const extra = measured('workers.requests', [m, METERS[1]!], [REFS.stageApi]);
  assert.deepEqual([extra.coverage, extra.notes], ['partial', ['unknown-resource']], 'the list of resources is out of date');
  assert.equal(measure('workers.requests', [first], PERIOD, [REFS.stageApi], PERIOD.to).lagMs, 15 * DAY);
});

test('an estimate from incomplete usage is a lower bound, and an unknown price is unknown', () => {
  const o = { subscribedOn: '2026-03-10' };
  const e = estimate(measured('workers.requests'), PERIOD, o);
  assert.deepEqual([money(e.amount!), e.bound, e.basis, e.rateId], ['1.5000', 'exact', 'estimated', 'workers.requests@2026-12-24']);
  assert.equal(estimate(measured('workers.requests', METERS.map((m) => ({ ...m, final: false }))), PERIOD, o).bound, 'at-least');
  const none = estimate(measured('workers.requests', [], [REFS.stageApi]), PERIOD, o);
  assert.deepEqual([none.amount, none.bound, none.notes], [null, 'unknown', ['usage-missing']]);
  const ai = estimate({ ...measured('workers.requests'), metric: 'ai.neurons' }, PERIOD, o);
  assert.deepEqual([ai.amount, ai.currency, ai.notes], [null, null, ['price-not-listed']]);
});

test('totals never mix kinds or currencies, and unknown lines stay visible', () => {
  assert.deepEqual([money(total([line(), line({ amount: amount('0.5') })]).amount!), total([line()]).bound], ['1.5000', 'exact']);
  const t = total([line(), line({ amount: null, currency: null, bound: 'unknown' })]);
  assert.deepEqual([money(t.amount!), t.bound, t.unknownLines, t.notes], ['1.0000', 'at-least', 1, ['lines-unknown']]);
  assert.deepEqual([total([line(), line({ currency: 'EUR' })]).amount, total([line(), line({ currency: 'EUR' })]).notes], [null, ['currency-mismatch']]);
  assert.deepEqual([total([]).amount, total([]).bound], [null, 'unknown'], 'nothing is not zero');
  assert.throws(() => total([line(), line({ basis: 'billed' })]), /USAGE_BASIS/);
});

test('late, open, repeated and foreign charges', () => {
  const c: Charge = { id: 'c', revision: 1, metric: 'workers.requests', resourceRef: null, period: PERIOD, currency: 'USD', amount: '1.50', state: 'invoiced' };
  assert.deepEqual([billed([], PERIOD).coverage, billed([], PERIOD).notes, total(billed([], PERIOD).lines).amount], ['missing', ['not-billed-yet'], null]);
  const open = billed([{ ...c, state: 'open' }], PERIOD);
  assert.deepEqual([open.coverage, total(open.lines).bound], ['partial', 'at-least']);
  // The invoice comes later with a higher revision and another amount.
  const late = billed([{ ...c, state: 'open' }, { ...c, revision: 2, amount: '1.75' }, { ...c, revision: 2, amount: '1.75' }], PERIOD, true);
  const waiting = billed([c], PERIOD);
  assert.deepEqual([waiting.coverage, waiting.notes], ['partial', ['period-not-closed']], 'one invoiced line does not show that the others are there');
  assert.deepEqual([money(total(late.lines).amount!), late.coverage, late.notes], ['1.7500', 'complete', ['repeats-dropped']]);
  const next = { from: PERIOD.from + DAY, to: PERIOD.to + DAY };
  assert.deepEqual([billed([{ ...c, period: next }], PERIOD).coverage, billed([c, { ...c, id: 'd', period: next }], PERIOD).coverage], ['missing', 'partial']);
  assert.equal(billed([{ ...c, currency: 'usd' }], PERIOD).lines[0]!.amount, null);
});

test('a shared charge is divided only by one agreed rule, and the parts add up', () => {
  const usage = { byProject: new Map([['stage', 9n], ['gallery', 6n]]), complete: true }, base = { line: { metric: 'workers.requests' as const, amount: amount('1.50'), bound: 'exact' as const }, period: PERIOD, owner: OWNER, usage };
  const show4 = (o: Partial<Parameters<typeof allocate>[0]>): [string | null, string, string | undefined][] => allocate({ ...base, rules: [rule('workers.requests')], ...o }).map((p) => [p.project, money(p.amount), p.notes[0]]);
  assert.deepEqual(show4({}), [['gallery', '0.6000', undefined], ['stage', '0.9000', undefined]]);
  assert.deepEqual(show4({ rules: [] }), [[null, '1.5000', 'no-rule']]);
  assert.deepEqual(show4({ rules: [rule('workers.requests'), rule('workers.requests', { id: 'b' })] }), [[null, '1.5000', 'rules-conflict']]);
  assert.deepEqual(show4({ rules: [rule('d1.storage')] }), [[null, '1.5000', 'no-rule']]);
  assert.deepEqual(show4({ rules: [rule('workers.requests', { from: PERIOD.from + 1 })] }), [[null, '1.5000', 'no-rule']]);
  assert.deepEqual(show4({ rules: [rule('workers.requests', { approvalRef: '' })] }), [[null, '1.5000', 'no-rule']]);
  assert.deepEqual(show4({ usage: { ...usage, complete: false } }), [[null, '1.5000', 'usage-incomplete']]);
  assert.deepEqual(show4({ usage: { byProject: new Map([['stage', 0n]]), complete: true } }), [[null, '1.5000', 'no-usage']]);
  assert.deepEqual(show4({ rules: [rule('workers.requests', { method: { kind: 'fixed-share', shares: { stage: 500_000, gallery: 300_000 } } })] }), [['gallery', '0.4500', undefined], ['stage', '0.7500', undefined], [null, '0.3000', 'outside-the-rule']]);
  assert.deepEqual(show4({ rules: [rule('workers.requests', { method: { kind: 'fixed-share', shares: { stage: 900_000, gallery: 300_000 } } })] }), [[null, '1.5000', 'rule-invalid']]);
  assert.deepEqual(show4({ line: { ...base.line, resourceRef: REFS.stageApi } }), [['stage', '1.5000', undefined]]);
  assert.deepEqual(show4({ line: { ...base.line, resourceRef: REFS.shared }, rules: [] }), [[null, '1.5000', 'resource-without-owner']], 'a shared resource belongs to nobody');
  assert.deepEqual(show4({ line: { ...base.line, resourceRef: REFS.shared } }), [[null, '1.5000', 'resource-without-owner']], 'a rule for a metric says nothing about one named resource');
  const half = { kind: 'fixed-share', shares: { stage: 500_000 } } as const;
  assert.deepEqual(show4({ line: { ...base.line, resourceRef: REFS.shared }, rules: [rule('workers.requests', { resourceRef: REFS.shared, method: half })] }), [['stage', '0.7500', undefined], [null, '0.7500', 'outside-the-rule']]);
  assert.deepEqual(show4({ line: { ...base.line, resourceRef: REFS.shared }, rules: [rule('workers.requests', { resourceRef: REFS.shared })] }), [[null, '1.5000', 'rule-invalid']]);
  assert.deepEqual(show4({ line: { ...base.line, amount: amount('-1.50') } }), [['gallery', '-0.6000', undefined], ['stage', '-0.9000', undefined]], 'a credit is divided like a cost');
  assert.deepEqual(show4({ line: { ...base.line, amount: null } }), []);
  // Thirds of one smallest unit too many: nothing is lost and nothing appears.
  for (const n of [0n, 1n, -100n, 2n, 100n, 10n ** 15n + 1n]) assert.equal(split(n, [1n, 1n, 1n]).reduce((a, b) => a + b, 0n), n);
  assert.throws(() => split(1n, [0n]), RangeError);
  const view = forProject(allocate({ ...base, rules: [] }), 'stage');
  assert.deepEqual(view, { own: [], hasUnallocated: true }, 'a project learns that something is unallocated, and not how much');
});

test('cost per verified task counts failed work and has no value without a result', () => {
  const t = (id: string, verified: boolean, cost: string | null, o: Partial<Task> = {}): Task => ({ id, revision: 1, verified, cost: cost === null ? null : amount(cost), currency: 'USD', ...o });
  const c = costPerTask([t('a', true, '1'), t('b', false, '2'), t('c', true, '0.50'), t('c', true, '0.50')]);
  assert.deepEqual([money(c.value!), c.state, c.denominator], ['1.7500', 'known', 2]);
  const zero = costPerTask([t('a', false, '3')]);
  assert.deepEqual([zero.value, zero.state, zero.reason, money(zero.numerator!)], [null, 'not-applicable', 'no-verified-task', '3.0000']);
  assert.equal(costPerTask([]).state, 'not-applicable');
  assert.deepEqual([costPerTask([t('a', true, '1'), t('a', true, '2')]).state, costPerTask([t('a', true, '1'), t('a', true, '2')]).reason], ['incomplete', 'conflicting-tasks']);
  const gap = costPerTask([t('a', true, '1'), t('b', false, null)]);
  assert.deepEqual([gap.value, gap.state, gap.missingCosts], [null, 'incomplete', 1]);
  assert.equal(costPerTask([t('a', true, '1'), t('b', true, '1', { currency: 'EUR' })]).reason, 'currency-mismatch');
  assert.equal(costPerTask([t('a', true, '1'), t('a', true, '2'), t('b', true, '1')]).state, 'incomplete');
  const lost = [t('a', true, '1'), t('b', false, '9', { revision: NaN })];
  assert.deepEqual([costPerTask(lost).reason, costPerTask(lost).missingCosts, costPerTask(lost.slice(1)).reason], ['costs-missing', 1, 'unreadable-tasks']);
});

test('missing data can show that a budget is reached, never that it is not', () => {
  const b = { currency: 'USD', amount: '10.00', alertAt: [50, 100] }, spent = (a: string, bound: 'exact' | 'at-least' = 'exact', currency = 'USD') => ({ currency, amount: amount(a), bound, unknownLines: 0, notes: [] });
  assert.deepEqual(checkBudget(spent('4.99'), b), { state: 'within', percent: null, reason: null });
  assert.deepEqual(checkBudget(spent('5.00'), b), { state: 'reached', percent: 50, reason: null });
  assert.deepEqual(checkBudget(spent('12', 'at-least'), b), { state: 'reached', percent: 100, reason: 'at-least' });
  assert.deepEqual(checkBudget(spent('4.99', 'at-least'), b), { state: 'unknown', percent: null, reason: 'data-incomplete' });
  assert.equal(checkBudget(total([]), b).state, 'unknown');
  assert.equal(checkBudget({ ...spent('12'), bound: 'unknown' }, b).state, 'unknown', 'a credit nobody assigned could lower it');
  assert.equal(checkBudget(spent('1', 'exact', 'EUR'), b).reason, 'currency-mismatch');
  for (const bad of [{ ...b, amount: '0' }, { ...b, alertAt: [] }, { ...b, alertAt: [80, 50] }, { ...b, alertAt: [0.5] }, { ...b, alertAt: [1_001] }]) assert.throws(() => checkBudget(spent('1'), bad), /USAGE_BUDGET/);
});

test('unusual usage needs enough finished windows of the same length', () => {
  const t = FACTS.thresholds.get('stage')!, s = (i: number, q: string | null, final = true): Sample => ({ from: -i * 100, to: -i * 100 + 100, quantity: q === null ? null : quantity(q), final });
  const old = ['1000', '1100', '900', '1000', '9000'].map((q, i) => s(i + 1, q));
  const state = (q: string | null, earlier = old, final = true): string => { const a = detect(s(0, q, final), earlier, t); return a.state === 'unknown' ? a.reason : a.state; };
  assert.deepEqual([state('1999'), state('2000'), state('5000')], ['usual', 'raised', 'raised']);
  assert.equal(state('5000', old.slice(0, 3)), 'too-few-samples');
  assert.equal(state('5000', [...old.slice(0, 3), s(1, '1'), s(4, null), s(5, '1000', false), { ...s(6, '1000'), to: -550 }]), 'too-few-samples', 'repeats, gaps, open and other windows are no samples');
  assert.deepEqual([state(null), state('5000', old, false)], ['window-missing', 'window-not-final']);
  const nothing = [1, 2, 3, 4].map((i) => s(i, '0'));
  assert.deepEqual([state('999', nothing), state('1000', nothing)], ['usual', 'new-usage']);
  assert.throws(() => detect(s(0, '1'), old, { ...t, minSamples: 1 }), /USAGE_THRESHOLDS/);
});

test('an alert comes once, then waits, and stays bounded', () => {
  const clock = new ManualClock(), a = new Alerts(clock), k = (occasion: string, subject = 'workers.requests') => ({ project: 'stage', signal: 'usage' as const, subject, occasion });
  assert.deepEqual([a.raise(k('1'), 1_000), a.raise(k('1'), 1_000), a.raise(k('2'), 1_000), a.raise(k('1', 'd1.rows-read'), 1_000)], ['new', 'repeat', 'cooldown', 'new']);
  clock.advance(1_000);
  assert.deepEqual([a.raise(k('2'), 1_000), a.raise(k('1'), 1_000)], ['new', 'repeat']);
  const b = (occasion: string) => ({ project: 'stage', signal: 'budget' as const, subject: 'estimate', occasion });
  assert.deepEqual([a.raise(b('p:50'), 1_000), a.raise(b('p:80'), 1_000), a.raise(b('p:80'), 1_000)], ['new', 'new', 'repeat']);
});
