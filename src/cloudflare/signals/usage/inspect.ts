/** `usage.inspect`: what one project may learn about usage and cost, and what is missing. */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { inputSchema, int, list, object, oneOf, outputSchema, STATUS_OF, text, UTC, CODE, type BrokerPort, type ErrorCode, type Operation, type Result, type TrustedSession } from '../../mcp/server/contract.ts';
import { isShownWhole, money, QUANTITY_PLACES, show } from './amount.ts';
import { METRICS, type Metric, type Rate } from './rates.ts';
import { Alerts, checkBudget, detect, type Budget, type Sample, type Thresholds } from './signals.ts';
import { allocate, billed, estimate, forProject, isMeter, isMetric, latest, mayBe, measure, sift, total, type Allocation, type Charge, type Line, type Measured, type Meter, type Period, type Rule } from './usage.ts';

export const KINDS = ['usage', 'history', 'estimate', 'anomaly'] as const;
export type Kind = (typeof KINDS)[number];

/** Why a provider source is not used. Nothing in here is switched on by this module. */
export const SOURCES = {
  analytics: { route: 'POST /graphql', needs: 'a reading of the whole account for a whole period', state: 'pending' },
  history: { route: 'GET /accounts/{account_id}/billing/history', needs: 'Billing Read', state: 'restricted' },
  billableUsageAlpha: { route: 'GET /accounts/{account_id}/billable-usage', needs: 'Billing Read and access to the alpha', state: 'alpha' },
  billableUsage: { route: 'GET /accounts/{account_id}/billable/usage', needs: 'Billing Read and a separate check', state: 'restricted' },
} as const;

/** null means "could not be read" and is never the same as an empty list. */
export interface UsageSource {
  /** Meters of the whole account, for the broker only. */
  meters(period: Period, signal: AbortSignal): Promise<readonly Meter[] | null>;
  /** `closed`: the provider has said that no line of this period is still to come. */
  charges(period: Period, signal: AbortSignal): Promise<{ readonly items: readonly Charge[]; readonly closed: boolean } | null>;
}
export interface Facts {
  /**
   * The billing periods of the account. An included quantity is for a whole one,
   * so a cost of any other window cannot be worked out.
   */
  readonly periods: readonly Period[];
  /**
   * Every resource of the account that should report a metric, or null when that
   * is not known. A resource that is listed and silent is a gap, not zero usage.
   * An empty list says that nothing uses the metric. A metric that is left out
   * makes an estimate partial.
   */
  readonly reports: Readonly<Partial<Record<Metric, readonly string[]>>> | null;
  readonly owner: ReadonlyMap<string, string>;
  readonly rules: readonly Rule[];
  readonly subscribedOn: string | null;
  readonly budgets: ReadonlyMap<string, Budget>;
  readonly thresholds: ReadonlyMap<string, Thresholds>;
  readonly rates?: readonly Rate[];
}
/** An anomaly reads its window and eight earlier ones, so it is limited to a day. */
const WINDOWS_BACK = 8, WINDOW_HOURS = { usage: 744, history: 744, estimate: 744, anomaly: 24 } as const;

