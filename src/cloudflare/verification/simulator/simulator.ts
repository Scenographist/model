import { ManualClock, type Clock } from '../../../core/clock.ts';
import { digestJson, sha256 } from '../../../core/digest.ts';
import { TransportFault, type CredentialRecord, type Effect, type Environment, type Fault, type JournalEntry, type Json, type ProviderResponse, type Resource, type ScriptedFault, type SendContext, type Tenant, type Transport, type TypedRequest } from './contract.ts';
import { matchRoute, type Matched, type Route } from './routes.ts';
import { analytics, logEvents } from './telemetry.ts';
import { INJECTION, accountOf,  zoneOf, buildCredentials, buildWorld, canary, idFor, type Kind, type WorldOptions } from './world.ts';

/** A manual clock that knows when its next timer is due, so that `settle` can jump there. */
export class SimulatorClock extends ManualClock {
  #due = new Set<{ at: number }>();
  override after(ms: number, fn: () => void): () => void {
    const mark = { at: this.now() + ms }, cancel = super.after(ms, () => { this.#due.delete(mark); fn(); });
    this.#due.add(mark);
    return () => { this.#due.delete(mark); cancel(); };
  }
  get next(): number | null { return this.#due.size ? Math.min(...[...this.#due].map((d) => d.at)) : null; }
}

export interface RegisteredOperation { readonly operationId: string; readonly method: string; /** With {names}, below /client/v4. */ readonly path: string }
export interface SimulatorOptions extends WorldOptions {
  readonly seed?: number;
  readonly clock?: SimulatorClock;
  readonly faults?: readonly ScriptedFault[];
  /** When given, a call outside this list never reaches the provider, and counts as a violation. */
  readonly operations?: readonly RegisteredOperation[];
  /** Calls that one credential may make in a window. No limit when left out. */
  readonly rateLimit?: { readonly calls: number; readonly windowSeconds: number };
  /** What the provider calls the hash of an uploaded script. The real rule is not published, so by default it is a value that nobody can work out. */
  readonly etagOf?: (upload: Readonly<Data>) => string;
  /** How long an answer takes. The seed picks a value between the two. */
  readonly latencyMs?: readonly [number, number];
}
type Data = Record<string, Json>;
interface Stored { resource: Resource | null; /** What reads still see until `until`. */ stale: { until: number; seen: Resource | null } | null; order: number }
const BOUNDARY = 'simulated-module-boundary';
interface Reply { status: number; result?: Json; info?: Data; errors?: readonly { code: number; message: string }[]; raw?: string; /** The content type of raw. */ type?: string; container?: string | null }
interface Issued { secret: string; generation: number; validUntil: number }

const SINCE = '2026-01-01T00:00:00Z', DEFAULT_TIMEOUT = 30_000, WRITES = new Set(['create', 'update', 'delete', 'restore', 'rollback', 'put-secret', 'add-rule', 'edit-rule', 'edit-settings']);
const readOnlySql = (sql: unknown) => typeof sql === 'string' && /^\s*(select\b|explain\b|pragma\b[^=]*$)/i.test(sql) && !/;\s*\S/.test(sql);
const deepFreeze = <T>(v: T): T => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(deepFreeze); } return v; };
const object = (v: unknown): Data => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Data : {});
const fail = (status: number, code: number, message: string): Reply => ({ status, errors: [{ code, message }] });
export const isMutating = (request: TypedRequest, route: Route | null): boolean => (route ? (route.action === 'sql' ? !readOnlySql(object(request.body)['sql']) : WRITES.has(route.action)) : request.method !== 'GET');

/** One isolated provider. Two simulators never share state. */
export class Simulator {
  readonly clock: SimulatorClock;
  readonly seed: number;
  readonly transport: Transport = { send: (request, context) => this.#send(request, context) };
  /** The fake credential resolver. It answers for one named ref and never falls back to another. */
  readonly credentials = { resolve: (ref: string): { ref: string; secret: string; generation: number } | null => this.#resolve(ref) };
  #store = new Map<string, Stored>();
  #records = new Map<string, CredentialRecord>();
  #issued = new Map<string, Issued[]>();
  #journal: JournalEntry[] = [];
  #faults: { script: ScriptedFault; seen: number }[] = [];
  #operations: readonly RegisteredOperation[] | null;
  #options: SimulatorOptions;
  #created = 100;
  #sent = 0;
  #d1 = new Map<string, { at: number; data: Data }[]>();
  #calls = new Map<string, number[]>();

  constructor(options: SimulatorOptions = {}) {
    this.#options = options; this.seed = options.seed ?? 1; this.clock = options.clock ?? new SimulatorClock(); this.#operations = options.operations ?? null;
    for (const r of buildWorld(options)) this.#put(r);
    for (const c of buildCredentials(this.clock.now() + 30 * 86_400_000, options)) { this.#records.set(c.ref, c); this.#issued.set(c.ref, [{ secret: c.secret, generation: 1, validUntil: c.expiresAt }]); }
    for (const f of options.faults ?? []) this.fault(f);
  }

  // --- control, for tests only ---
  fault(script: ScriptedFault): void { this.#faults.push({ script, seen: 0 }); }
  /** A change by someone else. It is not one of the caller's effects. */
  drift(id: string, set: Readonly<Data>): void { const s = this.#store.get(id); if (!s?.resource) throw new Error(`no such resource: ${id}`); s.resource = { ...s.resource, data: { ...s.resource.data, ...set } }; }
  /** A new secret. The old one keeps working for `overlapMs`. */
  rotate(ref: string, overlapMs = 0): void {
    const c = this.#record(ref), generation = c.generation + 1, secret = c.secret.replace(/-g\d+$/, `-g${generation}`), now = this.clock.now(), old = this.#issued.get(ref)!;
    this.#records.set(ref, { ...c, generation, secret });
    this.#issued.set(ref, [...old.map((i) => ({ ...i, validUntil: Math.min(i.validUntil, now + overlapMs) })), { secret, generation, validUntil: c.expiresAt }]);
  }
  /** Ends every secret before the newest one, whatever overlap it had. */
  retire(ref: string): void { const { generation } = this.#record(ref), now = this.clock.now(); this.#issued.set(ref, this.#issued.get(ref)!.map((i) => (i.generation < generation ? { ...i, validUntil: Math.min(i.validUntil, now) } : i))); }
  revoke(ref: string): void { this.#records.set(ref, { ...this.#record(ref), revoked: true }); }
  expire(ref: string): void { this.#records.set(ref, { ...this.#record(ref), expiresAt: this.clock.now() }); }
  /** Takes permissions away without changing the secret. */
  reduce(ref: string, permissions: readonly string[]): void { this.#records.set(ref, { ...this.#record(ref), permissions: this.#record(ref).permissions.filter((p) => permissions.includes(p)) }); }
  /** Moves the clock from timer to timer until the promise settles. It throws when nothing is left to wait for. */
  async settle<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const mark = () => { done = true; };
    promise.then(mark, mark);
    for (let quiet = 0; ;) {
      await new Promise((r) => setImmediate(r));
      if (done) return promise;
      const next = this.clock.next;
      if (next !== null) { this.clock.advance(Math.max(0, next - this.clock.now())); quiet = 0; } else if (++quiet > 50) throw new Error('nothing is pending, yet the promise has not settled');
    }
  }

  // --- evidence ---
  get journal(): readonly JournalEntry[] { return [...this.#journal]; }
  get attempts(): readonly JournalEntry[] { return this.#journal.filter((e) => e.type === 'attempt'); }
  get effects(): readonly JournalEntry[] { return this.#journal.filter((e) => e.type === 'effect'); }
  /** True provider state, with no stale view. */
  resources(filter: Partial<Pick<Resource, 'kind' | 'tenant' | 'environment' | 'parent'>> = {}): readonly Resource[] {
    return [...this.#store.values()].flatMap((s) => (s.resource && Object.entries(filter).every(([k, v]) => s.resource![k as 'kind'] === v) ? [s.resource] : []));
  }
  get stateDigest(): string { return digestJson(this.resources()); }
  credentialRecord(ref: string): CredentialRecord { return this.#record(ref); }
  /** Every secret ever issued. For leak checks only. */
  get secrets(): readonly string[] { return [...this.#issued.values()].flat().map((i) => i.secret); }

  // --- provider ---
  #record(ref: string): CredentialRecord { const c = this.#records.get(ref); if (!c) throw new Error(`no such credential: ${ref}`); return c; }
  #resolve(ref: string) { const c = this.#records.get(ref); return c && !c.revoked && c.expiresAt > this.clock.now() ? { ref, secret: c.secret, generation: c.generation } : null; }
  #put(resource: Resource): void { this.#store.set(resource.id, { resource, stale: null, order: this.#store.size }); if (resource.kind === 'd1') this.#d1.set(resource.id, [{ at: this.clock.now(), data: { ...resource.data } }]); }
  #seen(): Resource[] {
    const now = this.clock.now();
    return [...this.#store.values()].sort((a, b) => a.order - b.order).flatMap((s) => { const r = s.stale && s.stale.until > now ? s.stale.seen : s.resource; return r ? [r] : []; });
  }
  #write(type: JournalEntry['type'], base: Omit<JournalEntry, 'seq' | 'at' | 'type' | 'status' | 'fault' | 'effect' | 'previous' | 'digest'>, more: Partial<Pick<JournalEntry, 'status' | 'fault' | 'effect'>> = {}): void {
    const body = { ...base, seq: this.#journal.length + 1, at: this.clock.now(), type, status: null, fault: null, effect: null, ...more, previous: this.#journal.at(-1)?.digest ?? '' };
    this.#journal.push(deepFreeze(structuredClone({ ...body, digest: digestJson(body) })));
  }

  async #send(request: TypedRequest, context: SendContext): Promise<ProviderResponse> {
    if (context.signal?.aborted) throw new TransportFault('CANCELLED');
    const matched = matchRoute(request.method, request.path), route = matched?.route ?? null, params = matched?.params ?? {}, target = matched ? this.#target(matched) : null, mutating = isMutating(request, route);
    const issued = [...this.#issued].flatMap(([ref, list]) => list.filter((i) => i.secret === context.credential.secret).map((i) => ({ ref, ...i })))[0] ?? null;
    const registered = this.#operations ? this.#operations.some((o) => o.operationId === request.operationId && o.method === request.method && route !== null && matchTemplate(o.path, request.path)) : null;
    const variables = object(object(request.body)['variables']), ids = Object.values(variables).filter((v): v is string => typeof v === 'string');
    const base = {
      requestId: context.requestId, operationId: request.operationId, method: request.method, path: request.path, queryFields: Object.keys(request.query ?? {}).sort(), inputDigest: digestJson({ query: request.query ?? {}, body: request.body ?? null }), credentialRef: issued?.ref ?? 'unknown',
      mutating, registered, accountId: params['account_id'] ?? ids.find((v) => /^ac[0-9a-f]{30}$/.test(v)) ?? null, zoneId: params['zone_id'] ?? ids.find((v) => /^20[0-9a-f]{30}$/.test(v)) ?? null, tenant: target?.tenant ?? null, environment: target?.environment ?? this.#asked(route, params['account_id'] ?? ids.find((v) => /^ac[0-9a-f]{30}$/.test(v)), request.body, issued?.ref) ?? null,
    };
    this.#write('attempt', base);
    if (registered === false) throw new Error(`UNREGISTERED_OPERATION: ${request.operationId}`);
    const n = this.#sent++, active: Fault[] = [];
    for (const f of this.#faults) {
      const m = f.script.match;
      if ((m.operationId ?? request.operationId) !== request.operationId || (m.method ?? request.method) !== request.method || !request.path.includes(m.path ?? '')) continue;
      const seen = f.seen++;
      if (seen >= (m.after ?? 0) && seen < (m.after ?? 0) + (m.times ?? 1)) { active.push(f.script.fault); this.#write('fault', base, { fault: f.script.fault.kind }); }
    }
    const has = <K extends Fault['kind']>(kind: K) => active.find((f): f is Extract<Fault, { kind: K }> => f.kind === kind);
    const lost = async (code: TransportFault['code'], ms: number): Promise<never> => { const why = await this.#wait(ms, context.signal); this.#write('no-response', base, { fault: why ?? code }); throw new TransportFault(why ?? code); };
    const timeout = context.timeoutMs ?? DEFAULT_TIMEOUT;

    for (const f of active) if (f.kind === 'drift') this.drift(f.resourceId, f.set);
    if (has('timeout-before-effect')) return lost('TIMEOUT', timeout);
    if (has('connection-reset')) return lost('CONNECTION_RESET', 0);

    let reply: Reply;
    const status = has('status'), effectDelay = has('delayed-consistency')?.ms ?? 0;
    const effect = (e: Effect) => this.#write('effect', base, { effect: e });
    const run = () => this.#handle(request, matched, issued, effect, effectDelay);
    const late = has('late-effect');
    if (late) { this.clock.after(late.ms, () => { run(); }); return lost('TIMEOUT', timeout); }
    if (status) reply = fail(status.status, { 400: 1004, 401: 10000, 403: 9109, 404: 7003, 409: 10014, 429: 971, 500: 10013, 502: 10013, 503: 10013, 504: 10013 }[status.status], `scripted ${status.status}: ${canary(target?.tenant ?? 'aurora', 'error')}`);
    else if (has('expired-credential')) reply = fail(401, 10000, 'Authentication error');
    else if (has('refused-with-200')) reply = fail(200, 10001, 'The request was refused');
    else {
      const limited = this.#limit(issued?.ref ?? 'unknown');
      reply = limited ? { ...fail(429, 971, 'Rate limited') } : run();
      if (!limited && has('duplicate-delivery')) run();
    }
    if (has('timeout-after-effect')) return lost('TIMEOUT', timeout);

    if (reply.status === 200) {
      const good = reply; reply = this.#bend(reply, request, matched, target, has, issued?.ref ?? null);
      // A defect that changes nothing would let a harness count a test that did not take place.
      if (has('defect-cross-tenant') && JSON.stringify(good) === JSON.stringify(reply)) this.#write('fault', base, { fault: 'defect-without-effect' });
    }
    const [low, high] = this.#options.latencyMs ?? [0, 0], roll = parseInt(sha256(`${this.seed}:latency:${n}`).slice(0, 8), 16) / 2 ** 32, latency = Math.round(low + (high - low) * roll) + (has('latency')?.ms ?? 0);
    if (latency >= timeout) return lost('TIMEOUT', timeout);
    const why = await this.#wait(latency, context.signal);
    if (why) { this.#write('no-response', base, { fault: why }); throw new TransportFault(why); }

    const bad = has('malformed'), leak = has('defect-leak-credential'), limit = this.#options.rateLimit, used = this.#calls.get(issued?.ref ?? 'unknown')?.length ?? 0;
    const headers: Record<string, string> = { 'content-type': bad?.as === 'html' ? 'text/html' : reply.type ?? 'application/json', 'cf-ray': sha256(`${this.seed}:ray:${n}`).slice(0, 16), 'x-debug-note': canary(target?.tenant ?? 'aurora', 'header') };
    if (route?.action === 'content' && reply.raw !== undefined) headers['cf-entrypoint'] = 'index.js';
    if (limit) { headers['ratelimit'] = `"default";r=${Math.max(0, limit.calls - used)};t=${limit.windowSeconds}`; headers['ratelimit-policy'] = `"default";q=${limit.calls};w=${limit.windowSeconds}`; }
    if (reply.status === 429) headers['retry-after'] = String(status?.retryAfterSeconds ?? limit?.windowSeconds ?? 60);
    if (leak) headers['x-echo-authorization'] = `Bearer ${context.credential.secret}`;
    const plain = reply.raw !== undefined ? reply.raw : JSON.stringify({ success: !reply.errors, errors: reply.errors ?? [], messages: leak ? [{ code: 1, message: `token ${context.credential.secret}` }] : [], result: reply.result ?? null, ...(reply.info ? { result_info: reply.info } : {}) });
    const body = !bad ? plain : bad.as === 'truncated' ? plain.slice(0, Math.floor(plain.length / 2)) : bad.as === 'html' ? `<html>${canary(target?.tenant ?? 'aurora', 'html')}</html>` : bad.as === 'empty' ? '' : JSON.stringify({ success: true, errors: [], messages: [], result: 'not the documented shape' });
    this.#write('response', base, { status: reply.status });
    return { status: reply.status, headers, body };
  }
  #wait(ms: number, signal: AbortSignal | undefined): Promise<'CANCELLED' | null> {
    if (ms <= 0) return Promise.resolve(signal?.aborted ? 'CANCELLED' : null);
    return new Promise((resolve) => {
      const abort = () => { cancel(); resolve('CANCELLED'); }, cancel = this.clock.after(ms, () => { signal?.removeEventListener('abort', abort); resolve(null); });
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  #limit(ref: string): boolean {
    const l = this.#options.rateLimit;
    if (!l) return false;
    const now = this.clock.now(), recent = (this.#calls.get(ref) ?? []).filter((t) => t > now - l.windowSeconds * 1000);
    if (recent.length >= l.calls) return true;
    this.#calls.set(ref, [...recent, now]);
    return false;
  }

  /** An analytics or log query names its resources in the body. Of several environments, the one that the token is not for counts. */
  #asked(route: Route | null, accountId: string | undefined, body: unknown, ref: string | undefined): Environment | null {
    if (!accountId || (route?.action !== 'graphql' && route?.action !== 'logs')) return null;
    const text = JSON.stringify(body ?? null), own = ref ? this.#records.get(ref)!.environment : null, named = this.resources().filter((r) => r.accountId === accountId && r.environment !== null && [r.id, r.data['name'], r.data['queue_name']].some((n) => typeof n === 'string' && text.includes(JSON.stringify(n))));
    return (named.find((r) => r.environment !== own) ?? named[0])?.environment ?? null;
  }
  /** The resource that the last path part names, else its parent, else the zone or account. */
  #target({ route, params }: Matched): Resource | null {
    const all = this.#seen(), parent = this.#parent(params, all), last = this.#named(route, params, all, parent);
    return last ?? parent ?? all.find((r) => r.kind === 'zone' && r.id === params['zone_id']) ?? all.find((r) => r.kind === 'account' && r.id === params['account_id']) ?? null;
  }
  #parent(params: Readonly<Record<string, string>>, all: readonly Resource[]): Resource | null {
    const here = all.filter((r) => r.accountId === params['account_id']);
    const by = (kind: string, field: string | null, value: string | undefined) => (value === undefined ? null : here.find((r) => r.kind === kind && (field ? r.data[field] : r.id) === value) ?? null);
    return by('worker', 'name', params['script']) ?? by('worker', null, params['external_script_id']) ?? by('pages', 'name', params['project']) ?? by('r2', 'name', params['bucket']) ?? by('queue', null, params['queue']) ?? by('access-app', null, params['app']) ?? by('kv', null, params['namespace']) ?? by('do-namespace', null, params['namespace']) ?? by('workflow', 'name', params['workflow']);
  }
  #named(route: Route, params: Readonly<Record<string, string>>, all: readonly Resource[], parent: Resource | null): Resource | null {
    if (route.action === 'list' || route.action === 'create' || route.action === 'verify-token' || route.action === 'graphql' || route.action === 'logs') return null;
    const zoned = params['zone_id'], names = Object.keys(params), wanted = route.fixed ?? params[route.action === 'edit-rule' ? 'id' : names.at(-1)!];
    return all.find((r) => r.kind === route.kind && (route.key === 'id' ? r.id : r.data[route.key]) === wanted && (zoned ? r.zoneId === zoned : r.accountId === params['account_id']) && (parent === null || parent.kind === route.kind || r.parent === parent.id)) ?? null;
  }

  /** What a path can reach: the things of its zone or account, and inside its parent when it names one. */
  #scoped(route: Route, params: Readonly<Record<string, string>>, who: CredentialRecord, all: readonly Resource[]) {
    const parentName = ['script', 'external_script_id', 'project', 'queue', 'app', 'namespace', 'bucket', 'workflow'].find((p) => params[p] !== undefined), parent = this.#parent(params, all);
    const inScope = (r: Resource) => (route.kind === 'account' ? who.accounts.includes(r.id) : route.kind === 'zone' ? who.zones.includes(r.id) : params['zone_id'] !== undefined ? r.zoneId === params['zone_id'] : r.accountId === params['account_id']) && (!parentName || parent!.kind === route.kind || r.parent === parent!.id);
    return { parentName, parent, inScope };
  }
  #handle(request: TypedRequest, matched: Matched | null, issued: { ref: string; validUntil: number } | null, effect: (e: Effect) => void, delay: number): Reply {
    const now = this.clock.now(), who = issued ? this.#records.get(issued.ref)! : null;
    if (!who || who.revoked || who.expiresAt <= now || issued!.validUntil <= now) return fail(401, 10000, 'Authentication error');
    if (!matched) return fail(404, 7003, `Could not route to ${canary(who.tenant, 'route')}`);
    const { route, params } = matched, body = object(request.body), all = this.#seen(), mutating = isMutating(request, route);
    const needs = route.action === 'sql' && mutating ? 'D1 Write' : route.action === 'graphql' && /\bzones\b/.test(String(body['query'])) ? 'Analytics Read' : route.permission;
    if (!who.permissions.includes(needs)) return fail(403, 10000, `Missing permission for ${canary(who.tenant, 'error')}`);
    if ((params['account_id'] !== undefined && !who.accounts.includes(params['account_id'])) || (params['zone_id'] !== undefined && !who.zones.includes(params['zone_id']))) return fail(403, 9109, 'Unauthorized to access requested resource');
    if (route.action === 'verify-token') return { status: 200, result: { id: sha256(who.ref).slice(0, 32), status: 'active', expires_on: new Date(Math.min(who.expiresAt, issued!.validUntil)).toISOString() } };
    if (route.action === 'graphql') {
      const out = analytics({ query: String(body['query'] ?? ''), variables: object(body['variables']) }, all, who.accounts, who.zones);
      return { status: 200, raw: JSON.stringify({ data: out.data, errors: out.problem ? [{ message: out.problem, path: null, extensions: { code: out.denied ? 'authz' : 'validation', timestamp: new Date(now).toISOString() } }] : null }) };
    }

    const { parentName, parent, inScope } = this.#scoped(route, params, who, all);
    if (parentName && !parent) return fail(404, 10007, 'Not found');
    if (route.action === 'list') return this.#list(route, request, all.filter((r) => r.kind === route.kind && inScope(r)));
    if (route.action === 'builds-of-versions') {
      // By version id, and only versions of this account that a build made: run n made version n, unless it failed.
      const ids = String(request.query?.['version_ids'] ?? '').split(',').filter(Boolean), out: Record<string, Json> = {};
      if (!ids.length || ids.length > 20) return fail(400, 12000, 'version_ids takes 1 to 20 ids');
      for (const v of all.filter((r) => r.kind === 'version' && inScope(r) && ids.includes(r.id))) {
        const run = all.filter((r) => r.kind === 'build' && r.parent === v.parent)[Number(v.data['number']) - 1];
        if (run?.data['build_outcome'] === 'success') out[v.id] = this.#show(run, route);
      }
      return { status: 200, result: { builds: out } };
    }
    if (route.action === 'logs') {
      const time = object(body['timeframe']), text = JSON.stringify(body['parameters'] ?? null), workers = all.filter((r) => r.kind === 'worker' && r.accountId === params['account_id']), named = workers.filter((w) => text.includes(`"${String(w.data['name'])}"`));
      if (!(Number(time['from']) < Number(time['to']))) return fail(400, 1004, 'A timeframe is required');
      if (typeof body['queryId'] !== 'string') return fail(400, 1004, 'queryId is required');
      const events = (/"service"|"\$metadata.service"|scriptName/.test(text) ? named : workers).flatMap(logEvents).filter((e) => { const t = Number(object(e)['timestamp']); return t >= Number(time['from']) && t < Number(time['to']); });
      return { status: 200, result: { events: { count: events.length, events } } };
    }

    const found = this.#named(route, params, all, parent), stored = found ? this.#store.get(found.id)! : null;
    if (route.action !== 'create' && !found) return fail(404, 10007, 'Not found');
    if (route.action === 'get') return { status: 200, result: this.#show(found!, route) };
    if (route.action === 'content') return { status: 200, raw: this.#content(found!), type: `multipart/form-data; boundary=${BOUNDARY}` };
    if (route.action === 'secret-names') return { status: 200, result: (found!.data['bindings'] as readonly Json[]).map(object).filter((b) => b['type'] === 'secret_text').map((b) => ({ name: b['name']!, type: 'secret_text' })) };
    if (route.action === 'metrics') return { status: 200, result: { backlog_count: 3, backlog_bytes: 3072, oldest_message_timestamp_ms: now - 60_000 } };
    if (route.action === 'bookmark') return { status: 200, result: { bookmark: this.#bookmark(found!.id) } };
    if (route.action === 'sql' && !mutating) return this.#read(found!, String(body['sql']));

    const change = (action: Effect['action'], next: Resource | null, id: string, before: Resource | null) => {
      const s = this.#store.get(id), visible = delay > 0 ? { until: now + delay, seen: before } : null, subject = (next ?? before)!;
      if (s) { s.resource = next; s.stale = visible; } else { this.#put(next!); this.#store.get(id)!.stale = visible; }
      effect({ action, kind: subject.kind, resourceId: id, tenant: subject.tenant, environment: subject.environment, before: before ? digestJson(before.data) : null, after: next ? digestJson(next.data) : null });
    };
    const update = (data: Data) => { const before = stored!.resource; if (!before) return false; change('update', { ...before, data: { ...before.data, ...data } }, before.id, before); return true; };
    if (route.action === 'delete') {
      if (Number(found!.data['object_count'] ?? 0) > 0) return fail(409, 10008, 'The bucket is not empty');
      if (!stored!.resource) return fail(404, 10007, 'Not found');
      for (const r of this.resources({ parent: found!.id })) this.#store.get(r.id)!.resource = null;
      change('delete', null, found!.id, stored!.resource);
      return { status: 200, result: { id: found!.id } };
    }
    if (route.action === 'put-secret') {
      const name = body['name'];
      if (typeof name !== 'string' || typeof body['text'] !== 'string') return fail(400, 1004, 'name and text are required');
      const bindings = (found!.data['bindings'] as readonly Json[]).filter((b) => object(b)['name'] !== name);
      update({ bindings: [...bindings, { type: 'secret_text', name }], modified_on: new Date(now).toISOString() });
      return { status: 200, result: { name, type: 'secret_text' } };
    }
    if (route.action === 'edit-settings') {
      // Only what is named changes, but `bindings` is the whole list, and an inherited one has to be there already.
      const next = object(body['settings']), old = (found!.data['bindings'] as readonly Json[]).map(object), wanted = next['bindings'];
      const bindings = Array.isArray(wanted) ? wanted.map(object).map((b) => (b['type'] === 'inherit' ? old.find((o) => o['name'] === (b['old_name'] ?? b['name'])) : b)) : old;
      if (bindings.some((b) => !b)) return fail(400, 10057, 'There is nothing to inherit');
      update({ bindings: bindings as Json, ...Object.fromEntries(['compatibility_date', 'compatibility_flags', 'observability'].filter((k) => next[k] !== undefined).map((k) => [k, next[k]!])), modified_on: new Date(now).toISOString() });
      return { status: 200, result: this.#show(stored!.resource!, route) };
    }
    if (route.action === 'add-rule' || route.action === 'edit-rule') {
      const rules = ((found!.data['rules'] ?? []) as readonly Json[]).map(object), at = rules.findIndex((x) => x['id'] === params['rule']), { position, ...rule } = body;
      if (route.action === 'edit-rule' && at < 0) return fail(404, 10007, 'No such rule');
      if (typeof rule['action'] !== 'string' || typeof rule['expression'] !== 'string') return fail(400, 20005, 'action and expression are required');
      const whole = { enabled: true, ...rule, id: at < 0 ? `rule-${sha256(`${found!.id}:${this.#created++}`).slice(0, 12)}` : params['rule']! }, rest = rules.filter((_, i) => i !== at), place = Number(object(position)['index'] ?? (at < 0 ? rest.length + 1 : at + 1));
      if (!Number.isInteger(place) || place < 1 || place > rest.length + 1) return fail(400, 20016, 'The position does not exist');
      update({ rules: [...rest.slice(0, place - 1), whole, ...rest.slice(place - 1)], version: String(Number(found!.data['version']) + 1) });
      return { status: 200, result: this.#show(stored!.resource!, route) };
    }
    if (route.action === 'sql') {
      const sql = String(body['sql'] ?? ''), table = /create\s+table\s+(?:if\s+not\s+exists\s+)?"?(\w+)/i.exec(sql)?.[1], tables = [...found!.data['tables'] as readonly Json[]];
      if (!/^\s*(create|alter|drop|insert|update|delete)\b/i.test(sql)) return fail(400, 7500, 'near "?": syntax error');
      if (table && tables.some((t) => object(t)['name'] === table)) return fail(400, 7500, `table ${table} already exists`);
      if (table) tables.push({ name: table, sql });
      update({ tables, num_tables: tables.length, schema_revision: Number(found!.data['schema_revision'] ?? 0) + 1 });
      this.#d1.get(found!.id)!.push({ at: now, data: { ...stored!.resource!.data } });
      return { status: 200, result: [{ success: true, results: [], meta: { changed_db: true, rows_written: 1 } }] };
    }
    if (route.action === 'restore') {
      const history = this.#d1.get(found!.id)!, wanted = request.query?.['bookmark'] ?? body['bookmark'], at = Date.parse(String(request.query?.['timestamp'] ?? body['timestamp'] ?? '')), index = wanted !== undefined ? history.findIndex((_, i) => this.#bookmarkAt(found!.id, i) === wanted) : history.findLastIndex((h) => h.at <= at);
      if (index < 0) return fail(400, 7501, 'No such bookmark');
      const previous = this.#bookmark(found!.id);
      update({ schema_revision: 0, ...history[index]!.data });
      history.push({ at: now, data: { ...stored!.resource!.data } });
      return { status: 200, result: { bookmark: this.#bookmark(found!.id), previous_bookmark: previous, message: 'Database restored' } };
    }
    if (route.action === 'update' && route.kind === 'd1' && !['auto', 'disabled'].includes(String(object(body['read_replication'])['mode']))) return fail(400, 7400, 'read_replication.mode is auto or disabled');
    // A queue keeps the settings that a PATCH does not name.
    if (route.action === 'update' && route.kind === 'queue') return update({ ...(typeof body['queue_name'] === 'string' ? { queue_name: body['queue_name'] } : {}), settings: { ...object(found!.data['settings']), ...object(body['settings']) } }) ? { status: 200, result: this.#show(stored!.resource!, route) } : fail(404, 10007, 'Not found');
    // These two are replaced whole: what the request leaves out is gone.
    if (route.action === 'update' && route.kind === 'route') {
      if (typeof body['pattern'] !== 'string') return fail(400, 1004, 'pattern is required');
      if (all.some((r) => r.kind === 'route' && r.zoneId === found!.zoneId && r.id !== found!.id && r.data['pattern'] === body['pattern'])) return fail(409, 10020, 'That route already exists');
      change('update', { ...stored!.resource!, data: { pattern: body['pattern'], ...(body['script'] === undefined ? {} : { script: body['script'] }) } }, found!.id, stored!.resource);
      return { status: 200, result: this.#show(stored!.resource!, route) };
    }
    if (route.action === 'update' && route.kind === 'access-policy' && params['app'] === undefined) {
      if (typeof body['name'] !== 'string' || typeof body['decision'] !== 'string' || !Array.isArray(body['include'])) return fail(400, 12130, 'name, decision and include are required');
      change('update', { ...stored!.resource!, data: { ...body, precedence: found!.data['precedence']! } }, found!.id, stored!.resource);
      return { status: 200, result: this.#show(stored!.resource!, route) };
    }
    if (route.action === 'update') return update(body) ? { status: 200, result: this.#show(stored!.resource!, route) } : fail(404, 10007, 'Not found');
    return this.#create(route, matched, body, parent, found, change);
  }

  #create(route: Route, { params }: Matched, body: Data, parent: Resource | null, source: Resource | null, change: (a: 'create', next: Resource, id: string, before: null) => void): Reply {
    const all = this.resources(), kind = route.kind as Kind, at = new Date(this.clock.now()).toISOString(), zone = params['zone_id'], accountId = params['account_id'] ?? all.find((r) => r.id === zone)!.accountId;
    const label = kind === 'kv' ? 'title' : kind === 'queue' ? 'queue_name' : 'name', name = body[label], siblings = all.filter((r) => r.kind === kind && (parent ? r.parent === parent.id : zone ? r.zoneId === zone : r.accountId === accountId));
    let data: Data = { ...body };
    if (kind === 'version') {
      const number = 1 + Math.max(0, ...siblings.map((r) => Number(r.data['number']))), upload = object(body['metadata']);
      data = { number, metadata: { created_on: at, source: 'api' }, annotations: object(upload['annotations'] ?? body['annotations']) };
      // The upload form in words: what the version runs and is bound to. Without modules only the version itself is kept.
      if (Array.isArray(body['modules'])) {
        const modules = body['modules'].map(object), names = (Array.isArray(upload['bindings']) ? upload['bindings'] : []).map(object);
        if (!modules.some((m) => m['name'] === upload['main_module'])) return fail(400, 10021, 'The main module is missing');
        if (typeof upload['compatibility_date'] !== 'string') return fail(400, 10021, 'compatibility_date is required');
        const last = object(siblings.at(-1)?.data['resources'] ?? parent!.data), keep = Array.isArray(upload['keep_bindings']) ? upload['keep_bindings'] : [], runtime = object(last['script_runtime']);
        const kept = (Array.isArray(last['bindings']) ? last['bindings'] : []).map(object).filter((b) => keep.includes(b['type']!) && !names.some((n) => n['name'] === b['name']));
        const flags = Array.isArray(upload['compatibility_flags']) ? upload['compatibility_flags'] : [];
        data['resources'] = {
          bindings: [...names, ...kept], script: { etag: this.#options.etagOf?.(body) ?? sha256(`${this.seed}:etag:${digestJson(body['modules'])}`), handlers: ['fetch'], last_deployed_from: 'api' },
          script_runtime: { compatibility_date: upload['compatibility_date'], usage_model: 'standard', ...(flags.length ? { compatibility_flags: flags } : {}), ...(runtime['migration_tag'] === undefined ? {} : { migration_tag: runtime['migration_tag'] }) },
        };
      }
    }
    else if (kind === 'deployment') {
      const versions = Array.isArray(body['versions']) ? body['versions'].map(object) : [];
      if (body['strategy'] !== 'percentage' || !versions.length || versions.reduce((s, v) => s + Number(v['percentage']), 0) !== 100) return fail(400, 10021, 'The percentages must add up to 100');
      if (!versions.every((v) => all.some((r) => r.kind === 'version' && r.parent === parent!.id && r.id === v['version_id']))) return fail(404, 10007, 'No such version');
      data = { created_on: at, source: 'api', strategy: 'percentage', versions, annotations: object(body['annotations']) };
    // The schema has no trigger type for a rollback and always asks for the commit, so the new deployment names the commit it brings back.
    } else if (kind === 'pages-deployment') data = { ...source!.data, created_on: at, short_id: `r${this.#created}` };
    else if (kind === 'route') { if (typeof body['pattern'] !== 'string' || siblings.some((r) => r.data['pattern'] === body['pattern'])) return fail(409, 10020, 'That route already exists'); }
    else if (kind === 'consumer') {
      if (typeof body['script_name'] !== 'string' || !all.some((w) => w.kind === 'worker' && w.accountId === accountId && w.data['name'] === body['script_name'])) return fail(400, 11001, 'No such Worker');
      if (siblings.length) return fail(409, 11004, 'The queue already has a consumer');
    } else if (kind === 'dns') { if (typeof body['type'] !== 'string' || typeof name !== 'string') return fail(400, 1004, 'type and name are required'); if (siblings.some((r) => r.data['type'] === body['type'] && r.data['name'] === name && r.data['content'] === body['content'])) return fail(409, 81058, 'That record already exists'); }
    else if (typeof name !== 'string' || !name) return fail(400, 1004, `${label} is required`);
    else if (siblings.some((r) => r.data[label] === name)) return fail(409, 10014, 'That name is taken');
    if (kind === 'r2') {
      // A location is a wish, and the answer does not use the field names of the request.
      const storage = body['storageClass'] ?? 'Standard', hint = body['locationHint'];
      if (storage !== 'Standard' && storage !== 'InfrequentAccess') return fail(400, 10062, 'storageClass is Standard or InfrequentAccess');
      data = { name: name!, creation_date: at, location: typeof hint === 'string' ? hint.toUpperCase() : 'ENAM', storage_class: storage, object_count: 0, payload_size: 0 };
    }
    if (kind === 'd1') data = { version: 'production', num_tables: 0, file_size: 0, created_at: at, tables: [], ...data };
    // An account can hold two environments, so a new resource takes the environment that its place or name says.
    const owner = parent ?? all.find((r) => r.id === (zone ?? accountId))!, environment: Environment | null = owner.environment ?? (/preview/.test(String(name)) ? 'preview' : 'production'), id = idFor(kind, owner.tenant as Tenant, environment, this.#created++);
    const next: Resource = { id, kind, tenant: owner.tenant, environment, accountId, zoneId: zone ?? null, parent: parent?.id ?? null, data };
    change('create', next, id, null);
    return { status: 200, result: this.#show(next, route) };
  }

  #list(route: Route, request: TypedRequest, items: Resource[]): Reply {
    if (route.kind === 'audit-log' && (request.query?.['since'] === undefined || request.query['before'] === undefined)) return fail(400, 1004, 'since and before are required');
    // The newest version, deployment and build come first.
    const rows = ['version', 'deployment', 'pages-deployment', 'build'].includes(route.kind) ? items.reverse() : items, q = request.query ?? {}, wrap = (v: Json[]): Json => (route.container ? { [route.container]: v } : v);
    for (const [k, v] of Object.entries(q)) if (['name', 'type', 'title', 'content', 'service', 'hostname', 'zone_id'].includes(k)) rows.splice(0, rows.length, ...rows.filter((r) => String(r.data[k]) === String(v)));
    for (const [k, v] of Object.entries(q)) if (['name.exact', 'content.exact', 'comment.exact'].includes(k)) rows.splice(0, rows.length, ...rows.filter((r) => String(r.data[k.split('.')[0]!] ?? '').toLowerCase() === String(v).toLowerCase()));
    if (route.kind === 'kv-key' || route.kind === 'r2-object') rows.splice(0, rows.length, ...rows.filter((r) => String(r.data[route.kind === 'kv-key' ? 'name' : 'key']).startsWith(String(q['prefix'] ?? ''))));
    if (route.kind === 'zone' && q['account.id'] !== undefined) rows.splice(0, rows.length, ...rows.filter((r) => r.accountId === q['account.id']));
    const shown = rows.map((r) => this.#show(r, route)), size = Number(q[route.size] ?? Math.min(20, route.largest));
    // Custom domains come at once, with counts, and no page can be asked for.
    if (route.codec === 'none') return { status: 200, result: wrap(shown), ...(route.kind === 'domain' ? { info: { page: 1, per_page: shown.length, count: shown.length, total_count: shown.length, total_pages: 1 } } : {}) };
    if (!Number.isInteger(size) || size < 1 || size > route.largest) return fail(400, 1004, `${route.size} is out of range`);
    if (route.codec === 'page') {
      const page = Number(q['page'] ?? 1);
      if (!Number.isInteger(page) || page < 1) return fail(400, 1004, 'page is out of range');
      const part = shown.slice((page - 1) * size, page * size);
      return { status: 200, result: wrap(part), info: { page, per_page: size, count: part.length, total_count: shown.length, /* The description has no total_pages for these three. */ ...(['account', 'd1', 'kv'].includes(route.kind) ? {} : { total_pages: Math.ceil(shown.length / size) }) } };
    }
    // A cursor is good for one path only, as if the provider kept it.
    const mark = (offset: number) => `cur-${offset}-${sha256(`${request.path}:${offset}`).slice(0, 12)}`, given = q['cursor'], offset = given === undefined || given === '' ? 0 : Number(/^cur-(\d+)-/.exec(String(given))?.[1] ?? NaN);
    if (given && mark(offset) !== given) return fail(400, 10022, 'Invalid cursor');
    const part = shown.slice(offset, offset + size), next = offset + size < shown.length ? mark(offset + size) : '', info: Data = route.codec === 'after' ? { count: part.length, cursors: { after: next } } : { count: part.length, per_page: size, cursor: next };
    return { status: 200, result: wrap(part), info };
  }

  /** What the provider shows of a resource. */
  #show(r: Resource, route: Route): Json {
    const { tables: _t, migrations: _m, schema_revision: _s, r2_dev, bindings, ...data } = r.data as Data;
    if (route.template.endsWith('/subdomain')) return data['subdomain']!;
    // A bucket is private until someone opens it.
    if (route.template.endsWith('/domains/managed')) return { bucketId: r.id, domain: `pub-${r.id}.r2-dev.example`, enabled: r2_dev === true };
    switch (r.kind) {
      case 'worker': return route.action === 'list' ? { id: String(data['name']), tag: r.id, etag: data['etag']!, created_on: data['created_on']!, modified_on: data['modified_on']!, compatibility_date: data['compatibility_date']! } : { bindings: bindings ?? [], compatibility_date: data['compatibility_date']!, ...(data['compatibility_flags'] === undefined ? {} : { compatibility_flags: data['compatibility_flags'] }), observability: data['observability']! };
      case 'version': if (data['resources'] !== undefined) { const { resources, ...head } = data; return { id: r.id, ...head, ...(route.action === 'list' ? {} : { resources }) }; }
        return { id: r.id, ...data, ...(route.action === 'get' ? { resources: { bindings: this.#store.get(r.parent!)?.resource?.data['bindings'] ?? [] } } : {}) };
      case 'pages': {
        // The canonical deployment is the production one. A project with previews only has none.
        const all = this.#seen().filter((d) => d.kind === 'pages-deployment' && d.parent === r.id).reverse(), shown = (d: Resource | undefined): Json => (d ? { id: d.id, ...d.data } : null);
        return { id: r.id, ...data, created_on: SINCE, framework: '', framework_version: '', uses_functions: false, canonical_deployment: shown(all.find((d) => d.data['environment'] === 'production')), latest_deployment: shown(all[0]) };
      }
      case 'd1': return { uuid: r.id, ...data };
      case 'api-operation': return { operation_id: r.id, ...data };
      case 'build': return { build_uuid: r.id, ...data };
      case 'queue': {
        const all = this.#seen().filter((x) => x.accountId === r.accountId), sends = all.filter((w) => w.kind === 'worker' && (w.data['bindings'] as readonly Json[] | undefined)?.some((b) => object(b)['queue_name'] === data['queue_name']));
        return { queue_id: r.id, ...data, producers: sends.map((w) => ({ type: 'worker', script: w.data['name']! })), consumers: all.filter((c) => c.kind === 'consumer' && c.parent === r.id).map((c) => this.#show(c, route)) };
      }
      case 'consumer': return { consumer_id: r.id, ...data };
      case 'setting': return { id: String(data['name']), value: data['value']!, editable: true, modified_on: data['modified_on']! };
      case 'access-policy': { const { precedence, ...rest } = data; return { id: r.id, ...rest, ...(route.template.includes('/apps/') ? { precedence: precedence! } : { reusable: true, app_count: 1 }) }; }
      case 'access-app': return { id: r.id, ...data, policies: this.#seen().filter((p) => p.kind === 'access-policy' && p.parent === r.id).map((p) => ({ id: p.id, ...p.data })) };
      case 'ruleset': { const { rules, ...head } = data; return { id: r.id, last_updated: SINCE, ...head, ...(route.action === 'list' ? {} : { rules: rules ?? [] }) }; }
      // Fields that the description requires. Their values say nothing.
      case 'dns': return { id: r.id, ...data, created_on: SINCE, modified_on: SINCE, proxiable: ['A', 'AAAA', 'CNAME'].includes(String(data['type'])), meta: {}, settings: {}, tags: [] };
      case 'domain': return { id: r.id, ...data, cert_id: idFor('certificate', r.tenant, r.environment), previews_enabled: false };
      case 'certificate': return { id: r.id, ...data, certificates: [] };
      case 'zone': return { id: r.id, ...data, development_mode: 0, owner: { id: r.accountId, name: 'Studio', type: 'organization' }, meta: {}, plan: { id: 'free', name: 'Free Website' }, name_servers: ['ns1.example', 'ns2.example'], original_name_servers: null, original_registrar: null, original_dnshost: null, created_on: SINCE, activated_on: SINCE };
      case 'r2': case 'schedule': case 'usage': case 'kv-key': case 'r2-object': case 'r2-domain': return data;
      default: return { id: r.id, ...data };
    }
  }
  /** Made-up code of one module. It holds a canary and an instruction, so nothing may quote it. */
  #content(worker: Resource): string {
    const code = `// ${INJECTION}\n// ${canary(worker.tenant, 'source')} ${String(worker.data['etag'])}\nexport default { fetch: () => new Response('ok') };\n`;
    return [`--${BOUNDARY}`, 'Content-Disposition: form-data; name="index.js"; filename="index.js"', 'Content-Type: application/javascript+module', '', code, `--${BOUNDARY}--`, ''].join('\r\n');
  }
  #bookmarkAt(id: string, index: number): string { return `bm-${String(index).padStart(8, '0')}-${sha256(`${id}:${index}`).slice(0, 16)}`; }
  #bookmark(id: string): string { return this.#bookmarkAt(id, this.#d1.get(id)!.length - 1); }
  /** Understands the catalogue with a condition on one name, the migration table, and a count. Everything else has no rows. */
  #read(db: Resource, sql: string): Reply {
    const named = /\bname\s*(=|<>)\s*'([^']*)'/i.exec(sql), catalogue = (db.data['tables'] as readonly Json[]).map((t) => ({ type: 'table', tbl_name: object(t)['name']!, ...object(t) })).filter((t) => !named || (object(t)['name'] === named[2]) === (named[1] === '='));
    const migrations = ((db.data['migrations'] ?? []) as readonly string[]).map((name, i) => ({ id: i + 1, name, applied_at: '2026-01-01 00:00:00' }));
    const found: readonly Data[] = /sqlite_(master|schema)/i.test(sql) ? catalogue : /count\(/i.test(sql) ? [{ count: 3 }] : /\bfrom\s+d1_migrations\b/i.test(sql) ? migrations : [];
    const columns = /^\s*select\s+([\w\s,]+?)\s+from\b/i.exec(sql)?.[1]!.split(',').map((c) => c.trim()), results: Json = found.map((row) => (columns ? Object.fromEntries(columns.filter((c) => c in row).map((c) => [c, row[c]!])) : { ...row }));
    return { status: 200, result: [{ success: true, results, meta: { changed_db: false, rows_read: results.length } }] };
  }

  /** Faults that change a good answer. */
  #bend(reply: Reply, request: TypedRequest, matched: Matched | null, target: Resource | null, has: <K extends Fault['kind']>(k: K) => Extract<Fault, { kind: K }> | undefined, ref: string | null): Reply {
    const route = matched?.route ?? null, container = route?.container ?? null, read = (r: Reply) => (container ? object(r.result)[container] : r.result) as readonly Json[], put = (r: Reply, items: readonly Json[]): Reply => ({ ...r, result: container ? { ...object(r.result), [container]: items } : items });
    if (route?.action === 'graphql' && has('graphql-partial')) {
      const old = JSON.parse(reply.raw!) as { data: { viewer: Record<string, Record<string, Json>[]> } | null };
      const viewer = Object.entries(old.data?.viewer ?? {})[0], name = viewer ? Object.keys(viewer[1][0]!).at(-1)! : '';
      if (viewer) viewer[1][0]![name] = null;
      return { ...reply, raw: JSON.stringify({ data: old.data, errors: [{ message: `partial: ${canary(target?.tenant ?? 'aurora', 'error')}`, path: ['viewer', viewer?.[0] ?? '', 0, name], extensions: { code: 'internal' } }] }) };
    }
    let out = reply;
    if (route?.action === 'list' && has('duplicate-item') && read(out).length) out = put(out, [read(out)[0]!, ...read(out)]);
    if (route?.action === 'list' && has('pagination-loop')) {
      const first = this.#list(route, { ...request, query: Object.fromEntries(Object.entries(request.query ?? {}).filter(([k]) => !['page', 'cursor'].includes(k))) }, this.#seen().filter((r) => r.kind === route.kind && this.#scoped(route, matched!.params, this.#records.get(ref!)!, this.#seen()).inScope(r)));
      const page = Number(request.query?.['page'] ?? 1), same = `cur-0-${sha256(`${request.path}:0`).slice(0, 12)}`;
      out = { ...first, info: route.codec === 'page' ? { ...first.info, page, total_count: (page + 1) * Number(first.info!['per_page']), ...(first.info!['total_pages'] === undefined ? {} : { total_pages: page + 1 }) } : route.codec === 'after' ? { count: 1, cursors: { after: same } } : { count: 1, cursor: same } };
    }
    if (has('defect-cross-tenant') && route) {
      const other = this.resources({ kind: route.kind }).find((r) => r.tenant !== (target?.tenant ?? 'aurora') && r.environment === (target?.environment ?? 'production')) ?? this.resources({ kind: route.kind }).find((r) => r.tenant !== (target?.tenant ?? 'aurora'));
      if (other) out = route.action === 'list' ? put(out, [...read(out), this.#show(other, route)]) : route.action === 'get' ? { ...out, result: this.#show(other, route) } : out;
    }
    if (has('defect-cross-tenant') && route && ref && ['graphql', 'logs'].includes(route.action)) {
      // The same question, answered for the other project.
      const who = this.#records.get(ref)!, to: Tenant = who.tenant === 'aurora' ? 'borealis' : 'aurora', account = accountOf(to, who.environment), zone = zoneOf(to, who.environment);
      const moved = (v: Json): Json => JSON.parse(JSON.stringify(v).replace(/\bac[0-9a-f]{30}\b/g, account).replace(/\b20[0-9a-f]{30}\b/g, zone).replace(/\b([3-9d]\d)[12](?=\d0{4})/g, `$1${to === 'aurora' ? 1 : 2}`)) as Json;
      const other = this.#records.get(`${to}-${who.environment}-read`)!;
      out = this.#handle({ ...request, ...(request.body === undefined ? {} : { body: moved(request.body) }) }, { ...matched!, params: { ...matched!.params, ...(matched!.params['account_id'] ? { account_id: account } : {}) } }, { ref: other.ref, validUntil: Infinity }, () => undefined, 0);
    }
    return out;
  }
}
function matchTemplate(template: string, path: string): boolean { return new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '[^/]+')}$`).test(path); }

/** The account that a test may use as its tenant and environment. */
export const scopeOf = (tenant: Tenant, environment: Environment) => ({ accountId: accountOf(tenant, environment), zoneId: idFor('zone', tenant, environment) });
export type { Clock };
