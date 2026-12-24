/**
 * What is seen, what happened at the same time, and what might explain it.
 * Four levels, never mixed: an observation, a correlation, a hypothesis and a
 * cause that a person verified. This code gives the first three only.
 */
import { digestJson } from '../../../core/digest.ts';
import { CLOCK_SLACK_MS, join, timeline, type EvidenceEvent } from './events.ts';

export interface Window { readonly from: number; readonly to: number }
export type Component = 'frontend' | 'worker' | 'database' | 'queue';
export type Reason = 'not-permitted' | 'unavailable';
/** `through`: everything before this time has arrived. Later data may still come. */
export type Read<T> = { readonly state: 'read'; readonly through: number; readonly more: boolean; readonly items: readonly T[] } | { readonly state: Reason };

/** Counts for one resource in one short period. null is "not measured", which is not zero. */
export interface Bucket { readonly resourceRef: string; readonly from: number; readonly to: number; readonly requests: number | null; readonly errors: number | null; readonly backlog: number | null; /** Set when the counts are for one version only. */ readonly versionRef: string | null }
export interface Change {
  readonly ref: string; readonly kind: 'deployment' | 'configuration'; readonly resourceRef: string; readonly at: number;
  /** How far the clock of this source may be off, or null when nobody knows. */
  readonly offByMs: number | null;
  readonly versionRef: string | null; readonly buildRef: string | null;
}
/** The answer of #86: whether the frontend and the API that are live belong together. */
export interface ReleasePair { readonly state: 'compatible' | 'incompatible' | 'unknown'; readonly reasons: readonly string[]; readonly frontendRef: string | null; readonly apiRef: string | null }
/** A person's conclusion. It is stored elsewhere and only repeated here. */
export interface Review { readonly causeRef: string; readonly reviewRef: string }
export interface Facts {
  readonly releaseRef: string;
  readonly resources: readonly { readonly ref: string; readonly component: Component }[];
  readonly pair: Read<ReleasePair>;
  readonly buckets: Read<Bucket>;
  readonly changes: Read<Change>;
  /** Typed events from `logs.query`, or why there are none. */
  readonly events: Read<EvidenceEvent>;
  readonly reviews: readonly Review[];
}

/** 1 in 100 requests, and at least twice the earlier rate. Below 100 requests a rate says little. */
export const RULES = { minRequests: 100, badRate: 100, ratio: 2, backlog: 1_000, nearMs: 15 * 60_000, minEvents: 3, maxBuckets: 10_000, maxChanges: 200 } as const;
export type Level = 'correlation' | 'hypothesis' | 'verified';
export interface Signal { readonly ref: string; readonly level: 'observed'; readonly code: string; readonly resourceRef: string; readonly from: number; readonly to: number; readonly count: number; readonly basis: 'field' | 'text' }
export interface Cause {
  readonly ref: string; readonly code: 'release' | 'release-pair' | 'configuration' | 'queue-delay' | 'database' | 'unknown';
  /** The same number means that the evidence does not separate them. */
  readonly rank: number;
  readonly level: Level; readonly changeRef: string | null; readonly order: 'before' | 'uncertain' | 'none';
  readonly supporting: readonly string[]; readonly contrary: readonly string[];
  /** Other candidates from the same time. */
  readonly alongside: readonly string[];
  readonly reviewRef: string | null;
}
export interface ComponentState { readonly component: Component; readonly resourceRef: string; readonly state: 'healthy' | 'degraded' | 'unknown'; readonly reason: string }
export interface Investigation { readonly componentStates: readonly ComponentState[]; readonly signals: readonly Signal[]; readonly releasePair: ReleasePair; readonly possibleCauses: readonly Cause[]; readonly missingEvidence: readonly string[]; readonly notes: readonly string[] }

interface Span { readonly from: number; readonly to: number }
/** Only an order that holds for every possible clock error counts. */
export const order = (a: Span, b: Span): 'before' | 'after' | 'uncertain' => (a.to < b.from ? 'before' : a.from > b.to ? 'after' : 'uncertain');
const spanOf = (c: Pick<Change, 'at' | 'offByMs'>): Span => (c.offByMs === null ? { from: -Infinity, to: Infinity } : { from: c.at - c.offByMs, to: c.at + c.offByMs });
interface Cohort { readonly requests: number; readonly errors: number }
const cohort = (b: readonly Bucket[]): Cohort => ({ requests: b.reduce((n, x) => n + (x.requests ?? 0), 0), errors: b.reduce((n, x) => n + (x.errors ?? 0), 0) });
/** Whether errors are clearly more frequent in `b` than in `a`. Whole-number arithmetic. */
export function compare(a: Cohort, b: Cohort): 'risen' | 'not-risen' | 'insufficient' {
  if (a.requests < RULES.minRequests || b.requests < RULES.minRequests) return 'insufficient';
  return b.errors * 10_000 >= RULES.badRate * b.requests && b.errors * a.requests >= RULES.ratio * a.errors * b.requests && b.errors > 0 ? 'risen' : 'not-risen';
}
export const MAX_CAUSES = 40, MAX_SIGNALS = 100;
const count = (n: number | null): boolean => n === null || (Number.isSafeInteger(n) && n >= 0);

