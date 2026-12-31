/**
 * The facts of a release from tools that exist: `metrics.query` (#91) and
 * `worker.inspect` (#86). What they do not measure stays null or is left out:
 * nothing is filled in, and no log is asked for.
 */
import { isDenseArray, isPlainObject } from '../../../core/json-schema.ts';
import type { TrustedSession } from '../../mcp/server/contract.ts';
import { isRef, type Bucket, type Change, type Read, type ReleasePair, type Resource, type Review } from './facts.ts';
import type { FactsPort } from './tools.ts';

/** The part of an answer that is used. Both tools give more. */
export interface Answer { readonly status: string; readonly data?: unknown; readonly observedAt: string; readonly next?: string; readonly warnings?: readonly string[] }
/** The two tools under the authority of one session. */
export interface EvidenceTools { call(tool: 'metrics.query' | 'worker.inspect', input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<Answer> }
export interface ToolFactsOptions {
  /** The tools of this session, or null when it has none. */
  readonly tools: (session: TrustedSession) => EvidenceTools | null;
  /** What belongs to a release. No tool says it, so the host states it, with the refs that the tools of this session use. Null for a release of anybody else. */
  readonly release: (session: TrustedSession, releaseRef: string) => { readonly resources: readonly Resource[]; readonly reviews?: readonly Review[] } | null;
  readonly newRequestId: () => string;
  /** How far the clock behind deployment times may be off. Nobody states it for the provider, so it is unknown unless the host knows better. */
  readonly offByMs?: number | null;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** `metrics.query` gives at most 300 steps, in pages of at most 100. */
const MOST_STEPS = 300, PAGE = 100, MAX_PAGES = 10;
type Item = Readonly<Record<string, unknown>>;
interface Listing { readonly items: readonly Item[]; readonly beside: Item; readonly observedAt: number; readonly more: boolean }
type Failed = { readonly state: 'not-permitted' | 'unavailable' };
const isListing = (x: Listing | Failed): x is Listing => 'items' in x;
const timeOf = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const numberOr = (v: unknown): number | null => (typeof v === 'number' ? v : null);
/** Several readings of one kind. `whole`: one that failed leaves a gap that nothing else would show. When all failed, it is only a refusal if all were refused. */
const gather = <T>(all: readonly (Listing | Failed)[], items: readonly T[], o: { readonly through?: number; readonly whole: boolean }): Read<T> => {
  const read = all.filter(isListing);
  if (read.length) return { state: 'read', through: Math.min(o.through ?? Infinity, ...read.map((l) => l.observedAt)), more: read.some((l) => l.more) || (o.whole && read.length < all.length), items };
  if (!all.length) return { state: 'unavailable' };
  return { state: (all as readonly Failed[]).every((f) => f.state === 'not-permitted') ? 'not-permitted' : 'unavailable' };
};

/** Requests and failures of one step. A rate without a denominator is a true zero. Any other gap is no number. */
export function countsOf(i: Item): { readonly requests: number | null; readonly errors: number | null } {
  const { state, numerator, denominator } = i, known = state === 'measured' || (state === 'unknown' && numerator === 0 && denominator === 0);
  return known ? { requests: numberOr(denominator), errors: numberOr(numerator) } : { requests: null, errors: null };
}
/** The one version that a deployment brought in, or null when there are several or the deployment before it is not known. */
export function broughtIn(now: unknown, before: unknown): string | null {
  const versions = (d: unknown): string[] | null => (isDenseArray(d) && d.every((t) => isPlainObject(t) && isRef(t['version'])) ? d.map((t) => (t as Item)['version'] as string) : null);
  const mine = versions(now), old = versions(before);
  if (mine?.length === 1) return mine[0]!;
  const fresh = mine && old ? mine.filter((v) => !old.includes(v)) : [];
  return fresh.length === 1 ? fresh[0]! : null;
}

/** Steps that can still grow are marked one by one. Any other reason for a partial answer may hide something that is in no item. */
const SHOWN_IN_ITEMS: ReadonlySet<string> = new Set(['steps-still-open']);
const mayLack = (a: Answer): boolean => a.status !== 'ok' && !(a.status === 'partial' && !!a.warnings?.length && a.warnings.every((w) => SHOWN_IN_ITEMS.has(w)));

export function factsFromTools({ tools, release, newRequestId, offByMs = null }: ToolFactsOptions): FactsPort {
  return { async facts(session, releaseRef, window, signal) {
    const known = release(session, releaseRef), of = known && tools(session);
    if (!known || !of) return null;
    const { resources, reviews = [] } = known, notes = new Set<string>();
    const ask = (tool: 'metrics.query' | 'worker.inspect', input: Item): Promise<Answer> => of.call(tool, { v: 1, requestId: newRequestId(), ...input }, signal);
    const failed = (a: Answer): Failed => ({ state: a.status === 'denied' || a.warnings?.includes('provider-denied') ? 'not-permitted' : 'unavailable' });
    /** All pages of one list. A page that does not come leaves the list open. */
    async function list(tool: 'metrics.query' | 'worker.inspect', input: Item): Promise<Listing | Failed> {
      const items: Item[] = [];
      let first: { readonly beside: Item; readonly at: number } | null = null, cursor: string | undefined, lacks = false;
      for (let n = 0; n < MAX_PAGES; n++) {
        const a = await ask(tool, { ...input, page: { limit: PAGE, ...(cursor === undefined ? {} : { cursor }) } }), data = isPlainObject(a.data) ? a.data : null, at = timeOf(a.observedAt);
        if (!data || !isDenseArray(data['items']) || !Number.isFinite(at)) return first ? { items, beside: first.beside, observedAt: first.at, more: true } : failed(a);
        items.push(...data['items'].filter(isPlainObject));
        first ??= { beside: data, at };
        lacks ||= mayLack(a);
        cursor = a.next;
        if (cursor === undefined) return { items, beside: first.beside, observedAt: first.at, more: lacks };
      }
      return { items, beside: first!.beside, observedAt: first!.at, more: true };
    }

    // Steps are whole minutes or hours. What the window has beyond them is not measured, and shows as a gap.
    const step = window.to - window.from <= MOST_STEPS * MINUTE ? MINUTE : HOUR, from = Math.ceil(window.from / step) * step, to = Math.floor(window.to / step) * step;
    // A resource whose metrics cannot be read has no buckets, and that says enough.
    const buckets: Bucket[] = [], metrics: (Listing | Failed)[] = [], empty = { requests: null, errors: null, backlog: null, oldestAgeSeconds: null, versionRef: null };
    let settled = Infinity;
    for (const { ref, component } of resources) {
      if (component === 'worker' && from < to) {
        const got = await list('metrics.query', { target: ref, series: 'error-rate', resolution: step === MINUTE ? 'minute' : 'hour', window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() } });
        metrics.push(got);
        if (!isListing(got)) continue;
        const sampling = isPlainObject(got.beside['sampling']) ? got.beside['sampling']['state'] : null;
        if (sampling !== 'exact') notes.add(sampling === 'estimated' ? 'metrics-are-sampled' : 'metrics-may-be-sampled');
        for (const i of got.items) {
          const at = timeOf(i['at']);
          // A count that can still grow is no count yet.
          if (i['state'] === 'open') settled = Math.min(settled, at);
          buckets.push({ ...empty, resourceRef: ref, from: at, to: at + step, ...countsOf(i) });
        }
      }
      if (component === 'queue') {
        const got = await list('metrics.query', { target: ref, series: 'queue-backlog' });
        metrics.push(got);
        if (!isListing(got)) continue;
        notes.add('queue-values-are-approximate');
        // A look is one moment. So it can show trouble, and never that the time between two looks was fine.
        for (const i of got.items) { const at = timeOf(i['at']); if (at > window.from && at <= window.to) buckets.push({ ...empty, resourceRef: ref, from: at - 1, to: at, backlog: numberOr(i['value']), oldestAgeSeconds: numberOr(i['oldestAgeSeconds']) }); }
      }
    }

    const changes: Change[] = [], lists: (Listing | Failed)[] = [], pairs: ReleasePair[] = [], releases: (Listing | Failed)[] = [], builds = new Map<string, string>();
    const inWindow = (i: Item): boolean => { const at = timeOf(i['createdAt']); return !(at < window.from || at >= window.to); };
    for (const { ref } of resources.filter((r) => r.component === 'worker')) {
      const a = await ask('worker.inspect', { target: ref, view: 'release' }), d = isPlainObject(a.data) ? a.data : null, at = timeOf(a.observedAt);
      if (!d || !isDenseArray(d['pairs']) || !Number.isFinite(at)) { releases.push(failed(a)); continue; }
      const each = d['pairs'].filter(isPlainObject), live = each.filter((p) => typeof p['percentage'] === 'number' && p['percentage'] > 0);
      for (const p of each) if (isRef(p['version']) && isRef(p['build'])) builds.set(p['version'], p['build']);
      releases.push({ items: [], beside: {}, observedAt: at, more: mayLack(a) });
      pairs.push({ state: d['state'] as ReleasePair['state'], reasons: d['reasons'] as string[], frontendRef: isRef(d['frontend']) ? d['frontend'] : null, apiRef: live.length === 1 && isRef(live[0]!['version']) ? live[0]!['version'] : null });
    }
    for (const { ref, component } of resources) {
      if (component !== 'worker' && component !== 'frontend') continue;
      const got = await list('worker.inspect', { target: ref, view: component === 'worker' ? 'deployments' : 'pages' });
      lists.push(got);
      if (!isListing(got)) continue;
      const ordered = [...got.items].sort((a, b) => timeOf(a['createdAt']) - timeOf(b['createdAt']));
      const times = ordered.map((i) => timeOf(i['createdAt']));
      // Which deployment came before is only known from a whole list with times.
      const sorted = !got.more && times.every(Number.isFinite);
      ordered.forEach((i, n) => {
        // Pages lists every attempt. Only a finished one changed what visitors got.
        if (component === 'frontend' && (i['stage'] !== 'deploy' || i['status'] !== 'success' || i['skipped'] !== false)) return;
        // One without a time stays in, and is reported as unreadable.
        if (!inWindow(i)) return;
        const at = times[n]!;
        // A tie at either time leaves the preceding traffic unknown.
        const previous = sorted && n > 0 && times[n - 2] !== times[n - 1] && times[n - 1] !== at && times[n + 1] !== at ? ordered[n - 1] : undefined;
        const versionRef = component === 'worker' ? broughtIn(i['traffic'], previous?.['traffic']) : null;
        changes.push({ ref: i['ref'] as string, kind: 'deployment', resourceRef: ref, at, offByMs, versionRef, buildRef: versionRef === null ? null : builds.get(versionRef) ?? null });
      });
    }
    return { releaseRef, resources, reviews, notes: [...notes].sort(), buckets: gather(metrics, buckets, { through: settled, whole: false }), changes: gather(lists, changes, { whole: true }), pair: gather(releases, pairs, { whole: true }) };
  } };
}
