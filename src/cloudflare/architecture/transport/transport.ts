// One bounded read or one single write. It decides what is sent, how often, and
// what may be said about the answer.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject, type JsonObject, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { checkWindow, type ErrorCode, isCatalog, LIMITS, looksReal, operationId, type OperationSpec, type Result, type Status } from '../catalog/runtime.ts';
import { type Answer, at, itemsOf, disagrees, nextPage, readAnswer, stableId, withholds } from './answer.ts';
import { compileRequest, type PageAt } from './compile.ts';
import { Continuations, type Position } from './continuations.ts';
import { type Attempt, type Credential, CredentialLimits, type ResolvedScope, type TransportOptions, type TransportPort, type WireRequest } from './ports.ts';

/** Why one page or write did not work out. */
interface Failure { readonly status: Exclude<Status, 'ok' | 'pending'>; readonly code: ErrorCode; readonly retryable: boolean; readonly retryAfterMs?: number; readonly warnings?: readonly string[] }
type Sent<T = unknown> = { readonly response: T } | { readonly fault: 'timeout' | 'cancelled' | 'connection' };
interface Page { readonly data: unknown; readonly partial: boolean; readonly warnings: readonly string[]; readonly next?: string }
interface Job { readonly wanted: readonly (readonly [string, unknown])[]; /** Provider identifiers that were read. None may show up in a result. */ readonly private: Set<string>; /** A part of a value was outside the scope. */ incomplete: boolean; readonly spec: OperationSpec; readonly scope: ResolvedScope; readonly params: JsonObject; readonly signal: AbortSignal; readonly end: number; readonly attempts: Attempt[] }

const isFailure = (v: Answer | Failure): v is Failure => 'status' in v;
const hasCode = (e: unknown, code: string): boolean => { try { return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === code; } catch { return false; } };
const failure = (status: Failure['status'], code: ErrorCode, retryable = false, more: Partial<Failure> = {}): Failure => ({ status, code, retryable, ...more });
/** Belongs to somebody else, so not even its existence is told. */
const FOREIGN = Symbol('outside the scope');
const CANCELLED = failure('unavailable', 'UNAVAILABLE', false, { warnings: ['cancelled'] });
const BACKOFF_MS = 250;
/** An audit record has to be written in this time, also when the time of the call is over. */
const AUDIT_MS = 5000;
/** However long the provider asks for, a credential is tried again after this. */
const QUIET_MS = 3_600_000;
const PROVIDER_ID = /^[0-9a-f-]{16,}$/i;

export class BoundedTransport implements TransportPort {
  readonly #o: TransportOptions;
  readonly #clock: Clock;
  readonly #operations: ReadonlyMap<string, OperationSpec>;
  readonly #continuations: Continuations;
  readonly #limits: CredentialLimits;
  readonly #written = new Set<string>();

  constructor(options: TransportOptions) {
    if (!isCatalog(options.catalog)) throw new Refusal('INVALID_CATALOG', 'the catalogue was not compiled here');
    this.#o = { ...options, templates: Object.freeze({ ...options.templates }) };
    this.#clock = options.clock;
    this.#limits = options.limits ?? new CredentialLimits();
    this.#continuations = new Continuations(options.clock, options.newId);
    const off = new Set(options.catalog.unavailable.map((u) => u.operation));
    this.#operations = new Map(options.catalog.operations.map((o) => [operationId(o), o] as const).filter(([id, o]) => !off.has(id) && (o.provider.kind === 'rest' || o.provider.kind === 'graphql')));
  }

