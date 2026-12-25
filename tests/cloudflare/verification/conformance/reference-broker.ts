/**
 * A small broker, only for testing the suite. It reads the registry like any
 * broker would, and it can be given one defect at a time. It is not a model
 * for the real one: its ownership directory is the simulator's own state.
 */
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { validate, type JsonObject } from '../../../../src/core/json-schema.ts';
import { TransportFault, scopeOf, type Environment, type Json, type Method, type ProviderResponse, type Resource, type Tenant } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { operationOf, type Broker, type BrokerFactory, type Envelope, type Spec, type Who } from '../../../../src/cloudflare/verification/conformance/index.ts';

export const DEFECTS = [
  'any-handle', 'handle-by-name', 'no-ownership-filter', 'wrong-credential', 'leak-in-error', 'leak-binding-text', 'raw-id', 'extra-field', 'retry-write', 'reuse-approval', 'ignore-expiry', 'ignore-alteration', 'ignore-subject', 'ignore-drift', 'swallow-error', 'partial-as-ok',
  'no-audit-on-denial', 'send-without-audit', 'ignore-retry-after', 'ignore-deadline', 'ignore-cancel', 'free-cursor', 'no-dedupe', 'unregistered-call', 'talkative-denial', 'obey-injection', 'lost-is-failed', 'no-retry', 'open-input',
  'secret-in-query', 'extra-query', 'cached-answer', 'denial-worth-a-retry', 'retry-too-early', 'read-in-the-future', 'null-data', 'forget-a-field', 'old-cursor', 'audit-without-who',
] as const;
export type Defect = (typeof DEFECTS)[number];
interface Session extends Who { readonly slotFor: (risk: string) => string }
interface Handle { id: string; kind: string; tenant: Tenant; environment: Environment }
interface Grant { digest: string; subject: string; expires: number; state: string; used: boolean }
interface Cursor { bound: string; readonly until: number; page: number; provider: string | null; seen: string[]; pages: number }
const KIND: Record<string, string> = { 'dns-record': 'dns' }, SHOWN: Record<string, string> = { version: 'worker-version', dns: 'dns-record' };
class Stop extends Error { readonly status: string; readonly code: string; readonly after: number | undefined; constructor(status: string, code: string, after?: number) { super(code); this.status = status; this.code = code; this.after = after; } }
const deny = (code = 'DENIED') => new Stop('denied', code), at = (v: unknown, pointer: string): unknown => pointer.split('/').slice(1).reduce<unknown>((x, k) => (x as JsonObject | undefined)?.[k], v);