const DECIMAL = text('^-?[0-9]{1,21}(\\.[0-9]{1,6})?$', 30), COUNT = int(0, 1_000_000), BOUND = oneOf('exact', 'at-least', 'unknown'), COVERAGE = oneOf('complete', 'partial', 'missing');
export const USAGE_DATA = object({
  kind: oneOf(...KINDS), period: object({ from: UTC, to: UTC }), billingPeriod: object({ from: UTC, to: UTC }), basis: oneOf('measured', 'billed', 'estimated'), coverage: COVERAGE,
  attribution: oneOf('resource', 'rule', 'mixed', 'none'), hasUnallocated: { type: 'boolean' }, lagMs: int(0, 9_007_199_254_740_991), currency: text('^[A-Z]{3}$', 3), amount: DECIMAL, bound: BOUND, unknownLines: COUNT,
  lines: list(object({ metric: oneOf(...Object.keys(METRICS), 'unnamed'), unit: CODE, quantity: DECIMAL, amount: DECIMAL, currency: text('^[A-Z]{3}$', 3), bound: BOUND, coverage: COVERAGE, notes: list(CODE, 10) }, ['quantity', 'amount', 'currency']), 100),
  alerts: list(object({ signal: oneOf('budget', 'usage'), metric: oneOf(...Object.keys(METRICS)), state: oneOf('within', 'reached', 'raised', 'new-usage', 'usual', 'unknown'), percent: int(1, 1_000), reason: CODE, delivery: oneOf('new', 'repeat', 'cooldown') }, ['metric', 'percent', 'reason', 'delivery']), 50),
}, ['billingPeriod', 'lagMs', 'currency', 'amount']);
export const USAGE_OPERATION: Operation = {
  name: 'usage.inspect', discriminator: 'kind',
  variants: KINDS.map((kind) => ({
    name: kind, risk: 'S', windowHours: WINDOW_HOURS[kind], deadlineMs: 20_000,
    description: { usage: 'Show the measured units of this project. No prices.', history: 'Show what was billed for this project in one billing period.', estimate: 'Estimate the cost of this project from dated public prices. Not a bill.', anomaly: 'Compare the usage of this project with earlier windows of the same length.' }[kind],
    input: inputSchema({ properties: { kind: { const: kind } }, windowed: true }), output: outputSchema(USAGE_DATA),
  })),
};

interface OutLine { metric: Metric | 'unnamed'; unit: string; quantity?: string; amount?: string; currency?: string; bound: Line['bound']; coverage: Line['coverage']; notes: string[] }
interface OutAlert { signal: 'budget' | 'usage'; metric?: Metric; state: string; percent?: number; reason?: string; delivery?: string }
export interface UsageData { kind: Kind; period: { from: string; to: string }; billingPeriod?: { from: string; to: string }; basis: 'measured' | 'billed' | 'estimated'; coverage: Line['coverage']; attribution: 'resource' | 'rule' | 'mixed' | 'none'; hasUnallocated: boolean; lagMs?: number; currency?: string; amount?: string; bound: Line['bound']; unknownLines: number; lines: OutLine[]; alerts: OutAlert[] }
export type Inspected = { readonly data: UsageData; readonly warnings: readonly string[] } | { readonly unavailable: string };

const least = (all: readonly Line['coverage'][]): Line['coverage'] => (!all.length || all.every((c) => c === 'missing') ? 'missing' : all.every((c) => c === 'complete') ? 'complete' : 'partial');
/** A metric that nobody listed may be used without a trace. */
const listed = (c: Line['coverage'], gaps: readonly string[]): Line['coverage'] => (c === 'complete' && gaps.includes('metrics-not-listed') ? 'partial' : c);
const cut = (notes: readonly string[]): string[] => [...new Set(notes)].slice(0, 10);

interface Settled { readonly items: readonly Meter[]; readonly repeats: number; readonly disputed: readonly Meter[]; /** Meters that cannot be put in order or in a period. */ readonly torn: readonly Meter[] }

