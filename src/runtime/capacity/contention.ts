// Offline comparisons of three policies on identical seeded arrivals.
import { digestJson } from '../../core/digest.ts';
import { type QueueExperiment } from './gate.ts';
import { arrivals, type CapacityPlan, type Cell, type Item, readCapacityPlan, simulate, spread, type Trial } from './load.ts';

export interface Grid {
  readonly schema: 'sceno.model.capacity-contention-grid/v1';
  readonly seeds: readonly number[]; readonly minutes: number; readonly burstMs: number;
  readonly interactiveBurstShare: number; readonly slowdownRate: number; readonly slowdownStartMs: number;
  readonly reservationWindowMs: number; readonly load: readonly number[];
}
export const POLICIES = ['incumbent', 'warm-affinity', 'deadline-reservation'] as const;
type Comparison = (typeof POLICIES)[number];

function checkGrid(grid: Grid): void {
  if (grid.schema !== 'sceno.model.capacity-contention-grid/v1' || grid.seeds.length !== 3 || new Set(grid.seeds).size !== 3
    || !grid.seeds.every((n) => Number.isSafeInteger(n) && n >= 0)
    || ![grid.minutes, grid.burstMs, grid.slowdownStartMs, grid.reservationWindowMs].every((n) => Number.isSafeInteger(n) && n > 0)
    || grid.minutes > 60 || grid.slowdownStartMs >= grid.burstMs
    || !(grid.interactiveBurstShare > 0 && grid.interactiveBurstShare <= 1) || !(grid.slowdownRate > 0 && grid.slowdownRate <= 1)
    || grid.load.length === 0 || grid.load.length > 8 || !grid.load.every((n, i) => Number.isFinite(n) && n > 0 && n <= 8 && (!i || n > grid.load[i - 1]!))) {
    throw new RangeError('invalid fixed contention grid');
  }
}

function trace(plan: CapacityPlan, context: number, offered: number, grid: Grid) {
  const { burstMs, interactiveBurstShare } = grid;
  const items = arrivals(plan, context, offered).map((item): Item => {
    if (item.kind !== 'interactive') return item;
    const wave = Math.floor(item.at / burstMs) * burstMs;
    return { ...item, at: wave + Math.floor((item.at - wave) * interactiveBurstShare) };
  }).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, 'en'));
  const seen = new Set<string>(), repeatedPrefix = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'interactive') continue;
    if (seen.has(item.project)) repeatedPrefix.add(item.id);
    seen.add(item.project);
  }
  const revocations = [{ tenant: 'project-5', at: Math.floor(plan.minutes * 60_000 * 0.75) }];
  return { items, revocations, repeatedPrefix, digest: digestJson({ items, revocations, repeatedPrefix: [...repeatedPrefix] }) };
}

function tenantStats(tenant: string, offered: number, trials: readonly Trial[], fit: boolean, longestWaitMs: number) {
  const own = trials.filter((trial) => trial.tenant === tenant);
  const observation = (kind: 'queueMs' | 'loadMs' | 'prefillMs' | 'executionMs' | 'firstTextMs') =>
    spread(own.flatMap((trial) => trial[kind] === null ? [] : [trial[kind]]));
  const reasons = new Map<string, number>();
  for (const trial of own) if (trial.reason) reasons.set(trial.reason, (reasons.get(trial.reason) ?? 0) + 1);
  if (!fit && offered) reasons.set('PROJECT_CAPACITY_IMPOSSIBLE', offered);
  return {
    tenant, offered, completed: own.filter((r) => r.outcome === 'completed').length,
    unobserved: fit ? offered - own.length : 0, reasons: Object.fromEntries([...reasons].sort()),
    starvationOverLimit: own.filter((r) => (r.queueMs ?? 0) > longestWaitMs).length,
    reservedHighWaterBytes: Math.max(0, ...own.map((r) => r.reservedHighWaterBytes)),
    queueMs: observation('queueMs'), loadMs: observation('loadMs'), prefillMs: observation('prefillMs'),
    executionMs: observation('executionMs'), firstTextMs: observation('firstTextMs'),
  };
}

