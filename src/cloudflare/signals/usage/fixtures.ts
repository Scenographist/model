/** An invented account with two projects and one shared database. Every total below was added up by hand. */
import type { Clock } from '../../../core/clock.ts';
import { amount, quantity } from './amount.ts';
import { UsageInspector, usageBroker, type Facts, type UsageSource } from './inspect.ts';
import { METRICS, type Metric } from './rates.ts';
import type { Charge, Meter, Period, Rule } from './usage.ts';
import { digestJson } from '../../../core/digest.ts';

export const DAY = 86_400_000;
/** One billing period of 30 days that starts on a subscription day, not on the first of a month. */
export const PERIOD: Period = { from: Date.parse('2027-01-10T00:00:00.000Z'), to: Date.parse('2027-02-09T00:00:00.000Z') };
export const REFS = { stageApi: 'ref_usage-stage-api-0', stageDb: 'ref_usage-stage-db-00', galleryApi: 'ref_usage-gallery-api', shared: 'ref_usage-shared-db-0', stage: 'ref_usage-stage-project', gallery: 'ref_usage-gallery-project', approval: 'ref_usage-approval-001' } as const;
export const TARGETS: ReadonlyMap<string, string> = new Map([[REFS.stage, 'stage'], [REFS.gallery, 'gallery']]);
export const OWNER: ReadonlyMap<string, string> = new Map([[REFS.stageApi, 'stage'], [REFS.stageDb, 'stage'], [REFS.galleryApi, 'gallery']]);

const meter = (metric: Metric, resourceRef: string, q: string, o: Partial<Meter> = {}): Meter => ({ id: `${metric}:${resourceRef}`, revision: 1, metric, resourceRef, ...PERIOD, quantity: q, final: true, ...o });
/**
 * Requests: 9,000,000 + 6,000,000 = 15,000,000, so 5,000,000 above the included 10,000,000 cost $1.50.
 * CPU: 63,000,000 + 42,000,000 = 105,000,000 ms, so 75,000,000 above 30,000,000 cost $1.50.
 * Both are example 1 of the published price page. Rows written stay inside the included quantity.
 */
export const METERS: readonly Meter[] = [
  meter('workers.requests', REFS.stageApi, '9000000'), meter('workers.requests', REFS.galleryApi, '6000000'),
  meter('workers.cpu-ms', REFS.stageApi, '63000000'), meter('workers.cpu-ms', REFS.galleryApi, '42000000'),
  meter('d1.rows-written', REFS.stageDb, '1000000'), meter('d1.rows-written', REFS.shared, '2000000'),
];
export const CHARGES: readonly Charge[] = [
  { id: 'c1', revision: 1, metric: 'workers.requests', resourceRef: null, period: PERIOD, currency: 'USD', amount: '1.50', state: 'invoiced' },
  { id: 'c2', revision: 1, metric: 'workers.cpu-ms', resourceRef: null, period: PERIOD, currency: 'USD', amount: '1.50', state: 'invoiced' },
  { id: 'c3', revision: 1, metric: null, resourceRef: null, period: PERIOD, currency: 'USD', amount: '5.00', state: 'invoiced' },
];
export const rule = (metric: Metric, o: Partial<Rule> = {}): Rule => ({ id: `share-${metric}`, metric, ...PERIOD, approvalRef: REFS.approval, method: { kind: 'measured-share' }, ...o });

const HOUR = 3_600_000;
export const hour = (i: number): Period => ({ from: PERIOD.from + i * HOUR, to: PERIOD.from + (i + 1) * HOUR });
/** About a thousand requests an hour, a rise in hours 10 and 11, and another in hour 17. */
export const HOURLY: readonly Meter[] = [...Array.from({ length: 10 }, (_, i) => 1_000 + i), 9_000, 9_500, 1_000, 1_000, 1_000, 1_000, 1_000, 9_000].map((q, i) => meter('workers.requests', REFS.stageApi, String(q), { id: `h${i}`, ...hour(i) }));

export class FixtureUsage implements UsageSource {
  meterList: readonly Meter[] | null = METERS;
  chargeList: readonly Charge[] | null = CHARGES;
  closed = true;
  reads = 0;
  async meters(p: Period): Promise<readonly Meter[] | null> { this.reads++; return this.meterList?.filter((m) => !(m.from >= p.to || m.to <= p.from)) ?? null; }
  async charges(): ReturnType<UsageSource['charges']> { this.reads++; return this.chargeList && { items: this.chargeList, closed: this.closed }; }
}
const NOTHING = Object.fromEntries(Object.keys(METRICS).map((m) => [m, []])) as unknown as Record<Metric, readonly string[]>;
export const FACTS: Facts = {
  periods: [PERIOD], reports: { ...NOTHING, 'workers.requests': [REFS.stageApi, REFS.galleryApi], 'workers.cpu-ms': [REFS.stageApi, REFS.galleryApi], 'd1.rows-written': [REFS.stageDb, REFS.shared] }, owner: OWNER, rules: [rule('workers.requests'), rule('workers.cpu-ms')], subscribedOn: '2026-03-10',
  budgets: new Map([['stage', { currency: 'USD', amount: '2.00', alertAt: [50, 80, 100] }]]),
  thresholds: new Map([['stage', { minSamples: 4, ratioPercent: 200, minRise: quantity('1000'), cooldownMs: 6 * 3_600_000 }]]),
};
export function usageWorld(clock: Clock, facts: Partial<Facts> = {}) {
  const source = new FixtureUsage(), inspector = new UsageInspector({ source, facts: { ...FACTS, ...facts }, clock });
  return { source, inspector, broker: usageBroker(inspector, TARGETS, clock, (id) => `ref_${digestJson(['usage', id]).slice(0, 32)}`) };
}
export const usd = amount;