export class UsageInspector {
  readonly #source: UsageSource;
  readonly #facts: Facts;
  readonly #clock: Clock;
  readonly #alerts: Alerts;
  constructor(d: { source: UsageSource; facts: Facts; clock: Clock }) { this.#source = d.source; this.#facts = d.facts; this.#clock = d.clock; this.#alerts = new Alerts(d.clock); }

  async inspect(project: string, kind: Kind, period: Period, signal: AbortSignal): Promise<Inspected> {
    return kind === 'usage' ? this.#usage(project, period, signal) : kind === 'anomaly' ? this.#anomaly(project, period, signal) : this.#cost(project, kind, period, signal);
  }
  #base(kind: Kind, period: Period): Pick<UsageData, 'kind' | 'period' | 'billingPeriod'> {
    const iso = (p: Period): { from: string; to: string } => ({ from: new Date(p.from).toISOString(), to: new Date(p.to).toISOString() }), around = this.#facts.periods.find((p) => p.from <= period.from && period.to <= p.to);
    return { kind, period: iso(period), ...(around ? { billingPeriod: iso(around) } : {}) };
  }
  /** What the facts leave open for every answer about measured units. */
  #gaps(period: Period): string[] {
    return [...(Object.keys(METRICS).some((m) => !Object.hasOwn(this.#facts.reports ?? {}, m)) ? ['metrics-not-listed'] : []), ...(this.#facts.periods.some((p) => (p.from > period.from && p.from < period.to) || (p.to > period.from && p.to < period.to)) ? ['crosses-billing-periods'] : [])];
  }
  /** Revisions are settled over everything that was read, before anything is divided by owner, metric or time. */
  async #meters(period: Period, signal: AbortSignal): Promise<Settled | null> {
    const all = await this.#source.meters(period, signal);
    if (!all) return null;
    const { good, bad } = sift(all, isMeter), { items, repeats, disputed } = latest(good);
    return { items, repeats, disputed, torn: bad };
  }
  /** Whether an unreadable meter may be about these resources: it names one of them, or none that anybody owns. */
  #about(m: Meter | null, among?: ReadonlySet<string>): boolean { return !among || !this.#facts.owner.has(String(m?.resourceRef)) || among.has(m!.resourceRef); }
  /** Metrics that were measured or should have been, for the resources in `among`. */
  #metrics({ items: meters, disputed, torn }: Settled, among?: ReadonlySet<string>): Metric[] {
    const expected = Object.entries(this.#facts.reports ?? {}).filter(([, refs]) => refs.some((x) => !among || among.has(x))).map(([m]) => m as Metric);
    return [...new Set([...[...meters, ...disputed].filter((m) => !among || among.has(m.resourceRef)).map((m) => m.metric), ...torn.filter((m) => this.#about(m, among) && isMetric(m?.metric)).map((m) => m.metric), ...expected])].sort();
  }
  /** One metric over the resources that should report it. Without that list the sum can only be partial. */
  #sum(metric: Metric, all: Settled, period: Period, now: number, among?: ReadonlySet<string>): Measured {
    const m = this.#plainSum(metric, all.items, period, now, among);
    const why = [...(all.disputed.some((d) => d.metric === metric && (!among || among.has(d.resourceRef))) ? ['conflicting-meters'] : []), ...(all.torn.some((x) => mayBe(x, metric) && this.#about(x, among)) ? ['unreadable-meters'] : [])];
    return why.length ? { ...m, coverage: m.coverage === 'complete' ? 'partial' : m.coverage, notes: [...m.notes, ...why] } : m;
  }
  #plainSum(metric: Metric, meters: readonly Meter[], period: Period, now: number, among?: ReadonlySet<string>): Measured {
    const own = among ? meters.filter((m) => among.has(m.resourceRef)) : meters, listed = this.#facts.reports?.[metric]?.filter((x) => !among || among.has(x));
    if (listed) return measure(metric, own, period, listed, now);
    const m = measure(metric, own, period, [...new Set(own.filter((x) => x.metric === metric).map((x) => x.resourceRef))], now);
    return { ...m, coverage: m.coverage === 'complete' ? 'partial' : m.coverage, notes: [...m.notes, 'resources-not-listed'] };
  }
  #mine(project: string): string[] { return [...this.#facts.owner].filter(([, p]) => p === project).map(([r]) => r).sort(); }

  async #usage(project: string, period: Period, signal: AbortSignal): Promise<Inspected> {
    const all = await this.#meters(period, signal);
    if (!all) return { unavailable: 'usage-not-readable' };
    const owned = new Set(this.#mine(project)), now = this.#clock.now(), seen = this.#metrics(all, owned).map((metric) => this.#sum(metric, all, period, now, owned));
    const gaps = this.#gaps(period), lags = seen.flatMap((m) => (m.lagMs === null ? [] : [m.lagMs]));
    return { warnings: [...gaps, ...(seen.length ? [] : ['no-meters']), ...(all.repeats ? ['repeats-dropped'] : []), ...(all.torn.some((m) => this.#about(m, owned)) ? ['unreadable-meters'] : []), ...(seen.some((m) => m.provisional && m.quantity !== null) ? ['provisional'] : [])], data: {
      ...this.#base('usage', period), basis: 'measured', coverage: listed(least(seen.map((m) => m.coverage)), gaps), attribution: seen.length ? 'resource' : 'none',
      hasUnallocated: all.items.some((m) => !this.#facts.owner.has(m.resourceRef)), ...(lags.length ? { lagMs: Math.max(...lags) } : {}), bound: 'unknown', unknownLines: seen.filter((m) => m.quantity === null).length, alerts: [],
      lines: seen.map((m) => ({ metric: m.metric, unit: m.unit, ...(m.quantity === null ? {} : { quantity: show(m.quantity, QUANTITY_PLACES) }), bound: m.quantity === null || m.notes.includes('unreadable-meters') ? 'unknown' : m.coverage === 'complete' && !m.provisional ? 'exact' : 'at-least', coverage: m.coverage, notes: cut([...(m.provisional ? ['provisional'] : []), ...m.notes]) })),
    } };
  }

  async #cost(project: string, kind: 'history' | 'estimate', period: Period, signal: AbortSignal): Promise<Inspected> {
    const { owner, rules, subscribedOn, rates, budgets } = this.#facts, now = this.#clock.now();
    if (!this.#facts.periods.some((p) => p.from === period.from && p.to === period.to)) return { unavailable: 'not-a-billing-period' };
    const all = kind === 'history' ? await this.#source.charges(period, signal) : null, meters = await this.#meters(period, signal);
    if (kind === 'history' ? !all : !meters) return { unavailable: kind === 'history' ? 'billing-not-readable' : 'usage-not-readable' };
    const shares = (metric: Metric | null): { byProject: Map<string, bigint>; complete: boolean } | undefined => {
      if (!metric || !meters) return undefined;
      const byProject = new Map<string, bigint>(), whole = this.#sum(metric, meters, period, now);
      let complete = whole.coverage === 'complete' && !whole.provisional;
      for (const ref of new Set(meters.items.filter((m) => m.metric === metric).map((m) => m.resourceRef))) {
        const p = owner.get(ref), q = measure(metric, meters.items.filter((m) => m.resourceRef === ref), period, [ref], now).quantity;
        if (p === undefined || q === null) { complete = false; continue; }
        byProject.set(p, (byProject.get(p) ?? 0n) + q);
      }
      return { byProject, complete };
    };
    const notes: string[] = [];
    let lines: (Line & { readonly resourceRef?: string | null; readonly lagMs?: number | null })[], coverage: Line['coverage'], credits: readonly Pick<Charge, 'metric' | 'resourceRef'>[] = [], torn = false;
    if (kind === 'history') { const b = billed(all!.items, period, all!.closed); lines = b.lines; coverage = b.coverage; notes.push(...b.notes); const mayConcern = (ref: string | null): boolean => { const p = ref === null ? undefined : owner.get(ref); return p === undefined || p === project; }; credits = b.credits.filter((c) => mayConcern(c.resourceRef)); torn = b.unreadable.some(mayConcern); } else {
      lines = this.#metrics(meters!).map((metric) => { const m = this.#sum(metric, meters!, period, now); return { ...estimate(m, period, { subscribedOn, ...(rates ? { rates } : {}) }), lagMs: m.lagMs }; });
      const gaps = this.#gaps(period);
      notes.push(...gaps);
      coverage = listed(least(lines.map((l) => l.coverage)), gaps);
      if (lines.some((l) => l.notes.includes('provisional'))) notes.push('provisional');
      if (meters!.torn.length) { notes.push('unreadable-meters'); torn = true; }
      notes.push('estimate-is-not-a-bill', 'plan-fee-not-included');
    }
    const parts: { line: Line; own: Allocation[] }[] = [];
    let hasUnallocated = false, hidden = 0, credit = false, open = false;
    for (const line of lines) {
      const usage = shares(line.metric), a = allocate({ line, period, owner, rules, ...(usage ? { usage } : {}) }), v = forProject(a, project);
      hasUnallocated ||= v.hasUnallocated;
      credit ||= a.some((p) => p.project === null && p.amount < 0n);
      // Also a line that is zero so far. Late usage can still make it a cost.
      open ||= line.bound !== 'exact';
      // An unknown price concerns this project only if it used the thing.
      if (line.amount === null) { if (usage?.byProject.has(project) || (line.metric && this.#facts.reports?.[line.metric]?.some((x) => owner.get(x) === project)) || (line as { resourceRef?: string | null }).resourceRef && owner.get((line as { resourceRef: string }).resourceRef) === project) parts.push({ line, own: [] }); else hidden++; continue; }
      if (v.own.length) parts.push({ line, own: v.own });
    }
    if (hidden) notes.push('some-prices-unknown');
    if (hasUnallocated) notes.push('unallocated-costs');
    if (credit) notes.push('unallocated-credits');
    if (credits.length) notes.push('uncertain-credits');
    // A project's part can only be complete if nothing is left that could belong to it.
    const mine = parts.map(({ line, own }): Line => ({ ...line, ...(credits.some((c) => c.metric === line.metric) ? { bound: 'unknown' } : {}), amount: line.amount === null ? null : own.reduce((x, p) => x + p.amount, 0n) }));
    const t = total(mine), loose = open || hasUnallocated || hidden > 0 || coverage !== 'complete', sum = { ...t, bound: t.amount === null || credit || credits.length || torn ? 'unknown' as const : loose ? 'at-least' as const : t.bound };
    const how = new Set(parts.flatMap((p) => p.own.map((a) => a.how))), lags = lines.flatMap((l) => (typeof l.lagMs === 'number' ? [l.lagMs] : []));
    const alerts: OutAlert[] = [], b = budgets.get(project);
    if (b) {
      const s = checkBudget(sum, b);
      // A higher step includes the lower ones, so a correction downwards is no news.
      const step = (percent: number): string => b.alertAt.filter((p) => p <= percent).map((p) => this.#alerts.raise({ project, signal: 'budget', subject: kind, occasion: `${period.from}:${p}` }, 0)).at(-1)!;
      alerts.push({ signal: 'budget', state: s.state, ...(s.percent === null ? {} : { percent: s.percent }), ...(s.reason ? { reason: s.reason } : {}), ...(s.state === 'reached' ? { delivery: step(s.percent!) } : {}) });
    }
    // What is shown is rounded down, so a value that was cut is a lower bound.
    const shown = (x: Pick<Line, 'amount' | 'bound'>): Line['bound'] => (x.bound === 'exact' && x.amount !== null && !isShownWhole(x.amount) ? 'at-least' : x.bound), out = this.#byMetric(mine);
    if ([sum, ...out].some((x) => shown(x) !== x.bound)) notes.push('rounded-down');
    return { warnings: [...new Set([...notes, ...sum.notes])], data: {
      ...this.#base(kind, period), basis: kind === 'history' ? 'billed' : 'estimated', coverage, attribution: how.size > 1 ? 'mixed' : how.has('rule') ? 'rule' : how.has('resource') ? 'resource' : 'none', hasUnallocated,
      ...(lags.length ? { lagMs: Math.max(...lags) } : {}), ...(sum.amount === null ? {} : { currency: sum.currency!, amount: money(sum.amount) }), bound: shown(sum), unknownLines: sum.unknownLines, alerts,
      lines: out.map((l) => ({ metric: l.metric ?? 'unnamed', unit: l.metric ? METRICS[l.metric] : 'charge', ...(l.amount === null ? {} : { amount: money(l.amount), currency: l.currency! }), bound: shown(l), coverage: l.coverage, notes: cut(l.notes) })),
    } };
  }

  /** One line for each metric and currency, however many charges there were. */
  #byMetric(lines: readonly Line[]): Line[] {
    const groups = new Map<string, Line>();
    for (const l of lines) {
      const k = `${l.metric} ${l.currency}`, h = groups.get(k);
      groups.set(k, !h ? l : { ...h, amount: h.amount === null || l.amount === null ? null : h.amount + l.amount, bound: h.bound === l.bound ? h.bound : h.bound === 'unknown' || l.bound === 'unknown' ? 'unknown' : 'at-least', coverage: least([h.coverage, l.coverage]), notes: [...h.notes, ...l.notes] });
    }
    return [...groups.values()];
  }

  async #anomaly(project: string, period: Period, signal: AbortSignal): Promise<Inspected> {
    const length = period.to - period.from, back = Array.from({ length: WINDOWS_BACK + 1 }, (_, i) => ({ from: period.from - i * length, to: period.to - i * length }));
    const all = await this.#meters({ from: back.at(-1)!.from, to: period.to }, signal), t = this.#facts.thresholds.get(project);
    if (!all) return { unavailable: 'usage-not-readable' };
    if (!t) return { unavailable: 'no-thresholds' };
    const observedAt = this.#clock.now();
    const mine = new Set(this.#mine(project)), alerts: OutAlert[] = [], coverage: Line['coverage'][] = [];
    for (const metric of this.#metrics(all, mine)) {
      const [now, ...earlier] = back.map((w): Sample => { const m = this.#sum(metric, { ...all, items: all.items.filter((x) => x.from >= w.from && x.to <= w.to), disputed: all.disputed.filter((x) => x.from < w.to && x.to > w.from) }, w, observedAt, mine); if (w === back[0]) coverage.push(m.coverage); return { ...w, quantity: m.coverage === 'complete' ? m.quantity : null, final: w.to <= observedAt && !m.provisional }; });
      const a = detect(now!, earlier, t);
      alerts.push({ signal: 'usage', metric, state: a.state, ...(a.state === 'unknown' ? { reason: a.reason } : {}), ...(a.state === 'raised' || a.state === 'new-usage' ? { delivery: this.#alerts.raise({ project, signal: 'usage', subject: metric, occasion: `${period.from}:${period.to}` }, t.cooldownMs) } : {}) });
    }
    const gaps = this.#gaps(period);
    return { warnings: [...gaps, ...(all.torn.some((m) => this.#about(m, mine)) ? ['unreadable-meters'] : []), ...(alerts.length ? [] : ['no-meters'])], data: { ...this.#base('anomaly', period), basis: 'measured', coverage: listed(least(coverage), gaps), attribution: alerts.length ? 'resource' : 'none', hasUnallocated: false, bound: 'unknown', unknownLines: 0, lines: [], alerts } };
  }
}

/** Answers `usage.inspect` for the server of #94. `target` must be the project of the session. */
export function usageBroker(inspector: UsageInspector, targets: ReadonlyMap<string, string>, clock: Clock, auditRef: (requestId: string) => string): BrokerPort {
  return { async call({ tool, input }, session: TrustedSession, signal): Promise<Result> {
    const requestId = String(input['requestId']), base = { v: 1, requestId, evidenceRefs: [], observedAt: isoTime(clock), auditId: auditRef(requestId) } as const;
    const no = (code: ErrorCode, warnings: string[] = []): Result => ({ ...base, status: STATUS_OF[code], warnings, error: { code, retryable: false } });
    if (tool !== 'usage.inspect' || !KINDS.includes(input['kind'] as Kind)) return no('INVALID');
    if (targets.get(String(input['target'])) !== session.project) return no('DENIED');
    const w = input['window'] as { from: string; to: string }, r = await inspector.inspect(session.project, input['kind'] as Kind, { from: Date.parse(w.from), to: Date.parse(w.to) }, signal);
    if ('unavailable' in r) return no('UNAVAILABLE', [r.unavailable]);
    // A cost that nobody can put a bound on is no whole answer, whatever was read.
    const partial = r.data.coverage !== 'complete' || (r.data.basis !== 'measured' && r.data.bound === 'unknown') || r.data.unknownLines > 0 || r.warnings.includes('provisional'), data = r.data as unknown as Result['data'];
    return partial ? { ...base, status: 'partial', data, warnings: r.warnings, error: { code: 'PARTIAL', retryable: false } } : { ...base, status: 'ok', data, warnings: r.warnings };
  } };
}
