/**
 * What is seen, what happened at the same time, and what might explain it.
 * Four levels, never mixed: an observation, a correlation, a hypothesis and a
 * cause that a person verified. This code gives the first three only.
 */
import { digestJson } from '../../../core/digest.ts';
import { CLOCK_SLACK_MS, EVENT_CODES, EVENT_KINDS, join, timeline, type EvidenceEvent } from './events.ts';
import { isNote, parseBucket, parseChange, parseEvent, parsePair, parseResource, parseReview, type Bucket, type Change, type Component, type Facts, type Read, type ReleasePair, type Window } from './facts.ts';

/**
 * Errors count from 1 in 100 requests, from five on, and as a rise when they
 * are at least twice as frequent as before. Below 100 requests a rate says little.
 * A queue is in trouble from 1,000 messages on, or when one has waited an hour.
 */
export const RULES = { minRequests: 100, minErrors: 5, badRate: 100, ratio: 2, backlog: 1_000, oldestSeconds: 3_600, nearMs: 15 * 60_000, minEvents: 3, maxBuckets: 10_000, maxChanges: 200 } as const;
/** Small enough that the longest answer fits into the 64 KiB of the server. */
export const MOST = { parts: 50, signals: 50, effects: 3, causes: 8, refs: 5 } as const;
export type Level = 'correlation' | 'hypothesis' | 'verified';
export interface Signal { readonly ref: string; readonly level: 'observed'; readonly code: string; readonly resourceRef: string; readonly from: number; readonly to: number; readonly count: number; readonly basis: 'field' | 'text' }
export interface Cause {
  /** Stands for this cause of this effect in this window. A review of another incident does not fit. */
  readonly ref: string;
  /** The signal that is to be explained. */
  readonly effectRef: string;
  readonly code: 'release' | 'release-pair' | 'configuration' | 'queue-delay' | 'database' | 'unknown';
  /** Within one effect. The same number means that the evidence does not separate them. */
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
const cohort = (b: readonly { readonly requests: number | null; readonly errors: number | null }[]): Cohort => ({ requests: b.reduce((n, x) => n + (x.requests ?? 0), 0), errors: b.reduce((n, x) => n + (x.errors ?? 0), 0) });
const isBad = (c: Cohort): boolean => c.errors >= RULES.minErrors && c.errors * 10_000 >= RULES.badRate * c.requests;
const times = (a: Cohort, b: Cohort, n: number): boolean => BigInt(b.errors) * BigInt(a.requests) >= BigInt(n) * BigInt(a.errors) * BigInt(b.requests);
/** Whether errors are clearly more frequent in `b` than in `a`. */
export function compare(a: Cohort, b: Cohort): 'risen' | 'not-risen' | 'insufficient' {
  if (a.requests < RULES.minRequests || b.requests < RULES.minRequests) return 'insufficient';
  return isBad(b) && times(a, b, RULES.ratio) ? 'risen' : 'not-risen';
}

/**
 * Compares two versions within each period and adds up the differences. Traffic
 * moves to a new version while the errors of everything rise, so totals over
 * several periods would blame the new version for the time it ran in.
 */
export function compareWithin(pairs: readonly { readonly old: Cohort; readonly fresh: Cohort }[]): 'risen' | 'not-risen' | 'insufficient' {
  const old = cohort(pairs.map((p) => p.old)), fresh = cohort(pairs.map((p) => p.fresh));
  if (old.requests < RULES.minRequests || fresh.requests < RULES.minRequests) return 'insufficient';
  // The ratio of Mantel and Haenszel, in whole numbers.
  let a = 0n, b = 0n;
  for (const p of pairs) { const all = BigInt(p.old.requests + p.fresh.requests); if (all) { a += (BigInt(p.old.errors) * BigInt(p.fresh.requests) * 1_000_000n) / all; b += (BigInt(p.fresh.errors) * BigInt(p.old.requests) * 1_000_000n) / all; } }
  return isBad(fresh) && b >= BigInt(RULES.ratio) * a && b > 0n ? 'risen' : 'not-risen';
}

/**
 * Neighbouring periods joined until a rate means something: enough requests, and
 * either five errors or fewer than 1 in 100. `joined`: no gap since the slice before.
 */
interface Slice extends Span, Cohort { readonly bad: boolean; readonly joined: boolean }
export function slices(buckets: readonly Bucket[]): Slice[] {
  const out: Slice[] = [];
  let open: { from: number; to: number; requests: number; errors: number; joined: boolean } | null = null, end = NaN;
  const close = (): void => { if (open) out.push({ ...open, bad: isBad(open) }); open = null; };
  for (const b of buckets) {
    if (b.requests === null || b.errors === null) { close(); end = NaN; continue; }
    if (b.from !== end) close();
    // Clear trouble starts a slice of its own, so that its beginning stays sharp.
    else if (open && (open as Cohort).requests >= RULES.minRequests && b.requests >= RULES.minRequests && isBad({ requests: b.requests, errors: b.errors })) close();
    const o = open as { from: number; to: number; requests: number; errors: number; joined: boolean } | null;
    open = o ? { ...o, to: b.to, requests: o.requests + b.requests, errors: o.errors + b.errors } : { from: b.from, to: b.to, requests: b.requests, errors: b.errors, joined: b.from === end };
    end = b.to;
    if (open.requests >= RULES.minRequests && (open.errors >= RULES.minErrors || open.errors * 10_000 < RULES.badRate * open.requests)) close();
  }
  close();
  return out;
}
/** One stretch of trouble. `began`: the span in which it must have started, from the last good measurement on. */
interface Run { readonly resourceRef: string; readonly from: number; readonly to: number; readonly began: Span; readonly total: Cohort; readonly peak: number; /** Good measurements followed. */ readonly ended: boolean }
function runs(resourceRef: string, all: readonly (Span & Cohort & { readonly bad: boolean; readonly peak: number })[]): Run[] {
  const out: Run[] = [];
  for (let i = 0; i < all.length; i++) {
    if (!all[i]!.bad) continue;
    let j = i;
    while (all[j + 1]?.bad) j++;
    const part = all.slice(i, j + 1), first = part[0]!, before = all[i - 1];
    out.push({ resourceRef, from: first.from, to: part.at(-1)!.to, began: { from: before ? before.to - CLOCK_SLACK_MS : -Infinity, to: first.to + CLOCK_SLACK_MS }, total: cohort(part), peak: Math.max(...part.map((p) => p.peak)), ended: j + 1 < all.length });
    i = j;
  }
  return out;
}

export function investigate(f: Facts, window: Window, now: number): Investigation {
  const missing = new Set<string>(), notes = new Set<string>((Array.isArray(f.notes) ? f.notes : []).filter(isNote).slice(0, 10)), end = Math.min(window.to, now);
  const id = (...parts: unknown[]): string => `ref_${digestJson(['incident', f.releaseRef, ...parts]).slice(0, 32)}`;
  /** Reads one source, item by item. */
  function take<T>(name: string, r: Read<T>, parse: (v: unknown) => T | null, max: number): { items: T[]; complete: boolean } {
    if (r?.state !== 'read') { missing.add(`${name}-${r?.state === 'not-permitted' ? 'not-permitted' : 'unavailable'}`); return { items: [], complete: false }; }
    if (!Array.isArray(r.items) || !Number.isFinite(r.through)) { missing.add(`${name}-unreadable`); return { items: [], complete: false }; }
    const some = r.items.slice(0, max), items = some.map(parse).filter((x): x is Awaited<T> => x !== null) as T[], cut = r.more !== false || r.items.length > max;
    if (r.through < end) missing.add(`${name}-late`);
    if (cut) missing.add(`${name}-cut`);
    if (items.length < some.length) missing.add(`${name}-unreadable`);
    return { items, complete: r.through >= end && !cut && items.length === some.length };
  }
  /** Keeps one item for each key. Two that differ cannot both be right, so none is used. */
  function settle<T extends object>(name: string, items: readonly T[], key: (x: T) => string): T[] {
    const held = new Map<string, T | null>();
    for (const x of items) { const k = key(x), h = held.get(k); if (h === undefined) held.set(k, x); else if (h === null || digestJson(h) !== digestJson(x)) { held.set(k, null); missing.add(`${name}-conflicting`); } }
    return [...held.values()].filter((x): x is T => x !== null);
  }
  const given = Array.isArray(f.resources) ? f.resources : [], readable = given.map(parseResource).filter((r) => r !== null);
  if (!readable.length) missing.add('resources-missing');
  if (readable.length < given.length) missing.add('resources-unreadable');
  const resources = settle('resources', readable, (r) => r.ref), known = new Map(resources.map((r) => [r.ref, r]));

  const metrics = take('metrics', f.buckets, parseBucket, RULES.maxBuckets);
  const buckets = settle('metrics', metrics.items.filter((b) => {
    if (b.from >= now) { missing.add('metrics-from-the-future'); return false; }
    if (!known.has(b.resourceRef) || b.from < window.from || b.to > window.to) { notes.add('metrics-outside'); return false; }
    return true;
  }), (b) => `${b.resourceRef} ${b.from} ${b.versionRef}`).sort((a, b) => a.from - b.from);
  const logs = take('logs', f.events, (v) => { const e = parseEvent(v); return e && EVENT_KINDS.includes(e.kind) && EVENT_CODES.includes(e.code) && (e.basis === 'field' || e.basis === 'text') ? e : null; }, Infinity);
  const line = timeline(logs.items, window, now), events = line.events.filter((e) => known.has(e.resourceRef));
  for (const n of line.notes) (n === 'events-cut' || n === 'conflicting-events' || n === 'events-from-the-future' ? missing : notes).add(n);

  const signals: Signal[] = [];
  const signal = (code: string, resourceRef: string, from: number, to: number, count: number, basis: Signal['basis'] = 'field'): string => { const ref = id('signal', code, resourceRef, from); if (!signals.some((s) => s.ref === ref)) signals.push({ ref, level: 'observed', code, resourceRef, from, to, count, basis }); return ref; };
  const parts: ComponentState[] = [], rises: Run[] = [], delays: Run[] = [];
  const databaseOf = (e: EvidenceEvent): string | null => { const r = known.get(e.resourceRef)!; return r.component === 'database' ? r.ref : r.uses?.length === 1 ? r.uses[0]! : null; };
  const d1 = events.filter((e) => e.kind === 'd1-error');
  /** Typed events of failed requests, clearly more than the metrics counted. One request can have an event of each kind. */
  const disagree = (ref: string, errors: number): boolean => { const of = (kind: string, codes?: string): number => events.filter((e) => e.resourceRef === ref && e.kind === kind && (!codes || e.code === codes)).length, seen = Math.max(of('worker-error'), of('http-status', 'http-5xx')); return seen >= RULES.minErrors && seen > RULES.ratio * errors; };
  for (const { ref, component } of resources) {
    const state = (s: ComponentState['state'], reason: string): void => { parts.push({ component, resourceRef: ref, state: s, reason }); };
    if (component === 'database') {
      // Database errors are only in the logs, as text, and a log row names the Worker.
      if (d1.filter((e) => databaseOf(e) === ref).length >= RULES.minEvents) state('degraded', 'database-errors');
      else if (d1.some((e) => databaseOf(e) === null && known.get(e.resourceRef)!.uses?.includes(ref))) state('unknown', 'several-databases');
      else state('unknown', logs.complete ? 'no-direct-measure' : 'logs-missing');
      continue;
    }
    const b = buckets.filter((x) => x.resourceRef === ref && x.versionRef === null), queue = component === 'queue';
    if (!b.length) { missing.add('metrics-missing'); state('unknown', 'metrics-missing'); continue; }
    /** Messages without an age may be stuck, and an old message in an empty queue cannot be. Neither shows a queue that works. */
    const isFull = (x: Bucket): boolean => x.backlog! >= RULES.backlog || (x.backlog! > 0 && (x.oldestAgeSeconds ?? 0) >= RULES.oldestSeconds), isVague = (x: Bucket): boolean => x.backlog !== null && !isFull(x) && (x.backlog > 0) !== (typeof x.oldestAgeSeconds === 'number');
    const vague = queue && b.some(isVague);
    if (vague) missing.add('message-age-unknown');
    const measured = b.every((x) => (queue ? x.backlog !== null : x.requests !== null && x.errors !== null)), covered = measured && b[0]!.from <= window.from && b.at(-1)!.to >= end && b.every((x, i) => i === 0 || x.from === b[i - 1]!.to);
    if (!covered) missing.add('metrics-gap');
    const all = queue ? b.filter((x) => x.backlog !== null && !isVague(x)).map((x) => ({ from: x.from, to: x.to, requests: 0, errors: 0, bad: isFull(x), peak: x.backlog! })) : slices(b).map((x) => ({ ...x, peak: 0 }));
    const found = runs(ref, all);
    for (const r of found) signal(queue ? 'queue-backlog' : 'error-rate', ref, r.from, r.to, queue ? r.peak : r.total.errors);
    // Trouble that is no rise over what was measured before is still trouble, but nothing in this window started it.
    (queue ? delays : rises).push(...found.map((r) => { const before = cohort(all.filter((x) => x.to <= r.from)); return queue || compare(before, r.total) === 'risen' ? r : { ...r, began: { from: -Infinity, to: r.began.to } }; }));
    const last = found.at(-1), rest = cohort(all.filter((x) => !last || x.from >= last.to)), enough = queue || rest.requests >= RULES.minRequests;
    if (last && last.to >= all.at(-1)!.to && all.at(-1)!.to >= b.at(-1)!.to) state('degraded', !queue ? 'error-rate' : last.peak >= RULES.backlog ? 'backlog' : 'messages-stuck');
    else if (!covered || !metrics.complete) state('unknown', 'metrics-incomplete');
    else if (vague) state('unknown', 'message-age-unknown');
    else if (!enough) state('unknown', 'too-little-traffic');
    else if (disagree(ref, cohort(b).errors)) { missing.add('metrics-and-logs-disagree'); state('unknown', 'logs-disagree'); }
    else state('healthy', last ? 'recovered' : queue ? 'backlog-low' : 'errors-low');
  }
  const groups = new Map<string, EvidenceEvent[]>();
  for (const e of events) { const k = `${e.kind} ${e.code} ${e.resourceRef}`, g = groups.get(k); if (g) g.push(e); else groups.set(k, [e]); }
  const database: { readonly ref: string; readonly at: Span; readonly resourceRef: string; readonly events: readonly EvidenceEvent[] }[] = [];
  for (const [, g] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const e = g[0]!, ref = signal(e.kind === 'http-status' ? e.code : `${e.kind}-${e.code}`, e.resourceRef, e.at, g.at(-1)!.at, g.length, e.basis);
    // It starts where several come close together. One early stray says nothing about the start.
    const first = g.find((x, i) => (g[i + RULES.minEvents - 1]?.at ?? Infinity) - x.at <= RULES.nearMs);
    if (e.kind === 'd1-error' && g.length >= RULES.minEvents) database.push({ ref, at: first ? { from: first.at, to: first.at } : { from: e.at, to: g.at(-1)!.at }, resourceRef: e.resourceRef, events: g });
  }

  const changed = take('changes', f.changes, parseChange, RULES.maxChanges), changes = settle('changes', changed.items.filter((c) => {
    if (!known.has(c.resourceRef) || c.at < window.from || c.at >= window.to) { notes.add('changes-outside'); return false; }
    if (c.offByMs === null) missing.add('clock-uncertain');
    return true;
  }), (c) => c.ref).sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1));

  const pairRead = f.pair?.state === 'read' && Array.isArray(f.pair.items) ? f.pair : null;
  // If there may be a second answer, there is none. An old one is shown and explains nothing.
  if (pairRead && pairRead.more !== false) missing.add('release-pair-cut');
  const pairLate = pairRead !== null && !(pairRead.through >= end);
  if (pairLate) missing.add('release-pair-late');
  const seenPair = pairRead && pairRead.more === false && pairRead.items.length === 1 ? parsePair(pairRead.items[0]) : null, handles = new Set([...known.keys(), ...changes.flatMap((c) => [c.ref, c.versionRef, c.buildRef]), ...buckets.map((b) => b.versionRef)]);
  // A handle that nothing else in this release knows is not repeated.
  const own = (r: string | null): string | null => (r !== null && handles.has(r) ? r : null);
  const pair: ReleasePair = seenPair ? { ...seenPair, frontendRef: own(seenPair.frontendRef), apiRef: own(seenPair.apiRef) } : { state: 'unknown', reasons: ['pair-not-observed'], frontendRef: null, apiRef: null };
  if (pair.state === 'unknown') missing.add('release-pair-unknown');
  /** The resources that the two sides of the pair run on, as far as this release shows them. */
  const sides = new Set([pair.frontendRef, pair.apiRef].flatMap((r) => (r === null ? [] : [...(known.has(r) ? [r] : []), ...changes.filter((c) => [c.ref, c.versionRef, c.buildRef].includes(r)).map((c) => c.resourceRef), ...buckets.filter((b) => b.versionRef === r).map((b) => b.resourceRef)])));

  const reviews = new Map((Array.isArray(f.reviews) ? f.reviews : []).map(parseReview).filter((r) => r !== null).map((r) => [r.causeRef, r.reviewRef]));
  /** The candidates for one stretch of trouble. */
  function explain(effect: Run, isQueue: boolean): Cause[] {
    const effectRef = id('signal', isQueue ? 'queue-backlog' : 'error-rate', effect.resourceRef, effect.from), found: Omit<Cause, 'rank' | 'alongside' | 'reviewRef'>[] = [], when = new Map<string, Span>();
    if (effect.began.from === -Infinity) missing.add('start-not-seen');
    const add = (code: Cause['code'], changeRef: string | null, span: Span, linked: boolean, supporting: string[], contrary: string[]): void => {
      const o = order(span, effect.began);
      // A cause does not come after its effect.
      if (o === 'after') { notes.add('later-changes-ruled-out'); return; }
      const ref = id('cause', code, changeRef ?? supporting[0], effectRef);
      when.set(ref, span);
      found.push({ ref, effectRef, code, changeRef, order: o, level: linked && o === 'before' && !contrary.length ? 'hypothesis' : 'correlation', supporting: [...new Set(supporting)], contrary: [...new Set(contrary)] });
    };
    /** Facts that speak against a change: the same trouble before it, or trouble that ended while the change stayed. */
    const against = (span: Span, changeRef: string | null, where: readonly string[]): string[] => {
      if (isQueue) return [];
      const earlier = rises.filter((r) => r.resourceRef === effect.resourceRef && r.to <= span.from && times(effect.total, r.total, 1)).map((r) => signal('error-rate', r.resourceRef, r.from, r.to, r.total.errors));
      const undone = changes.some((c) => c.ref !== changeRef && (where.includes(c.resourceRef) || c.resourceRef === effect.resourceRef) && c.at > effect.from && order(spanOf(c), { from: effect.to + RULES.nearMs, to: Infinity }) === 'before');
      return [...earlier, ...(effect.ended && !undone ? [signal('ended-by-itself', effect.resourceRef, effect.to, end, 0)] : [])];
    };
    const alike = new Map<string, string>();
    for (const c of changes) {
      const span = spanOf(c), supporting = [c.ref, effectRef], contrary = against(span, c.ref, [c.resourceRef]);
      let linked = false;
      if (!isQueue && c.kind === 'deployment' && c.versionRef && c.resourceRef === effect.resourceRef) {
        // Both versions in the same periods and during the trouble: the best evidence there is here.
        const during = buckets.filter((b) => b.resourceRef === c.resourceRef && b.versionRef !== null && b.requests !== null && b.errors !== null && b.from >= span.to && b.from < effect.to && b.to > effect.from);
        const fresh = new Set(during.filter((b) => b.versionRef === c.versionRef).map((b) => b.from)), old = new Set(during.filter((b) => b.versionRef !== c.versionRef).map((b) => b.from)), both = during.filter((b) => fresh.has(b.from) && old.has(b.from));
        const mine = cohort(both.filter((b) => b.versionRef === c.versionRef)), others = cohort(both.filter((b) => b.versionRef !== c.versionRef)), at = [...new Set(both.map((b) => b.from))], side = compareWithin(at.map((from) => { const p = both.filter((b) => b.from === from); return { fresh: cohort(p.filter((b) => b.versionRef === c.versionRef)), old: cohort(p.filter((b) => b.versionRef !== c.versionRef)) }; }));
        if (side === 'risen') { linked = true; supporting.push(signal('version-differs', c.resourceRef, both[0]!.from, both.at(-1)!.to, mine.errors)); } else if (side === 'not-risen' && isBad(others)) { alike.set(c.ref, signal('versions-alike', c.resourceRef, both[0]!.from, both.at(-1)!.to, others.errors)); contrary.push(alike.get(c.ref)!); } else missing.add('no-version-comparison');
      }
      add(c.kind === 'deployment' ? 'release' : 'configuration', c.ref, span, linked, supporting, contrary);
    }
    if (!isQueue) {
      if (pair.state === 'incompatible') {
        const latest = changes.filter((c) => c.kind === 'deployment' && (sides.size ? sides.has(c.resourceRef) : ['frontend', 'worker'].includes(known.get(c.resourceRef)!.component))).at(-1), same = latest ? alike.get(latest.ref) : undefined, span = latest ? spanOf(latest) : { from: -Infinity, to: Infinity };
        // Contracts that differ explain failing calls between these two. When the pair came to be decides whether they explain these.
        add('release-pair', latest?.ref ?? null, span, latest !== undefined && !pairLate && sides.has(effect.resourceRef), [pair.apiRef, pair.frontendRef, latest?.ref ?? null, effectRef].filter((r): r is string => r !== null), [...against(span, latest?.ref ?? null, [...sides]), ...(same ? [same] : [])]);
      }
      for (const d of delays) add('queue-delay', null, d.began, false, [id('signal', 'queue-backlog', d.resourceRef, d.from), effectRef], []);
      for (const g of database.filter((x) => x.resourceRef === effect.resourceRef || known.get(effect.resourceRef)!.uses?.includes(x.resourceRef))) {
        // The same trace in both kinds of events supports it. The class itself is text, so it stays a correlation.
        const joined = [...new Set(g.events.flatMap((e) => (e.correlationRef ? [e.correlationRef] : [])))].slice(0, 100).map((t) => join(events, t));
        if (joined.some((j) => j.state === 'conflict')) missing.add('trace-conflict');
        const shared = joined.filter((j) => j.state === 'joined' && j.events.some((e) => e.kind !== 'd1-error')).flatMap((j) => j.events.map((e) => e.ref));
        add('database', null, { from: g.at.from - CLOCK_SLACK_MS, to: g.at.to + CLOCK_SLACK_MS }, false, [g.ref, effectRef, ...shared], []);
      }
    }
    const near = (a: string, b: string): boolean => { const x = when.get(a)!, y = when.get(b)!; return x.from - y.to <= RULES.nearMs && y.from - x.to <= RULES.nearMs; };
    const score = (c: (typeof found)[number]): number => (c.level === 'hypothesis' ? 4 : 0) + (c.order === 'before' ? 2 : 0) - (c.contrary.length ? 3 : 0), scores = [...new Set(found.map(score))].sort((a, b) => b - a);
    const causes = found.map((c): Cause => {
      const reviewRef = reviews.get(c.ref) ?? null, ok = reviewRef !== null && !c.contrary.length;
      if (reviewRef && !ok) notes.add('review-contradicted');
      return { ...c, rank: scores.indexOf(score(c)) + 1, level: ok ? 'verified' : c.level, alongside: found.filter((o) => o.ref !== c.ref && near(c.ref, o.ref)).map((o) => o.ref), reviewRef };
    }).sort((a, b) => a.rank - b.rank || (a.ref < b.ref ? -1 : 1));
    if (causes[0]?.level === 'correlation' && causes[1]?.rank === 1) notes.add('causes-not-separable');
    if (causes.length > MOST.causes) { causes.length = MOST.causes; missing.add('causes-cut'); }
    // Something nobody has seen is always possible until a person has concluded otherwise.
    if (!causes.some((c) => c.level === 'verified')) causes.push({ ref: id('cause', 'unknown', effectRef), effectRef, code: 'unknown', rank: scores.length + 1, level: 'correlation', changeRef: null, order: 'none', supporting: [], contrary: [], alongside: [], reviewRef: null });
    return causes;
  }
  // The largest trouble first. A delay is explained by itself only when nothing fails.
  const effects = rises.length ? [...rises].sort((a, b) => b.total.errors - a.total.errors || a.from - b.from) : [...delays].sort((a, b) => b.peak - a.peak || a.from - b.from);
  if (effects.length > MOST.effects) missing.add('effects-cut');
  const possibleCauses = effects.slice(0, MOST.effects).flatMap((e) => explain(e, !rises.length));

  // What a cause points at comes first, then what is wrong comes before what is fine.
  const used = new Set(possibleCauses.flatMap((c) => [c.effectRef, ...c.supporting.slice(0, MOST.refs), ...c.contrary.slice(0, MOST.refs)])), worst = { degraded: 0, unknown: 1, healthy: 2 };
  signals.sort((a, b) => Number(used.has(b.ref)) - Number(used.has(a.ref)) || a.from - b.from || (a.ref < b.ref ? -1 : 1));
  if (signals.length > MOST.signals) { signals.length = MOST.signals; missing.add('signals-cut'); }
  signals.sort((a, b) => a.from - b.from || (a.ref < b.ref ? -1 : 1));
  if (parts.length > MOST.parts) { parts.sort((a, b) => worst[a.state] - worst[b.state]); parts.length = MOST.parts; missing.add('parts-cut'); }
  return { componentStates: parts, signals, releasePair: pair, possibleCauses, missingEvidence: [...missing].sort(), notes: [...notes].sort() };
}
