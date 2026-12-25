/**
 * Published prices, as read on one day. They are fixtures for estimates, not a
 * contract and not the prices of any real account.
 */
import { Refusal } from '../../../core/refusal.ts';

export const METRICS = {
  'workers.requests': 'request', 'workers.cpu-ms': 'cpu-ms', 'd1.rows-read': 'row', 'd1.rows-written': 'row', 'd1.storage': 'gb-month', 'queues.operations': 'operation',
  'r2.storage-standard': 'gb-month', 'r2.class-a': 'operation', 'r2.class-b': 'operation', 'kv.keys-read': 'operation', 'kv.keys-written': 'operation', 'kv.storage': 'gb-month',
  /** Measured, but without a price here. Their cost is unknown, not zero. */
  'ai.neurons': 'neuron', 'logs.events': 'event',
} as const;
export type Metric = keyof typeof METRICS;

export interface Rate {
  readonly id: string;
  readonly metric: Metric;
  readonly currency: 'USD';
  /** Price of `per` units. */
  readonly price: string;
  readonly per: string;
  /** Free in each billing period, for the whole account. */
  readonly included: string;
  /** The billed quantity is rounded up to a multiple of this, or null. */
  readonly roundUpTo: string | null;
  /** `since` narrows a price to accounts that subscribed before or after a day. */
  readonly since: { readonly before?: string; readonly from?: string } | null;
  /** First and last day (UTC, last one excluded) for which the source supports this price. */
  readonly from: string;
  readonly to: string;
  readonly source: string;
}
/** The day the sources were read. Nothing is claimed about earlier days. */
export const READ_ON = '2026-12-24';
/** After this day someone must read the prices again. Until then an estimate ends as unknown. */
export const CHECK_BY = '2027-04-01';
export const RATES_SOURCE = { repository: 'cloudflare/cloudflare-docs', commit: '6cdcdb14a92307223ac579c9ccf0f36e0513b801', readOn: READ_ON, checkBy: CHECK_BY, plan: 'Workers Paid and R2 pay-as-you-go' } as const;

const DOCS = 'src/content/', MILLION = '1000000';
const rate = (metric: Metric, price: string, per: string, included: string, source: string, o: Partial<Rate> = {}): Rate => ({ id: `${metric}@${o.from ?? READ_ON}${o.since?.from ? '-new' : ''}`, metric, currency: 'USD', price, per, included, roundUpTo: null, since: null, from: READ_ON, to: CHECK_BY, source: DOCS + source, ...o });
const WORKERS = 'docs/workers/platform/pricing.mdx', D1 = 'partials/workers/d1-pricing.mdx', QUEUES = 'partials/workers/queues_pricing.mdx', KV = 'partials/workers/kv_pricing.mdx', R2 = 'docs/r2/pricing.mdx';
export const RATES: readonly Rate[] = [
  rate('workers.requests', '0.30', MILLION, '10000000', WORKERS),
  rate('workers.cpu-ms', '0.02', MILLION, '30000000', WORKERS),
  rate('d1.rows-read', '0.001', MILLION, '25000000000', D1),
  rate('d1.rows-written', '1.00', MILLION, '50000000', D1),
  rate('d1.storage', '0.75', '1', '5', D1),
  rate('queues.operations', '0.40', MILLION, '1000000', QUEUES),
  // R2 rounds up to the next unit. Its storage price changes on a day that depends on the subscription.
  rate('r2.storage-standard', '0.015', '1', '10', R2, { roundUpTo: '1', since: { before: '2027-01-01' }, to: '2027-03-15' }),
  rate('r2.storage-standard', '0.0185', '1', '10', R2, { roundUpTo: '1', since: { before: '2027-01-01' }, from: '2027-03-15' }),
  rate('r2.storage-standard', '0.0185', '1', '10', R2, { roundUpTo: '1', since: { from: '2027-01-01' }, from: '2027-01-01' }),
  rate('r2.class-a', '4.50', MILLION, '1000000', R2, { roundUpTo: MILLION }),
  rate('r2.class-b', '0.36', MILLION, '10000000', R2, { roundUpTo: MILLION }),
  rate('kv.keys-read', '0.50', MILLION, '10000000', KV),
  rate('kv.keys-written', '5.00', MILLION, '1000000', KV),
  rate('kv.storage', '0.50', '1', '1', KV),
];

export type NoRate = 'price-not-listed' | 'price-not-dated' | 'price-changes-in-period' | 'subscription-day-unknown';
/** The one price for a whole period, or why there is none. Times are milliseconds since the epoch. */
export function rateFor(metric: Metric, from: number, to: number, subscribedOn: string | null, rates: readonly Rate[] = RATES): Rate | NoRate {
  const day = (s: string): number => Date.parse(`${s}T00:00:00.000Z`), all = rates.filter((r) => r.metric === metric);
  if (!all.length) return 'price-not-listed';
  if (all.some((r) => r.since) && subscribedOn === null) return 'subscription-day-unknown';
  const mine = all.filter((r) => !r.since || ((r.since.before === undefined || subscribedOn! < r.since.before) && (r.since.from === undefined || subscribedOn! >= r.since.from)));
  const touching = mine.filter((r) => day(r.from) < to && day(r.to) > from);
  if (touching.length > 1) return 'price-changes-in-period';
  const [only] = touching;
  return only && day(only.from) <= from && day(only.to) >= to ? only : 'price-not-dated';
}
export function checkRates(rates: readonly Rate[]): void {
  const e: string[] = [];
  if (new Set(rates.map((r) => r.id)).size !== rates.length) e.push('a rate id is used twice');
  for (const a of rates) {
    if (!(a.from < a.to)) e.push(`${a.id}: the days are in the wrong order`);
    for (const b of rates) if (a !== b && a.metric === b.metric && a.from < b.to && b.from < a.to && JSON.stringify(a.since) === JSON.stringify(b.since)) e.push(`${a.id} and ${b.id} overlap`);
  }
  if (e.length) throw new Refusal('USAGE_RATES', [...new Set(e)]);
}