export function investigate(f: Facts, window: Window, now: number): Investigation {
  const missing = new Set<string>(), notes = new Set<string>(), known = new Set(f.resources.map((r) => r.ref));
  const id = (...parts: unknown[]): string => `ref_${digestJson(['incident', f.releaseRef, ...parts]).slice(0, 32)}`;
  const end = Math.min(window.to, now);
  function take<T>(name: string, r: Read<T>, max: number): { items: readonly T[]; complete: boolean } {
    if (r.state !== 'read') { missing.add(`${name}-${r.state}`); return { items: [], complete: false }; }
    if (r.through < end) missing.add(`${name}-late`);
    if (r.more || r.items.length > max) missing.add(`${name}-cut`);
    return { items: r.items.slice(0, max), complete: r.through >= end && !r.more && r.items.length <= max };
  }

  // Metrics: repeats are dropped, and two answers for one period are used by nobody.
  const metrics = take('metrics', f.buckets, RULES.maxBuckets), slots = new Map<string, Bucket | null>();
  for (const b of metrics.items) {
    if (!known.has(b.resourceRef) || !(b.from < b.to) || b.from < window.from || b.to > window.to || ![b.requests, b.errors, b.backlog].every(count) || (b.requests !== null && b.errors !== null && b.errors > b.requests)) { notes.add('metrics-dropped'); continue; }
    const key = `${b.resourceRef} ${b.from} ${b.to} ${b.versionRef}`, h = slots.get(key);
    if (h === undefined) slots.set(key, b);
    else if (h === null || digestJson(h) !== digestJson(b)) { slots.set(key, null); missing.add('metrics-conflicting'); }
  }
  const buckets = [...slots.values()].filter((b): b is Bucket => b !== null).sort((a, b) => a.from - b.from), of = (ref: string): Bucket[] => buckets.filter((b) => b.resourceRef === ref && b.versionRef === null);
  const bad = (b: Bucket): boolean => b.requests !== null && b.errors !== null && b.requests >= RULES.minRequests && b.errors * 10_000 >= RULES.badRate * b.requests;
  const full = (b: Bucket): boolean => b.backlog !== null && b.backlog >= RULES.backlog;

  const logs = take('logs', f.events, Infinity), line = timeline(logs.items, window, now), events = line.events.filter((e) => known.has(e.resourceRef));
  for (const n of line.notes) (n === 'events-cut' || n === 'conflicting-events' || n === 'events-from-the-future' ? missing : notes).add(n);

  const signals: Signal[] = [];
  const signal = (code: string, resourceRef: string, from: number, to: number, n: number, basis: Signal['basis'] = 'field'): Signal => { const s = { ref: id('signal', code, resourceRef, from), level: 'observed', code, resourceRef, from, to, count: n, basis } as const; signals.push(s); return s; };
  const componentStates: ComponentState[] = [], rises: { readonly signal: Signal; readonly resourceRef: string; readonly span: Span }[] = [], delays: { readonly signal: Signal; readonly resourceRef: string; readonly span: Span }[] = [];
  for (const { ref, component } of f.resources) {
    const b = of(ref), state = (s: ComponentState['state'], reason: string): void => { componentStates.push({ component, resourceRef: ref, state: s, reason }); };
    const covered = metrics.complete && b.length > 0 && b[0]!.from <= window.from && b.at(-1)!.to >= end && b.every((x, i) => i === 0 || x.from <= b[i - 1]!.to), last = b.at(-1);
    if (component === 'database') {
      const own = events.filter((e) => e.kind === 'd1-error' && e.resourceRef === ref);
      // Database errors are only in the logs, as text.
      if (own.length >= RULES.minEvents) state('degraded', 'database-errors'); else state('unknown', logs.complete ? 'no-direct-measure' : 'logs-missing');
      continue;
    }
    const hits = b.filter(component === 'queue' ? full : bad);
    if (hits.length) {
      const first = hits[0]!, s = signal(component === 'queue' ? 'queue-backlog' : 'error-rate', ref, first.from, hits.at(-1)!.to, component === 'queue' ? Math.max(...hits.map((h) => h.backlog!)) : hits.reduce((n, h) => n + h.errors!, 0));
      (component === 'queue' ? delays : rises).push({ signal: s, resourceRef: ref, span: { from: first.from - CLOCK_SLACK_MS, to: first.to + CLOCK_SLACK_MS } });
      state(hits.includes(last!) ? 'degraded' : covered ? 'healthy' : 'unknown', hits.includes(last!) ? (component === 'queue' ? 'backlog' : 'error-rate') : covered ? 'recovered' : 'metrics-incomplete');
    } else if (!b.length) state('unknown', 'metrics-missing');
    else if (!covered) state('unknown', 'metrics-incomplete');
    else if (component === 'queue') b.some((x) => x.backlog === null) ? state('unknown', 'metrics-incomplete') : state('healthy', 'backlog-low');
    else if (b.some((x) => x.requests === null || x.errors === null)) state('unknown', 'metrics-incomplete');
    // Without traffic there is nothing that could fail.
    else if (cohort(b).requests < RULES.minRequests) state('unknown', 'too-little-traffic');
    else state('healthy', 'errors-low');
  }
  const groups = new Map<string, EvidenceEvent[]>();
  for (const e of events) { const k = `${e.kind} ${e.code} ${e.resourceRef}`; const g = groups.get(k); if (g) g.push(e); else groups.set(k, [e]); }
  const logged = new Map<EvidenceEvent['kind'], Signal[]>();
  for (const [, g] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) { const e = g[0]!; const s = signal(e.kind === 'http-status' ? e.code : `${e.kind}-${e.code}`, e.resourceRef, e.at, g.at(-1)!.at, g.length, e.basis); logged.set(e.kind, [...(logged.get(e.kind) ?? []), s]); }

  const pair: ReleasePair = f.pair.state === 'read' && f.pair.items.length === 1 ? f.pair.items[0]! : { state: 'unknown', reasons: ['pair-not-observed'], frontendRef: null, apiRef: null };
  if (pair.state === 'unknown') missing.add('release-pair-unknown');

  const changed = take('changes', f.changes, RULES.maxChanges), changes = new Map<string, Change>();
  for (const c of changed.items) { if (!known.has(c.resourceRef) || c.at < window.from || c.at >= window.to) notes.add('changes-outside'); else changes.set(c.ref, c); if (c.offByMs === null) missing.add('clock-uncertain'); }

  // What has to be explained is the first rise of errors. A delay alone is a signal, and is explained the same way.
  const effects = rises.length ? rises : delays;
  const effect = [...effects].sort((a, b) => a.span.from - b.span.from)[0] ?? null;
  const causes: Omit<Cause, 'rank' | 'alongside' | 'reviewRef'>[] = [], when = new Map<string, Span>();
  const add = (code: Cause['code'], changeRef: string | null, span: Span, linked: boolean, supporting: string[], contrary: string[]): void => {
    const o = order(span, effect!.span);
    // A cause does not come after its effect.
    if (o === 'after') { notes.add('later-changes-ruled-out'); return; }
    const ref = id('cause', code, changeRef ?? supporting[0]);
    when.set(ref, span);
    causes.push({ ref, code, changeRef, order: o, level: linked && o === 'before' && !contrary.length ? 'hypothesis' : 'correlation', supporting: [...new Set(supporting)], contrary: [...new Set(contrary)] });
  };
  if (effect) {
    const target = of(effect.resourceRef), at = effect.signal.ref;
    const across = (span: Span) => (rises.length ? compare(cohort(target.filter((b) => b.to <= span.from)), cohort(target.filter((b) => b.from >= span.to))) : 'insufficient');
    for (const c of [...changes.values()].sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1))) {
      const span = spanOf(c), supporting = [c.ref, at], contrary: string[] = [];
      const around = across(span);
      if (around === 'insufficient') { if (rises.length) missing.add('cohort-too-small'); } else if (around === 'not-risen') contrary.push(at);
      let linked = false;
      if (c.kind === 'deployment' && c.versionRef && c.resourceRef === effect.resourceRef) {
        // Both versions at the same time and under the same traffic: the best evidence there is here.
        const own = buckets.filter((b) => b.resourceRef === c.resourceRef && b.versionRef === c.versionRef && b.from >= span.to), times = new Set(own.map((b) => `${b.from} ${b.to}`)), others = buckets.filter((b) => b.resourceRef === c.resourceRef && b.versionRef !== null && b.versionRef !== c.versionRef && times.has(`${b.from} ${b.to}`));
        const side = compare(cohort(others), cohort(own));
        if (side === 'risen') { linked = around !== 'not-risen'; supporting.push(signal('version-differs', c.resourceRef, own[0]!.from, own.at(-1)!.to, cohort(own).errors).ref); }
        if (side === 'not-risen') contrary.push(signal('versions-alike', c.resourceRef, own[0]!.from, own.at(-1)!.to, cohort(others).errors).ref);
        if (side === 'insufficient') missing.add('no-version-comparison');
      }
      add(c.kind === 'deployment' ? 'release' : 'configuration', c.ref, span, linked, supporting, contrary);
    }
    if (pair.state === 'incompatible') {
      const parts = [...changes.values()].filter((c) => c.kind === 'deployment' && f.resources.some((r) => r.ref === c.resourceRef && (r.component === 'frontend' || r.component === 'worker')));
      const latest = parts.sort((a, b) => a.at - b.at).at(-1);
      // Contracts that differ explain failing calls. When the pair came to be decides whether they explain these.
      const span = latest ? spanOf(latest) : { from: -Infinity, to: Infinity };
      add('release-pair', latest?.ref ?? null, span, latest !== undefined, [pair.apiRef, pair.frontendRef, latest?.ref ?? null, at].filter((r): r is string => r !== null), across(span) === 'not-risen' ? [at] : []);
    }
    if (rises.length) for (const d of delays) add('queue-delay', null, d.span, false, [d.signal.ref, at], []);
    const db = (logged.get('d1-error') ?? []).filter((s) => s.count >= RULES.minEvents);
    if (db.length && rises.length) {
      // The same trace in both kinds of events supports it. The class itself is text, so it stays a correlation.
      const traces = [...new Set(events.filter((e) => e.kind === 'd1-error' && e.correlationRef).map((e) => e.correlationRef!))].slice(0, 200), joined = traces.map((t) => join(events, t));
      if (joined.some((j) => j.state === 'conflict')) missing.add('trace-conflict');
      const both = joined.filter((j) => j.state === 'joined' && j.events.some((e) => e.kind !== 'd1-error')).flatMap((j) => j.events.map((e) => e.ref)).slice(0, 10);
      add('database', null, { from: db[0]!.from - CLOCK_SLACK_MS, to: db[0]!.from + CLOCK_SLACK_MS }, false, [...db.map((s) => s.ref), at, ...both], []);
    }
  }
  const near = (a: string, b: string): boolean => { const x = when.get(a)!, y = when.get(b)!; return x.from - y.to <= RULES.nearMs && y.from - x.to <= RULES.nearMs; };
  const score = (c: (typeof causes)[number]): number => (c.level === 'hypothesis' ? 4 : 0) + (c.order === 'before' ? 2 : 0) - (c.contrary.length ? 3 : 0);
  const scores = [...new Set(causes.map(score))].sort((a, b) => b - a), reviewed = new Map(f.reviews.map((r) => [r.causeRef, r.reviewRef]));
  const possibleCauses: Cause[] = causes.map((c): Cause => {
    const reviewRef = reviewed.get(c.ref) ?? null, ok = reviewRef !== null && !c.contrary.length;
    if (reviewRef && !ok) notes.add('review-contradicted');
    return { ...c, rank: scores.indexOf(score(c)) + 1, level: ok ? 'verified' : c.level, alongside: causes.filter((o) => o.ref !== c.ref && near(c.ref, o.ref)).map((o) => o.ref), reviewRef };
  }).sort((a, b) => a.rank - b.rank || (a.ref < b.ref ? -1 : 1));
  if (possibleCauses.length > MAX_CAUSES) { possibleCauses.length = MAX_CAUSES; missing.add('causes-cut'); }
  if (possibleCauses.length > 1 && possibleCauses[0]!.level === 'correlation' && possibleCauses.filter((c) => c.rank === 1).length > 1) notes.add('causes-not-separable');
  // Something nobody has seen is always possible until a person has concluded otherwise.
  if (effect && !possibleCauses.some((c) => c.level === 'verified')) possibleCauses.push({ ref: id('cause', 'unknown'), code: 'unknown', rank: scores.length + 1, level: 'correlation', changeRef: null, order: 'none', supporting: [], contrary: [], alongside: [], reviewRef: null });
  signals.sort((a, b) => a.from - b.from || (a.ref < b.ref ? -1 : 1));
  if (signals.length > MAX_SIGNALS) { signals.length = MAX_SIGNALS; missing.add('signals-cut'); }
  return { componentStates, signals, releasePair: pair, possibleCauses, missingEvidence: [...missing].sort(), notes: [...notes].sort() };
}