function compare(source: CapacityPlan, contextTokens: number, concurrency: number, load: number, grid: Grid, policy: Comparison) {
  const seeds = grid.seeds.map((seed) => {
    const plan = { ...source, seed, minutes: grid.minutes };
    const seen = trace(plan, contextTokens, load, grid), trials: Trial[] = [];
    const experiment: QueueExperiment | undefined = policy === 'incumbent' ? undefined
      : policy === 'warm-affinity' ? { kind: policy } : { kind: policy, windowMs: grid.reservationWindowMs };
    const cell = simulate(plan, contextTokens, concurrency, load, {
      ...seen, ...(experiment ? { experiment } : {}), rateAt: (at) => at % grid.burstMs >= grid.slowdownStartMs ? grid.slowdownRate : 1,
      observe: (event) => trials.push(event),
    });
    const offeredBy = new Map<string, number>();
    for (const item of seen.items) offeredBy.set(item.project, (offeredBy.get(item.project) ?? 0) + 1);
    const tenants = Array.from({ length: source.projects }, (_, i) => {
      const tenant = `project-${i}`;
      return tenantStats(tenant, offeredBy.get(tenant) ?? 0, trials, cell.state === 'simulated', source.limits.longestWaitMs);
    });
    return { seed, traceDigest: seen.digest, cell, tenants };
  });
  const confidence = seeds[0]!.tenants.map(({ tenant }, i) => {
    const ratios = seeds.flatMap(({ tenants }) => tenants[i]!.offered ? [tenants[i]!.completed / tenants[i]!.offered] : []);
    if (ratios.length !== 3) return { tenant, seeds: ratios.length, interval: null };
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    const sd = Math.sqrt(ratios.reduce((a, b) => a + (b - mean) ** 2, 0) / (ratios.length - 1));
    const half = 4.303 * sd / Math.sqrt(ratios.length);
    return { tenant, seeds: ratios.length, interval: [Math.max(0, mean - half), Math.min(1, mean + half)] };
  });
  return { contextTokens, concurrency, load, policy, seeds, completionShare95: confidence };
}

export function runContention(small: unknown, large: unknown, grid: Grid) {
  checkGrid(grid);
  const named = { small: readCapacityPlan(small), large: readCapacityPlan(large) };
  const profiles = Object.entries(named).map(([name, plan]) => ({
    name, controlPlanDigest: digestJson(plan), limits: plan.limits,
    comparisons: plan.contexts.flatMap((context) => plan.concurrency.flatMap((n) => grid.load.flatMap((offered) => POLICIES.map(
      (policy) => compare(plan, context, n, offered, grid, policy),
    )))),
  }));
  const saturation = profiles.flatMap(({ name, comparisons }) => named[name as keyof typeof named].contexts.flatMap((contextTokens) =>
    named[name as keyof typeof named].concurrency.flatMap((concurrency) => POLICIES.map((policy) => {
      const cells = comparisons.filter((c) => c.contextTokens === contextTokens && c.concurrency === concurrency && c.policy === policy);
      const satisfies = (seeds: readonly { readonly cell: Cell }[]): boolean => seeds.every(({ cell }) => cell.withinLimits === true);
      const firstBad = cells.findIndex((c) => !satisfies(c.seeds));
      return { name, contextTokens, concurrency, policy, lastGood: (firstBad < 0 ? cells.at(-1) : cells[firstBad - 1])?.load ?? null, firstBad: cells[firstBad]?.load ?? null };
    })),
  ));
  const body = { schema: 'sceno.model.capacity-contention/v1', evidence: 'simulated', grid, profiles, saturation, hardware: null, costPerValidatedOutput: null };
  return { ...body, digest: digestJson(body) };
}