  /** Resolves with a result. Throws a Refusal, before anything is recorded or sent, for a call that no result could answer. */
  async request(operation: string, scope: ResolvedScope, given: JsonObject, signal: AbortSignal): Promise<Result> {
    const spec = this.#operations.get(operation);
    if (!spec) throw new Refusal('UNKNOWN_OPERATION', 'no such operation');
    let params: JsonObject;
    try { params = structuredClone(given); } catch { throw new Refusal('INVALID', 'the parameters must be plain data'); }
    const { errors } = validate(spec.inputSchema, params);
    if (errors.length) throw new Refusal('INVALID', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
    checkWindow(spec, params);

    // The provider is not asked to filter, so each filter must be about a field that the projection has.
    const wanted = Object.entries(((params['page'] as JsonObject | undefined)?.['filter'] ?? {}) as JsonObject);
    if (wanted.some(([k]) => !spec.projection.supplied.includes(k) && !spec.projection.fields.some((f) => f.to === k))) throw new Refusal('INVALID', 'a filter names a field that the result does not have');

    const auditId = this.#ref();
    const requestId = params['requestId'] as string;
    const inputDigest = digestJson(params);
    const now = this.#clock.now();
    const budget = Math.min((params['deadlineMs'] as number | undefined) ?? spec.budget.deadlineMs, spec.budget.deadlineMs);
    const job: Job = { spec, scope, params, signal, end: now + budget, attempts: [], private: new Set(), incomplete: false, wanted };
    const answer = (status: Status, more: JsonObject): Result => ({ v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#clock.now()).toISOString(), warnings: [], auditId, ...more }) as unknown as Result;
    const failed = ({ status, code, retryable, retryAfterMs, warnings = [] }: Failure): Result => answer(status, { warnings, error: { code, retryable, ...(retryAfterMs === undefined ? {} : { retryAfterMs: Math.min(retryAfterMs, 86_400_000) }) } });

    const recorded = async (write: () => void | Promise<void>, ms: number): Promise<boolean> => 'response' in (await this.#bounded(null, ms, async () => { await write(); }));
    const begun = await recorded(() => this.#o.audit.begin(Object.freeze({ auditId, operation, requestId, tenant: scope.tenant, subject: scope.subject, environment: scope.environment, policyRevision: scope.policyRevision, inputDigest, at: now })), Math.min(budget, AUDIT_MS));
    if (!begun) return failed(failure('unavailable', 'UNAVAILABLE', false, { warnings: ['audit-unavailable'] }));

    let result: Result;
    try {
      const done = spec.effect === 'read' ? await this.#read(job) : await this.#write(job, requestId, inputDigest);
      if ('code' in done) result = failed(done);
      else {
        const partial = done.partial || job.incomplete, warnings = [...done.warnings, ...(job.incomplete ? ['outside-scope'] : [])];
        result = answer(partial ? 'partial' : 'ok', { data: done.data, warnings: [...new Set(warnings)].sort(), ...(done.next ? { next: done.next } : {}), ...(partial ? { error: { code: 'PARTIAL', retryable: false } } : {}) });
        if (!validate(spec.outputSchema, result).valid || looksReal(result) || this.#exposes(job, result)) result = failed(this.#unusable(spec));
      }
    } catch (e) {
      // A value that is missing from the scope, or a template that changed: nothing was sent.
      if (job.attempts.length) result = failed(this.#unusable(spec));
      else result = failed(e instanceof Refusal ? failure('denied', 'DENIED') : failure('unavailable', 'UNAVAILABLE'));
    }
    const final = result;
    const ended = await recorded(() => this.#o.audit.end(auditId, Object.freeze({ status: final.status, code: final.error?.code ?? null, attempts: job.attempts, resultDigest: final.data === undefined ? null : digestJson(final.data), at: this.#clock.now() })), AUDIT_MS);
    if (!ended) {
      const wrote = spec.effect !== 'read' && job.attempts.length > 0;
      return failed(failure(wrote ? 'unknown' : 'unavailable', wrote ? 'UNKNOWN' : 'UNAVAILABLE', false, { warnings: ['audit-unavailable'] }));
    }
    return final;
  }

  #ref(): string { const id = this.#o.newId(); if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new Error('newId must give random text'); return `ref_${id}`; }
  /** After a write was sent, an answer that cannot be used proves nothing about its effect. */
  #unusable(spec: OperationSpec): Failure { return spec.effect !== 'read' ? failure('unknown', 'UNKNOWN') : failure('failed', 'PROVIDER'); }

  /** A reference or a supplied field that holds a provider identifier is a defect of the broker. It must not get out. */
  #exposes({ scope, private: read }: Job, result: Result): boolean {
    const shown = canonicalJson(result);
    const ids = (['account.id', 'zone.id', 'target.id', 'parent.id'] as const).map((k) => scope.values[k]);
    // A name can be an id too, for example of a Worker. Only what looks like one is private.
    return [...ids, ...read].some((id) => id !== undefined && PROVIDER_ID.test(id) && shown.includes(id));
  }

  // --- reading ---

  /** Who asked for what. Another tenant, grant, policy, filter or size cannot go on with the handle. */
  #binding({ spec, scope, params }: Job): string {
    const { requestId: _r, deadlineMs: _d, page, ...rest } = params;
    const { cursor: _c, ...asked } = (page ?? {}) as JsonObject;
    const values = pick(scope.values, Object.keys(scope.values));
    return digestJson({ operation: operationId(spec), catalog: this.#o.catalog.digest, scope: { ...scope, values }, rest, asked });
  }

  async #read(job: Job): Promise<Failure | Page> {
    const { spec, params } = job;
    const paging = spec.paging;
    if (!paging) {
      const page = await this.#page(job, null, 1);
      if (isFailure(page)) return page;
      const items = itemsOf(spec, page.value);
      if (!items) return failure('failed', 'PROVIDER');
      const shown = items.slice(0, roomFor(spec));
      const cut = shown.length < items.length, held = spec.projection.collection !== null && withholds(page.info, items.length);
      return { data: this.#project(job, shown), partial: page.partial || cut || held, warnings: [...(page.partial ? ['provider-partial'] : []), ...(cut ? ['item-limit'] : []), ...(held ? ['more-not-shown'] : [])] };
    }

    const asked = (params['page'] ?? {}) as { limit?: number; cursor?: string };
    const size = Math.min(asked.limit ?? paging.pageSize, paging.pageSize);
    const binding = this.#binding(job), owner = canonicalJson([job.scope.tenant, job.scope.subject]);
    let position: Position = { number: 1, cursor: null, pagesRead: 0, seen: new Set(), cursors: new Set() };
    if (asked.cursor !== undefined) {
      const saved = this.#continuations.open(asked.cursor, binding);
      if (!saved) return failure('denied', 'STALE');
      position = saved;
    }

    const warnings: string[] = [];
    const most = Math.min(paging.maxPages, LIMITS.pages);
    for (;;) {
      if (job.attempts.length >= spec.budget.calls) return this.#stopped(job, [], [...warnings, 'call-limit']);
      if (position.pagesRead >= most) return this.#stopped(job, [], [...warnings, 'page-limit']);
      const page = await this.#page(job, { number: position.number, cursor: position.cursor, size }, position.pagesRead + 1);
      if (isFailure(page)) return page;
      const items = itemsOf(spec, page.value);
      const next = items && nextPage(spec, page.info, position.number, size, items.length);
      if (!items || next === undefined) return failure('failed', 'PROVIDER');
      if (page.partial) warnings.push('provider-partial');

      const fresh = new Map<string, JsonObject>();
      let repeated = 0;
      for (const item of items) { const id = stableId(spec, item); if (position.seen.has(id) || fresh.has(id)) repeated++; else fresh.set(id, item); }
      const pagesRead = position.pagesRead + 1;
      const all = [...fresh];
      // A provider may give more than was asked for. All of it is shown if there is room.
      const shown = all.slice(0, paging.codec === 'single' ? size : roomFor(spec));
      const cut = paging.codec !== 'single' && shown.length < all.length;
      const partial = page.partial || cut;
      if (cut) warnings.push('item-limit');
      const seen = new Set([...position.seen, ...shown.map(([id]) => id)]);
      const read = shown.map(([, item]) => item);

      if (paging.codec === 'single') {
        // Everything came at once. What was not shown is read again for the next page.
        if (withholds(page.info, items.length)) return this.#stopped(job, read, [...warnings, 'more-not-shown']);
        if (all.length <= size) return { data: this.#project(job, read), partial, warnings };
        if (pagesRead >= most) return this.#stopped(job, read, [...warnings, 'page-limit']);
        return { data: this.#project(job, read), partial, warnings, next: this.#continuations.save(owner, binding, { ...position, pagesRead, seen }) };
      }
      if (repeated) warnings.push('duplicates-removed');
      if (!next && paging.codec !== 'page' && page.info['is_truncated'] === true) return this.#stopped(job, read, [...warnings, 'more-not-shown']);
      // Every item counts once. If the total is another number, something is missing or changed while it was read.
      if (!next && paging.codec === 'page' && !cut && disagrees(page.info, seen.size)) return this.#stopped(job, read, [...warnings, 'more-not-shown']);
      if (!next) return { data: this.#project(job, read), partial, warnings };
      const mark = next.cursor === null ? null : digestJson(next.cursor);
      const loop = (mark !== null && position.cursors.has(mark)) || next.cursor !== null && next.cursor === position.cursor || (items.length > 0 && all.length === 0);
      if (loop) return this.#stopped(job, read, [...warnings, 'page-loop']);
      if (pagesRead >= most) return this.#stopped(job, read, [...warnings, 'page-limit']);
      position = { number: next.number, cursor: next.cursor, pagesRead, seen, cursors: mark === null ? position.cursors : new Set([...position.cursors, mark]) };
      // An empty page that is not the last says nothing, so read on, inside the same limits.
      if (shown.length) return { data: this.#project(job, read), partial, warnings, next: this.#continuations.save(owner, binding, position) };
    }
  }

  /** The list ends early and says so. There is no handle to go on with. */
  #stopped(job: Job, items: readonly JsonObject[], warnings: string[]): Page { return { data: this.#project(job, items), partial: true, warnings }; }

  /** One page, with at most two more tries. */
  async #page(job: Job, page: PageAt | null, number: number): Promise<Answer | Failure> {
    const { spec, scope } = job;
    const request = compileRequest(spec, scope, job.params, page, this.#o.templates!);
    const tries = Math.min(spec.retries.max, LIMITS.retries) + 1;
    for (let n = 1; ; n++) {
      const got = await this.#attempt(job, request, number, n);
      if (!isFailure(got) || !got.retryable || n >= tries || !spec.retries.on.includes(got.code as 'THROTTLED')) return got;
      if (job.attempts.length >= spec.budget.calls) return got;
      const wait = Math.max(got.retryAfterMs ?? 0, Math.round(BACKOFF_MS * 2 ** (n - 1) * (0.5 + this.#o.random() / 2)));
      // Waiting past the deadline helps nobody. Say how long to wait instead.
      if (this.#clock.now() + wait >= job.end) return got;
      if (!(await this.#sleep(wait, job.signal))) return CANCELLED;
    }
  }

  // --- writing ---

  async #write(job: Job, requestId: string, inputDigest: string): Promise<Failure | Page> {
    const { spec, scope } = job;
    const id = operationId(spec);
    const request = compileRequest(spec, scope, job.params, null, this.#o.templates!);
    const key = canonicalJson([scope.tenant, id, requestId]);
    const permit = async (): Promise<Failure | null> => {
      // Noted before the ledger is asked, so that two equal calls cannot both get through.
      if (this.#written.has(key)) return failure('denied', 'DENIED');
      this.#written.add(key);
      const got = await this.#bounded(job, job.end - this.#clock.now(), async () => this.#o.writes?.claim(scope, id, requestId, inputDigest));
      if ('response' in got) { if (got.response === true) return null; this.#written.delete(key); return failure('denied', 'DENIED'); }
      // The grant may be used up, but nothing was sent.
      return got.fault === 'cancelled' ? CANCELLED : got.fault === 'timeout' ? failure('unavailable', 'TIMEOUT') : failure('unavailable', 'UNAVAILABLE');
    };
    const got = await this.#attempt(job, request, 1, 1, permit);
    if (isFailure(got)) return got;
    const items = itemsOf(spec, got.value);
    return items ? { data: this.#project(job, items), partial: false, warnings: [] } : failure('unknown', 'UNKNOWN');
  }

  // --- one request ---

  async #attempt(job: Job, request: WireRequest, page: number, n: number, permit?: () => Promise<Failure | null>): Promise<Answer | Failure> {
    const { spec, scope, signal } = job;
    const write = spec.effect !== 'read';
    if (signal.aborted) return CANCELLED;
    const quiet = (this.#limits.quiet.get(scope.credentialRef) ?? 0) - this.#clock.now();
    if (quiet > 0) return failure('unavailable', 'THROTTLED', true, { retryAfterMs: quiet });
    const active = this.#limits.active.get(scope.credentialRef) ?? 0;
    if (active >= (this.#o.concurrency ?? 4)) return failure('unavailable', 'THROTTLED', true, { warnings: ['too-many-requests-under-way'] });
    this.#limits.active.set(scope.credentialRef, active + 1);
    try {
      let credential: Credential | null = null;
      const lease = await this.#bounded(job, job.end - this.#clock.now(), () => this.#o.credentials.lease(scope, operationId(spec)));
      if ('response' in lease) credential = lease.response;
      // Nothing was sent yet, so this is certain for a write as well.
      else if (lease.fault !== 'connection') return lease.fault === 'cancelled' ? CANCELLED : failure('unavailable', 'TIMEOUT');
      if (!credential || credential.ref !== scope.credentialRef) return failure('denied', 'DENIED');
      const refused = await permit?.();
      if (refused) return refused;
      if (signal.aborted) return CANCELLED;
      const started = this.#clock.now();
      if (started >= job.end) return failure('unavailable', 'TIMEOUT', false);

      const left = job.end - started;
      // A read that can be tried again leaves half of its time for that.
      const timeoutMs = !write && n <= Math.min(spec.retries.max, LIMITS.retries) ? Math.ceil(left / 2) : left;
      const held = credential;
      const sent = await this.#bounded(job, timeoutMs, (signal) => this.#o.wire.send(request, { credential: held, requestId: job.params['requestId'] as string, signal, timeoutMs, maxBytes: spec.budget.responseBytes }));
      const now = this.#clock.now();
      const log = (outcome: string, providerRequestId: string | null = null): void => { job.attempts.push(Object.freeze({ page, try: n, at: started, durationMs: now - started, outcome, providerRequestId })); };
      if ('fault' in sent) {
        log(sent.fault);
        if (write) return failure('unknown', 'UNKNOWN', false, sent.fault === 'cancelled' ? { warnings: ['cancelled'] } : {});
        return sent.fault === 'cancelled' ? CANCELLED : sent.fault === 'timeout' ? failure('unavailable', 'TIMEOUT', true) : failure('unavailable', 'UNAVAILABLE', true);
      }
      const answer = readAnswer(spec, sent.response, now);
      log(answer.kind, answer.providerRequestId);
      const wait = answer.kind === 'throttled' ? answer.waitMs ?? answer.restMs : answer.restMs;
      if (wait !== null && wait > 0) this.#limits.quiet.set(scope.credentialRef, Math.max(this.#limits.quiet.get(scope.credentialRef) ?? 0, now + Math.min(wait, QUIET_MS)));
      switch (answer.kind) {
        case 'ok': return answer;
        case 'denied': return failure('denied', 'DENIED');
        case 'refused': return failure('failed', 'PROVIDER');
        // A write has used up its grant, so the same request cannot simply be repeated.
        case 'throttled': return failure('unavailable', 'THROTTLED', !write, wait === null ? {} : { retryAfterMs: wait });
        case 'unavailable': return write ? failure('unknown', 'UNKNOWN') : failure('unavailable', 'UNAVAILABLE', true, answer.waitMs === null ? {} : { retryAfterMs: answer.waitMs });
        default: return this.#unusable(spec); // malformed, too large or redirected
      }
    } finally {
      const left = (this.#limits.active.get(scope.credentialRef) ?? 1) - 1;
      if (left > 0) this.#limits.active.set(scope.credentialRef, left); else this.#limits.active.delete(scope.credentialRef);
    }
  }

  /** Races work against the time and the caller. Whatever it does later is ignored. */
  #bounded<T>(job: Job | null, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<Sent<T>> {
    return new Promise((resolve) => {
      const stop = new AbortController();
      const finish = (s: Sent<T>): void => { cancel(); job?.signal.removeEventListener('abort', aborted); resolve(s); };
      const aborted = (): void => { finish({ fault: 'cancelled' }); stop.abort(); };
      const cancel = this.#clock.after(Math.max(0, ms), () => { finish({ fault: 'timeout' }); stop.abort(); });
      job?.signal.addEventListener('abort', aborted, { once: true });
      // The fault of a wire may hold provider text, so only its code counts.
      const lost = (e: unknown): void => { finish({ fault: hasCode(e, 'TIMEOUT') ? 'timeout' : 'connection' }); };
      try { work(stop.signal).then((response) => { finish({ response }); }, lost); } catch (e) { lost(e); }
    });
  }

  #sleep(ms: number, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const stop = (): void => { cancel(); resolve(false); };
      const cancel = this.#clock.after(ms, () => { signal.removeEventListener('abort', stop); resolve(true); });
      signal.addEventListener('abort', stop, { once: true });
    });
  }

  // --- projection ---

  #project(job: Job, items: readonly JsonObject[]): unknown {
    const { spec, scope, wanted, private: seen } = job;
    const rows = items.flatMap((item) => {
      const row: Record<string, unknown> = {};
      const hidden = [...(spec.paging ? [spec.paging.stableId] : []), ...spec.projection.fields.filter((f) => f.transform === 'ref').map((f) => f.from)];
      for (const from of hidden) { const id = at(item, from); if (typeof id === 'string') seen.add(id); }
      for (const f of spec.projection.fields) {
        const v = this.#field(job, f, at(item, f.from));
        if (v === FOREIGN) {
          if (spec.projection.collection === null) throw new Error('the answer is about something outside the scope');
          return [];
        }
        if (v !== undefined) row[f.to] = v;
      }
      return [{ ...pick(this.#o.supply.item(scope, spec, Object.freeze({ ...row })), spec.projection.supplied), ...row }];
    });
    if (spec.projection.collection === null) return rows[0];
    const kept = rows.filter((row) => wanted.every(([k, v]) => (row as JsonObject)[k] === v));
    return { items: kept, ...(spec.projection.beside.length ? pick(this.#o.supply.beside?.(scope, spec, kept) ?? {}, spec.projection.beside) : {}) };
  }

  #field(job: Job, field: OperationSpec['projection']['fields'][number], v: unknown): unknown {
    if (v === undefined || v === null) return undefined;
    switch (field.transform) {
      case 'copy': return ['string', 'number', 'boolean'].includes(typeof v) ? v : undefined;
      case 'digest': return digestJson(v);
      case 'ref': {
        const made = this.#o.refs.mint(job.scope, operationId(job.spec), field.to, v);
        if (made === null) return FOREIGN;
        const some = typeof made === 'object' && 'refs' in made, ref = some ? made.refs : made;
        if (some) job.incomplete = true;
        // Whatever the identifier looks like, a reference made from it is not random.
        if ([ref].flat().some((x) => (Array.isArray(v) ? v : [v]).some((id) => String(id).length >= 6 && String(x).includes(String(id))))) throw new Error('a reference holds its identifier');
        return ref;
      }
      case 'time': { const ms = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined; }
      case 'code': return typeof v === 'string' && /^[a-z][a-z0-9_-]{0,47}$/i.test(v) ? v.toLowerCase().replaceAll('_', '-') : undefined;
      // A name that does not fit could be anything, so only a stand-in for it is shown.
      case 'alias': return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,62}$/.test(v) && !PROVIDER_ID.test(v) && !looksReal(v) ? v : `hidden-${digestJson(v).slice(0, 12)}`;
    }
  }
}

/** How many items the result has room for, by its own schema. */
function roomFor(spec: OperationSpec): number {
  const most = at(spec.outputSchema, '/oneOf/0/properties/data/properties/items/maxItems');
  return typeof most === 'number' ? Math.min(most, LIMITS.pageSize) : LIMITS.pageSize;
}
const pick = (from: JsonObject, names: readonly string[]): JsonObject => Object.fromEntries(names.filter((n) => Object.hasOwn(from, n) && from[n] !== undefined).map((n) => [n, from[n]]));

/**
 * Everything that a bounded job can read, following its own handles: at most ten
 * provider pages, and one deadline for all of them. `complete` is false if any
 * page was not whole.
 */
export async function collect(port: TransportPort, clock: Clock, operation: string, scope: ResolvedScope, params: JsonObject, signal: AbortSignal): Promise<{ readonly items: readonly JsonObject[]; readonly complete: boolean; readonly last: Result }> {
  const { min, max } = LIMITS.deadlineMs;
  const end = clock.now() + (typeof params['deadlineMs'] === 'number' ? params['deadlineMs'] : max);
  const page = (isPlainObject(params['page']) ? params['page'] : {}) as JsonObject;
  const items: JsonObject[] = [];
  let next: string | undefined, whole = true;
  for (let n = 1; ; n++) {
    const deadlineMs = n === 1 ? params['deadlineMs'] : end - clock.now();
    const last = await port.request(operation, scope, { ...params, ...(deadlineMs === undefined ? {} : { deadlineMs }), ...(next === undefined ? {} : { page: { ...page, cursor: next } }) }, signal);
    const found = (last.data as { items?: unknown } | undefined)?.items;
    if (isDenseArray(found)) items.push(...(found as JsonObject[]));
    whole &&= last.status === 'ok';
    next = last.next;
    if (next === undefined || n >= LIMITS.pages || end - clock.now() < min) return { items, complete: whole && next === undefined, last };
  }
}
