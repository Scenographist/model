// metrics.query for one trusted session.
//
// Each history query first asks what the plan allows, then sends one stored
// document. Nothing is guessed: a step that the answer does not cover says so.
import { isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import type { ErrorCode, Result, Status } from '../../architecture/catalog/index.ts';
import { type AssignedScope, codesOf, type Coverage, failureOf, type GraphNode, type GraphSession, type Handler, type Listed, nodeKey, type Read, unavailable } from '../../inventory/graph/index.ts';
import { type Family, type Resolution, RESOLUTIONS, ROW_LIMIT, SOURCES } from './documents.ts';
import { MAX_POINTS, SERIES, type SeriesName } from './operations.ts';
import { defined, documentOf, readingLimits, readingQueue, readingRows } from './readers.ts';
import { grouped, isAligned, type Plan, type Point, POINT_STATES, pointsOf, rate, type Row, sum } from './series.ts';

export interface MetricsOptions {
  readonly session: GraphSession;
  /** Provider calls in five minutes. The provider allows 300 GraphQL queries to one user, who may have other work. */
  readonly maxCalls?: number;
}
export interface Metrics { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

const FIVE_MINUTES = 5 * 60_000;
const DAY = 24 * 3_600_000;
const refuse = (status: Status, code: ErrorCode, warning: string, now: string): Listed => ({ items: [], observedAt: [now], warnings: [warning], failure: { status, code } });
const highest = (rows: readonly Row[]): number => rows.reduce((m, r) => Math.max(m, r.n?.['interval'] ?? 0), 0);
const parts = (rows: readonly Row[]): JsonObject => ({ value: sum(rows, 'count'), groups: grouped(rows, 'count') });

/** How the rows of one step, or of the whole window, become fields. */
const FOLD: Readonly<Record<Exclude<SeriesName, 'queue-backlog'>, (rows: readonly Row[]) => { fields: JsonObject; known: boolean }>> = {
  requests: (rows) => ({ fields: { value: sum(rows, 'requests') }, known: true }),
  errors: (rows) => ({ fields: { value: sum(rows, 'errors') }, known: true }),
  'error-rate': (rows) => { const fields = rate(sum(rows, 'errors'), sum(rows, 'requests')); return { fields, known: 'value' in fields }; },
  // One row for each step. Percentiles of several rows cannot be put together.
  cpu: ([r]) => (r!.n!['requests']! > 0 ? { fields: { p50: r!.n!['p50']!, p99: r!.n!['p99']!, requests: r!.n!['requests']! }, known: true } : { fields: { requests: 0 }, known: false }),
  outcomes: (rows) => ({ fields: parts(rows), known: true }),
  'http-status': (rows) => ({ fields: { ...parts(rows), sampleInterval: highest(rows) }, known: true }),
  'security-events': (rows) => ({ fields: { ...parts(rows), sampleInterval: highest(rows) }, known: true }),
};

export function createMetrics({ session, maxCalls = 100 }: MetricsOptions): Metrics {
  const { clock } = session.options;
  let spent: { at: number }[] = [];
  /** Runs `work` with `n` calls set aside, so that queries at the same time cannot spend the same ones. What it did not use is given back. */
  const within = async (n: number, work: (charge: (c: Coverage) => void) => Promise<Listed>): Promise<Listed> => {
    spent = spent.filter((s) => s.at > clock.now() - FIVE_MINUTES);
    if (spent.length + n > maxCalls) return refuse('unavailable', 'THROTTLED', 'query-budget-spent', isoTime(clock));
    const held = Array.from({ length: n }, () => ({ at: clock.now() }));
    spent.push(...held);
    const charge = ({ calls }: Coverage): void => { for (let i = 0; i < calls; i++) { const one = held.pop(); if (one) one.at = clock.now(); else spent.push({ at: clock.now() }); } };
    try { return await work(charge); } finally { spent = spent.filter((s) => !held.includes(s)); }
  };

  interface Seen { readonly at: number; readonly fields: JsonObject; /** The provider left something out. */ readonly lacks: boolean }
  let looks: { readonly authority: string; readonly by: Map<string, readonly Seen[]> } = { authority: '', by: new Map() };
  /** Earlier looks at one queue. A change of authority forgets them all. */
  const looksFor = (scope: AssignedScope): Map<string, readonly Seen[]> => {
    const authority = digestJson(scope);
    if (looks.authority !== authority) looks = { authority, by: new Map() };
    return looks.by;
  };

  /** Zones have their own list in the assignment, so they are found by it. */
  const zoneOf = (scope: AssignedScope, node: GraphNode) => {
    const zone = scope.zones.find((z) => nodeKey(scope, scope.accounts.find((a) => a.alias === z.account)!.accountId, null, { kind: 'zone', providerId: z.zoneId }) === node.key);
    if (!zone || node.reasons.includes('OWNERSHIP_CHANGED') || node.reasons.includes('PARENT_OWNERSHIP_CHANGED')) throw unavailable();
    return zone;
  };
  const beside = (points: readonly Pick<Point, 'state' | 'at' | 'rows'>[], step: number, all: readonly Coverage[], lost: boolean) => {
    const last = points.filter((p) => p.rows.length).at(-1);
    return {
      states: Object.fromEntries(POINT_STATES.map((s) => [s, points.filter((p) => p.state === s).length])), completeness: lost || all.some((c) => c.state !== 'complete') ? 'partial' : 'complete',
      ...(last ? { lagSeconds: Math.max(0, Math.floor((clock.now() - last.at - step) / 1000)) } : {}),
    };
  };

  async function history(read: Read, scope: AssignedScope, node: GraphNode, name: Exclude<SeriesName, 'queue-backlog'>, resolution: Resolution, window: { from: string; to: string }): Promise<Listed> {
    const family: Family = SERIES[name].family;
    const step = RESOLUTIONS[resolution];
    const [from, to, now] = [Date.parse(window.from), Date.parse(window.to), clock.now()];
    const say = (status: Status, code: ErrorCode, warning: string): Listed => refuse(status, code, warning, isoTime(clock));
    if (!isAligned({ from, to, step })) return say('denied', 'INVALID', 'window-not-aligned');
    if ((to - from) / step > MAX_POINTS) return say('denied', 'INVALID', 'too-many-points');
    if (from >= now) return say('denied', 'INVALID', 'window-in-the-future');

    return within(2, async (charge) => {
      const zone = SOURCES[family].side === 'zones' ? zoneOf(scope, node) : null;
      const on = zone ? null : session.assigned(scope, node);
      const place = zone ? { account: zone.account, zone: zone.alias } : { account: on!.account };
      const asked = await read(readingLimits(family, place));
      charge(asked.coverage);
      const failed = failureOf(asked.coverage);
      const [limits] = asked.items;
      if (failed) return { items: [], observedAt: [asked.coverage.observedAt], warnings: codesOf(asked.coverage), failure: failed };
      if (!limits) return say('failed', 'PROVIDER', 'dataset-limits-unknown');
      if (!limits.enabled) return say('unavailable', 'UNAVAILABLE', 'dataset-not-enabled');
      if (limits.maxPageSize < ROW_LIMIT || limits.maxFields < SOURCES[family].fields) return say('unavailable', 'UNAVAILABLE', 'dataset-limits-too-low');
      // The first whole step that is still kept.
      const kept = Math.ceil((now - limits.notOlderThan * 1000) / step) * step;
      const askedFrom = Math.max(from, kept);
      if (askedFrom >= to) return say('unavailable', 'UNAVAILABLE', 'older-than-retention');
      if (to - askedFrom > limits.maxDuration * 1000) return say('denied', 'INVALID', 'window-too-long-for-dataset');

      const script = on ? on.providerId : null;
      const reading = readingRows(family, resolution, step, { ...place, ...(script === null ? {} : { path: { scriptName: script } }) }, script, { from: new Date(askedFrom).toISOString(), to: window.to });
      const { items: rows, coverage } = await read(reading);
      charge(coverage);
      const gone = failureOf(coverage);
      if (gone) return { items: [], observedAt: [coverage.observedAt], warnings: codesOf(coverage), failure: gone };
      // An HTTP 200 that holds errors and no rows at all is a failure, not an empty answer.
      if (!rows.length && coverage.state !== 'complete') return { items: [], observedAt: [coverage.observedAt], warnings: codesOf(coverage), failure: { status: 'failed', code: 'PROVIDER' } };

      const cut = reading.received() >= ROW_LIMIT;
      // Rows that could not be placed at all, or errors next to the data.
      const holes = coverage.state !== 'complete' && SOURCES[family].grouped;
      const plan: Plan = { from, to, step, now, askedFrom, rows, whole: coverage.state === 'complete' && !cut, holes, cut, fold: FOLD[name] };
      const { points, strays } = pointsOf(plan);
      const broken = rows.some((r) => r.n === null) || new Set(rows.map((r) => `${r.at} ${r.key}`)).size !== rows.length;
      const lost = askedFrom > from || cut || strays > 0 || broken;
      const open = points.some((p) => p.state === 'open');
      const warnings = [...codesOf(asked.coverage), ...codesOf(coverage), ...(open ? ['steps-still-open'] : []), ...(askedFrom > from ? ['older-than-retention'] : []), ...(cut ? ['row-limit-reached'] : []), ...(strays ? ['row-outside-window'] : []), ...(broken ? ['malformed-item'] : [])];
      const good = points.filter((p) => p.state === 'measured' || p.state === 'unknown').flatMap((p) => p.rows);
      const all = [asked.coverage, coverage];
      const facts = beside(points, step, all, lost || open);
      const total = SERIES[name].total as readonly string[];
      const covered = !lost && all.every((c) => c.state === 'complete');
      // Open steps are left out of a total. Lost ones forbid it.
      const whole = covered && good.length > 0;
      const seen = highest(rows.filter((r) => r.at >= askedFrom && r.at < to));
      const sampling = seen > 1 ? { state: 'estimated', interval: seen } : seen === 1 && covered ? { state: 'exact', interval: seen } : { state: 'unknown' };
      const folded = whole && total.length ? FOLD[name](good).fields : {};
      return {
        items: points.map((p) => ({ at: new Date(p.at).toISOString(), state: p.state, ...p.fields })), observedAt: [coverage.observedAt], warnings,
        beside: {
          unit: SERIES[name].unit, sampling: { method: 'adaptive', ...sampling }, ...facts, resolution,
          source: { dataset: SOURCES[family].dataset, queryId: documentOf(family, resolution).id }, ...(askedFrom > from ? { retainedFrom: new Date(kept).toISOString() } : {}),
          // Of steps that no longer grow, and only when none is missing.
          ...(whole && total.length ? { total: Object.fromEntries(total.filter((k) => k in folded).map((k) => [k, folded[k]!])), totalOf: points.every((p) => p.state === 'measured' || p.state === 'unknown') ? 'every-step' : 'some-steps' } : {}),
        },
      };
    });
  }

  const backlog = (read: Read, scope: AssignedScope, node: GraphNode): Promise<Listed> => within(1, async (charge) => {
    const on = session.assigned(scope, node);
    const { items: [look], coverage } = await read(readingQueue(on.account, on.providerId));
    charge(coverage);
    if (!look) return { items: [], observedAt: [coverage.observedAt], warnings: codesOf(coverage), failure: failureOf(coverage) ?? { status: 'failed', code: 'PROVIDER' } };
    const now = Date.parse(coverage.observedAt);
    // The provider says 0 when it does not know the oldest message.
    const oldest = look.oldest === null || look.oldest === 0 ? null : now - look.oldest;
    const ahead = oldest !== null && oldest < 0;
    // Messages whose age nobody knows may be stuck. An old message in an empty queue cannot be.
    const ageless = look.oldest === 0 && (look.messages ?? 0) > 0, odd = oldest !== null && look.messages === 0;
    const fields = defined({ value: look.messages, bytes: look.bytes, oldestAgeSeconds: oldest === null || ahead ? null : Math.floor(oldest / 1000) });
    const missing = Object.values(look).some((v) => v === null);
    const by = looksFor(scope);
    const kept = [...(by.get(node.key) ?? []).filter((l) => l.at > now - DAY && l.at < now), { at: now, fields, lacks: missing || ahead || ageless || odd }].slice(-MAX_POINTS);
    by.set(node.key, kept);
    const points = kept.map((l) => ({ at: l.at, state: 'value' in l.fields ? 'measured' as const : 'unknown' as const, rows: [{ at: l.at, key: '', n: {} }], fields: l.fields }));
    const before = kept.slice(0, -1).some((l) => l.lacks);
    return {
      // The present comes first, so that it is on the first page.
      items: points.map((p) => ({ at: new Date(p.at).toISOString(), state: p.state, ...p.fields })).reverse(), observedAt: [coverage.observedAt], warnings: [...codesOf(coverage), ...(missing ? ['field-missing'] : []), ...(ahead ? ['clock-disagrees'] : []), ...(ageless ? ['oldest-unknown'] : []), ...(odd ? ['queue-contradictory'] : []), ...(before ? ['earlier-look-incomplete'] : [])],
      beside: { unit: 'messages', sampling: { method: 'none', state: 'approximate' }, ...beside(points, 0, [coverage], missing || ahead || ageless || odd || before), source: { dataset: 'queue-metrics', queryId: 'queue-now' } },
    };
  });

  const query: Handler = (call, scope, read) => {
    const node = session.node(session.graph(scope), call.input.target);
    const name = call.spec.variant as SeriesName;
    if (node.kind !== SERIES[name].target) throw unavailable();
    const { window, resolution } = call.input as unknown as { window: { from: string; to: string }; resolution: Resolution };
    return session.page(call, scope, () => (name === 'queue-backlog' ? backlog(read, scope, node) : history(read, scope, node, name, resolution, window)));
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'metrics.query': query }, signal) };
}