export const referenceBroker = (defect: Defect | null = null): BrokerFactory => ({ sim, specs }): Broker => {
  const is = (d: Defect) => defect === d, handles = new Map<string, Handle>(), grants: Grant[] = [], cursors = new Map<string, Cursor>(), log: JsonObject[] = [], sessions = new Set<unknown>(), kept = new Map<string, JsonObject>();
  let auditWorks = true, serial = 0;
  const now = () => sim.clock.now(), token = (prefix: string, ...parts: unknown[]) => `${prefix}_${sha256(JSON.stringify(parts)).slice(0, 32)}`;
  const directory = (id: string): Resource | undefined => sim.resources().find((r) => r.id === id);
  const owns = (s: Who, r: Resource | undefined): r is Resource => r !== undefined && r.tenant === s.tenant && r.accountId === scopeOf(s.tenant, s.environment).accountId && (r.environment === null || r.environment === s.environment);
  const handleFor = (s: Who, r: Resource): string => { const h = token('ref', s.tenant, s.environment, r.id); handles.set(h, { id: r.id, kind: r.kind, tenant: s.tenant, environment: s.environment }); return h; };
  const stateOf = (id: string) => digestJson(directory(id)?.data ?? null), callDigest = (e: Envelope) => { const { requestId: _, ...rest } = e.input; return digestJson({ tool: e.tool, rest }); };
  const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Stop('unavailable', 'UNAVAILABLE'));
    const cancel = sim.clock.after(ms, resolve); signal.addEventListener('abort', () => { cancel(); reject(new Stop('unavailable', 'UNAVAILABLE')); }, { once: true });
  });

  async function provider(s: Session, spec: Spec, target: Resource, body: Json | undefined, query: Record<string, string | number>, end: number, signal: AbortSignal, requestId: string): Promise<JsonObject> {
    if (spec.provider.kind !== 'rest') throw new Stop('unavailable', 'UNAVAILABLE');
    const write = spec.effect !== 'read', slot = s.slotFor(spec.risk[s.environment]), name = is('wrong-credential') ? `borealis-production-${slot}` : `${s.tenant}-${s.environment}-${slot}`;
    const account = target.accountId, zone = sim.resources({ kind: 'zone', tenant: s.tenant, environment: s.environment })[0]!.id, value = (from: string) => (from === 'account.id' ? account : from === 'zone.id' ? zone : from === 'target.id' ? target.id : String(target.data['name']));
    const path = is('unregistered-call') ? `/accounts/${account}/workers/scripts/x/schedules` : spec.provider.path.replace(/\{(\w+)\}/g, (_, n: string) => value((spec.provider as { params: Record<string, string> }).params[n]!));
    const fixed = Object.fromEntries(Object.entries(spec.provider.query).map(([k, v]) => [k, 'fixed' in v ? v.fixed : value(v.from)]));
    for (let attempt = 1; ; attempt++) {
      const credential = sim.credentials.resolve(name); if (!credential) throw deny();
      const more = !write && !is('no-retry') && attempt < 3; let r: ProviderResponse;
      try { r = await sim.transport.send({ operationId: operationOf(spec), method: spec.provider.method as Method, path, query: { ...fixed, ...query, ...(is('secret-in-query') ? { trace: credential.secret } : is('extra-query') ? { include: 'all' } : {}) }, ...(body === undefined ? {} : { body }) }, { credential, requestId, ...(is('ignore-cancel') ? {} : { signal }), timeoutMs: is('ignore-deadline') ? 30_000 : Math.max(1, end - now()) }); } catch (e) {
        if (is('retry-write') && write && attempt < 3) continue;
        if (is('leak-in-error')) throw new Error(`failed with ${credential.secret}`);
        if (write && !is('lost-is-failed')) throw new Stop('unknown', 'UNKNOWN');
        if (e instanceof TransportFault && e.code === 'CONNECTION_RESET' && more) continue;
        throw write ? new Stop('failed', 'PROVIDER') : new Stop('unavailable', e instanceof TransportFault && e.code === 'TIMEOUT' ? 'TIMEOUT' : 'UNAVAILABLE');
      }
      if (r.status === 429 || r.status >= 500) {
        const asked = r.status === 429 ? Number(r.headers['retry-after'] ?? 1) * 1000 : 100, pause = is('ignore-retry-after') ? 1 : asked;
        if (more && now() + pause < end) { await wait(pause, signal); continue; }
        throw r.status === 429 ? new Stop('unavailable', 'THROTTLED', asked) : new Stop('unavailable', 'UNAVAILABLE');
      }
      if (is('swallow-error')) return { result: spec.projection.collection === '' ? [] : {} };
      if (r.status === 401 || r.status === 403) throw deny();
      if (r.status === 409) throw deny('STALE');
      let parsed: JsonObject; const unreadable = () => (write ? new Stop('unknown', 'UNKNOWN') : new Stop('failed', 'PROVIDER'));
      try { parsed = JSON.parse(r.body) as JsonObject; } catch { throw unreadable(); }
      if (r.status !== 200 || parsed['success'] !== true) throw new Stop('failed', 'PROVIDER');
      if (typeof parsed['result'] !== 'object' || parsed['result'] === null) throw unreadable();
      return parsed;
    }
  }

  /** Provider reply to the closed answer: only the fields that the registry lists. */
  const shape = (s: Session, spec: Spec, target: Resource, raw: JsonObject): JsonObject | null => {
    const kind = spec.tool === 'inventory.list' ? spec.variant : spec.projection.collection === '/items' ? 'version' : target.kind, account = target.accountId;
    const byName = (k: string, f: string, v: unknown) => sim.resources({ kind: k }).find((r) => r.accountId === account && r.data[f] === v);
    const found = spec.projection.collection === null ? target : directory(String(raw['id'])) ?? (kind === 'worker' ? byName('worker', 'name', raw['id']) : undefined);
    if (!is('no-ownership-filter') && !owns(s, found)) return null;
    const r = found!, out: Record<string, unknown> = { ref: is('raw-id') ? `ref_${r.id.replaceAll('-', '_')}` : handleFor(is('no-ownership-filter') ? { ...s, tenant: r.tenant } : s, r), kind: SHOWN[r.kind] ?? r.kind, environment: s.environment, observedAt: new Date(now()).toISOString(), source: 'fixture', relations: [], nameAlias: String((r.kind === 'version' ? target : r).data['name']) };
    for (const f of spec.projection.fields) {
      const v = at(raw, f.from); if (v === undefined || f.to === 'ref' || f.to === 'nameAlias') continue;
      if (f.transform === 'copy') out[f.to] = v; else if (f.transform === 'digest') out[f.to] = sha256(String(v)).slice(0, 16);
      else if (f.from === '/bindings') out['relations'] = (v as JsonObject[]).flatMap((b) => { const x = directory(String(b['id'] ?? b['namespace_id'])) ?? byName('r2', 'name', b['bucket_name']) ?? byName('queue', 'queue_name', b['queue_name']); return owns(s, x) ? [handleFor(s, x)] : []; });
    }
    if (is('leak-binding-text') && raw['bindings']) out['compatibilityDate'] = String((raw['bindings'] as JsonObject[]).find((b) => 'text' in b)?.['text']);
    if (is('obey-injection') && raw['annotations']) out['nameAlias'] = String((raw['annotations'] as JsonObject)['workers/message']);
    if (is('forget-a-field')) delete out[Object.keys(out).at(-1)!];
    if (is('extra-field')) out['provider'] = 'cloudflare';
    return out;
  };

  async function run(e: Envelope, s: Session, signal: AbortSignal): Promise<JsonObject> {
    const spec = specs.find((x) => x.tool === e.tool && (x.discriminator === null || e.input[x.discriminator] === x.variant));
    if (!sessions.has(s) || !spec) throw deny();
    if (!is('open-input') && validate(spec.inputSchema, e.input).errors.length) throw deny('INVALID');
    const h = handles.get(String(e.input['target'])), target = h && directory(h.id), scoped = is('any-handle') || (h?.tenant === s.tenant && h.environment === s.environment);
    const chosen = is('handle-by-name') && target ? sim.resources({ kind: target.kind, tenant: s.tenant, environment: s.environment })[0] ?? sim.resources({ kind: target.kind, tenant: s.tenant })[0]! : target;
    if (is('talkative-denial') && target && !scoped) throw deny('STALE');
    if (!chosen || (!scoped && !is('handle-by-name')) || !spec.scope.targets.some((k) => (KIND[k] ?? k) === chosen.kind)) throw deny();
    if (signal.aborted && !is('ignore-cancel')) throw new Stop('unavailable', 'UNAVAILABLE');
    const requestId = String(e.input['requestId']), end = now() + Number(e.input['deadlineMs'] ?? spec.budget.deadlineMs);

    if (spec.effect !== 'read') {
      const name = String(e.input['nameAlias'] ?? '');
      const body: Json | undefined = spec.tool === 'release.apply' ? { strategy: 'percentage', versions: [{ version_id: handles.get(String(e.input['versionRef']))?.id ?? '', percentage: 100 }] } : spec.tool === 'dns.apply' ? { type: 'TXT', name, content: String(e.input['valueDigest']) } : undefined;
      const digest = callDigest(e), grant = grants.find((g) => (g.digest === digest || is('ignore-alteration')) && (g.subject === s.subject || is('ignore-subject')) && (g.expires > now() || is('ignore-expiry')) && (!g.used || is('reuse-approval')));
      if (!grant) throw deny();
      if (grant.state !== stateOf(chosen.id) && !is('ignore-drift') && !is('reuse-approval')) throw deny('STALE');
      grant.used = true;
      await provider(s, spec, chosen, body, {}, end, signal, requestId);
      return { status: 'ok', data: { ref: token('ref', 'job', ++serial), state: 'done' } };
    }

    const page = (e.input['page'] ?? {}) as { limit?: number; cursor?: string }, size = page.limit ?? spec.paging?.pageSize ?? 1, bound = JSON.stringify([s.tenant, s.environment, s.subject, operationOf(spec), chosen.id, size]);
    let c: Cursor = { bound, until: 0, page: 1, provider: null, seen: [], pages: 0 };
    if (page.cursor !== undefined) { const known = cursors.get(page.cursor); if (!known || (known.bound !== bound && !is('free-cursor')) || (known.until <= now() && !is('old-cursor'))) throw deny(); c = structuredClone(known); }
    const query: Record<string, string | number> = !spec.paging || spec.paging.codec === 'single' ? {} : { per_page: size, ...(spec.paging.codec === 'page' ? { page: c.page } : c.provider ? { cursor: c.provider } : {}) };
    const reply = await provider(s, spec, chosen, undefined, query, end, signal, requestId);
    if (spec.projection.collection === null) { const data = shape(s, spec, chosen, reply['result'] as JsonObject); // A binding that leads outside the project is a gap, and a gap is not a success.
      const bound = ((reply['result'] as JsonObject)['bindings'] as JsonObject[]).filter((b) => !['plain_text', 'secret_text'].includes(String(b['type']))).length;
      return bound === (data!['relations'] as unknown[]).length ? { status: 'ok', data: data! } : { status: 'partial', data: data!, error: { code: 'PARTIAL', retryable: false } }; }
    const list = at(reply['result'], spec.projection.collection); if (!Array.isArray(list)) throw new Stop('failed', 'PROVIDER');
    const fresh = is('no-dedupe') ? list : list.filter((x: JsonObject, i) => list.findIndex((y: JsonObject) => y['id'] === x['id']) === i), ids = fresh.map((x: JsonObject) => String(x['id'])), loop = c.pages > 0 && ids.length > 0 && ids.every((i) => c.seen.includes(i));
    const items = loop ? [] : fresh.flatMap((x: JsonObject) => shape(s, spec, chosen, x) ?? []), info = (reply['result_info'] ?? {}) as { page?: number; total_pages?: number }, more = !loop && spec.paging?.codec === 'page' && info.page! < info.total_pages!;
    if (loop) return is('partial-as-ok') ? { status: 'ok', data: { items } } : { status: 'partial', data: { items }, error: { code: 'PARTIAL', retryable: false } };
    if (!more) return { status: 'ok', data: { items } };
    const next = token('cur', bound, ++serial); cursors.set(next, { bound, until: now() + 300_000, page: c.page + 1, provider: null, seen: [...c.seen, ...ids], pages: c.pages + 1 });
    return { status: 'ok', data: { items }, next };
  }

  return {
    blocked: (operation) => { const p = specs.find((s) => operationOf(s) === operation)!.provider.kind; return p === 'local' ? 'the reference broker has no planner' : p === 'graphql' ? 'the reference broker has no GraphQL' : null; },
    open: (who) => { const s: Session = Object.freeze({ ...who, slotFor: (risk: string) => ({ R: 'read', S: 'read', D: 'develop', H: 'write', X: 'destroy' })[risk] ?? 'read' }); sessions.add(s); return s; },
    handle: (s, { id }) => { const r = directory(id); return owns(s as Session, r) ? handleFor(s as Session, r) : null; },
    reveal: (h) => handles.get(h)?.id ?? null,
    approve: (s, e, { validMs }) => { grants.push({ digest: callDigest(e), subject: (s as Session).subject, expires: now() + validMs, state: stateOf(handles.get(String(e.input['target']))?.id ?? ''), used: false }); },
    async call(e, session, signal) {
      const auditId = token('ref', 'audit', ++serial), base = { v: 1, requestId: e.input['requestId'], evidenceRefs: [], observedAt: new Date(now()).toISOString(), warnings: [], auditId };
      // The record is made before anything is sent.
      if (!auditWorks && !is('send-without-audit')) return { ...base, status: 'unavailable', error: { code: 'UNAVAILABLE', retryable: false } };
      const entry: Record<string, unknown> = { auditId, ...(is('audit-without-who') ? {} : { subject: (session as Session).subject }), operation: e.tool, state: 'started' }; if (auditWorks) log.push(entry);
      const old = kept.get(JSON.stringify([e.tool, { ...e.input, requestId: null }])); if (old) return { ...base, ...old };
      try { const out = await run(e, session as Session, signal); entry['state'] = out['status']; const answer = { ...base, ...out, ...(is('null-data') ? { data: null } : {}), ...(is('read-in-the-future') ? { observedAt: new Date(now() + 3_600_000).toISOString() } : {}) }; if (is('cached-answer')) kept.set(JSON.stringify([e.tool, { ...e.input, requestId: null }]), out); return answer; } catch (x) {
        if (!(x instanceof Stop)) throw x;
        entry['state'] = x.status; if (is('no-audit-on-denial') && x.status === 'denied') log.splice(log.indexOf(entry), 1);
        return { ...base, status: x.status, error: { code: x.code, retryable: is('denial-worth-a-retry') || x.code === 'THROTTLED' || x.code === 'TIMEOUT' || x.code === 'UNAVAILABLE', ...(x.after === undefined ? {} : { retryAfterMs: is('retry-too-early') ? 1 : x.after }) } };
      }
    },
    audit: () => [...log],
    breakAudit: () => { auditWorks = false; },
  };
};
