// Turns an approved network, security or secret change into one fixed Cloudflare
// call, and reads what is around it. It writes only to a simulator: without that
// mark every write is refused. Paths come from handles, never from a request.
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import {
  asArray, asObject, asText, iso, KINDS, normalize, refFor, Refused, segment, stateDigest, valueProblems, Wire, type Action, type ApiRequest, type Binding, type DispatchRequest, type DispatchResult, type Environment, type Kind, type Observer, type Provider, type Snapshot, type Value, type WirePorts,
} from '../planner/index.ts';
import {
  conditionProblems, expressionOf, hostOf, inZone, parentsIn, readExpression, RULE_ACTIONS, TLS_PAIR, wildcardsOver, WRITABLE, type AppFact, type Condition, type DnsContext, type LiveFact, type PolicyFact, type RouteFact, type RuleFact, type Selector, type Visitor, type Sample, type WorkerFact,
} from './rules.ts';

export const EDGE_KINDS = ['dns.record', 'worker.route', 'zone.setting', 'waf.rule', 'access.policy', 'worker.settings', 'worker.secret'] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];
export const isEdgeKind = (k: Kind): k is EdgeKind => (EDGE_KINDS as readonly string[]).includes(k);

/** What a handle stands for. The inventory (#85) attests all of it. */
export interface EdgeEntry {
  readonly ref: string;
  readonly kind: EdgeKind;
  readonly alias: string;
  readonly environment: Environment;
  readonly scopeRef: string;
  readonly accountId: string;
  readonly isolated: boolean;
  readonly zone: { readonly ref: string; readonly id: string; readonly name: string } | null;
  /** Its identifier at Cloudflare. Null for something that is yet to be made. For a setting, its name. */
  readonly id: string | null;
  readonly rulesetRef: string | null;
  readonly rulesetId: string | null;
  readonly script: string | null;
  readonly credentialRef: string;
  /** What the credential may do, and where: an exact permission group with the handle of one zone or account. */
  readonly scopes: readonly { readonly permission: string; readonly boundaryRef: string }[];
}
export interface EdgeDirectory {
  find(ref: string): Promise<EdgeEntry | null>;
  /** The handle of a provider resource, or null when nobody here owns it. */
  known(kind: Kind | 'access.app' | 'access.group' | 'secret', boundary: string, id: string): Promise<string | null>;
  idOf(kind: Kind | 'access.group', ref: string): Promise<string | null>;
  /** The Worker with this name, or null when nobody here owns it. */
  worker(accountId: string, name: string): Promise<{ readonly ref: string; readonly environment: Environment } | null>;
  visitors(ref: string): Promise<readonly Visitor[]>;
  samples(ref: string): Promise<readonly Sample[]>;
}
/** The text of a TXT record. It can hold a verification token, so only its handle is ever stored. */
export interface Texts { refOf(text: string): Promise<string | null>; text(ref: string): Promise<string | null> }
/** Which version of a secret a Worker has. Cloudflare does not say, so only our own receipts know. */
export interface SecretRecords {
  get(targetRef: string): Promise<{ readonly secretRef: string; readonly secretVersion: number } | null>;
  put(targetRef: string, now: { readonly secretRef: string; readonly secretVersion: number }): Promise<void>;
  begin(targetRef: string): Promise<void>;
  begun(targetRef: string): Promise<boolean>;
  end(targetRef: string): Promise<void>;
}
export interface EdgePorts extends WirePorts {
  readonly directory: EdgeDirectory;
  readonly texts: Texts;
  readonly secrets: SecretRecords;
  /**
   * Mixed into the handle of every plain setting. It has to stay private to this deployment:
   * without it, whoever sees a handle could guess a short setting. At least 16 characters.
   */
  readonly settingSalt: string;
  /** Without it nothing is written. A real transport must never set this. */
  readonly execution?: 'simulator';
}

/** Reads, under the names of #86 and #87. Their fragments do not have all of them yet. */
export const READS = {
  dns: 'edge.inspect/dns', routes: 'edge.inspect/routes', setting: 'edge.inspect/setting', ruleset: 'edge.inspect/ruleset', policy: 'edge.inspect/access-policy', apps: 'edge.inspect/access-apps',
  settings: 'worker.inspect/settings', secrets: 'worker.inspect/secret-names', deployments: 'worker.inspect/deployments', versions: 'worker.inspect/versions',
} as const;

const BINDING_TYPES: Readonly<Record<Binding['type'], readonly [type: string, idField: string | null]>> = {
  d1: ['d1', 'id'], r2: ['r2_bucket', 'bucket_name'], kv: ['kv_namespace', 'namespace_id'], queue: ['queue', 'queue_name'], 'durable-object': ['durable_object_namespace', 'namespace_id'], service: ['service', 'service'],
  secret: ['secret_text', null], ratelimit: ['ratelimit', null], 'var-digest': ['plain_text', null], ai: ['ai', null], assets: ['assets', null], 'version-metadata': ['version_metadata', null],
};
const KIND_OF: Readonly<Partial<Record<Binding['type'], Kind>>> = { d1: 'd1.database', r2: 'r2.bucket', kv: 'kv.namespace', queue: 'queue', 'durable-object': 'do.namespace', service: 'worker.deployment' };
const RULE_KEYS: ReadonlySet<string> = new Set(['id', 'ref', 'version', 'last_updated', 'action', 'expression', 'enabled', 'description', 'categories']);
/** A neighbour is only read, so these may be there. What they do is taken into account. */
const NEIGHBOUR_KEYS: ReadonlySet<string> = new Set([...RULE_KEYS, 'action_parameters', 'logging']);
const ROUTE_KEYS: ReadonlySet<string> = new Set(['id', 'pattern', 'script']);
const POLICY_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'decision', 'include', 'exclude', 'require', 'session_duration', 'reusable', 'app_count', 'created_at', 'updated_at']);
const SETTING_KEYS: ReadonlySet<string> = new Set(['bindings', 'compatibility_date', 'compatibility_flags', 'observability', 'usage_model', 'tags', 'logpush']);

/** Why a change that the planner's schema allows has no recipe here. Codes only. */
export function variantProblems(kind: Kind, action: Action, before: Value | null, after: Value | null): string[] {
  // A new route joins a Worker to a public name. That becomes a packet for a person, never a call.
  if (isEdgeKind(kind) && !KINDS[kind].operations[action] && KINDS[kind].review.includes(action) && after !== null) return [];
  if (!isEdgeKind(kind) || !KINDS[kind].operations[action] || after === null) return ['VARIANT_UNAVAILABLE'];
  switch (kind) {
    // Another name is another record: the old one would disappear without a plan that says so.
    case 'dns.record': return before && before['name'] !== after['name'] ? ['NAME_FIXED'] : [];
    case 'worker.route': return before && hostOf(String(before['pattern'])) !== hostOf(String(after['pattern'])) ? ['NEW_DOMAIN'] : [];
    case 'waf.rule': return after['action'] === 'skip' && before?.['action'] !== 'skip' ? ['VARIANT_UNAVAILABLE'] : conditionProblems(after['match'], after['conditions'] as readonly Condition[]);
    // Which apps use a policy is a setting of the app, and who is an administrator is attested.
    case 'access.policy': return before && (digestJson(before['appRefs']) !== digestJson(after['appRefs']) || before['administrative'] !== after['administrative']) ? ['APPS_FIXED'] : [];
    case 'worker.settings': {
      const old = (before?.['bindings'] ?? []) as readonly Binding[];
      return (after['bindings'] as readonly Binding[]).some((b) => { const o = old.find((x) => x.name === b.name); return !(o && o.type === b.type && o.ref === b.ref) && !WRITABLE.has(b.type); }) ? ['BINDING_UNAVAILABLE'] : [];
    }
    default: return [];
  }
}

/** Everything around a target that a change could touch. */
export type EdgeContext =
  | ({ readonly kind: 'dns.record' } & DnsContext)
  | { readonly kind: 'worker.route'; readonly others: readonly RouteFact[]; readonly target: WorkerFact }
  | { readonly kind: 'zone.setting'; readonly other: string | null }
  | { readonly kind: 'waf.rule'; readonly others: readonly RuleFact[] | null; readonly samples: readonly Sample[] }
  | { readonly kind: 'access.policy'; readonly apps: readonly AppFact[]; readonly visitors: readonly Visitor[] }
  | { readonly kind: 'worker.settings' | 'worker.secret'; readonly live: LiveFact };

interface Seen { readonly value: Value | null; readonly unknown: readonly string[]; readonly complete?: boolean; readonly raw?: JsonObject }
const PUT_TTL = (v: unknown): number => (v === 'auto' ? 1 : Number(v));
const minutes = (text: unknown): number => { const m = /^(\d{1,5})(m|h)$/.exec(String(text)); return m ? Number(m[1]) * (m[2] === 'h' ? 60 : 1) : 0; };

export class EdgeAdapter implements Provider, Observer {
  readonly #p: EdgePorts;
  readonly #wire: Wire;
  constructor(ports: EdgePorts) { this.#p = ports; this.#wire = new Wire(ports); }

  async #entry(ref: string, kind?: Kind): Promise<EdgeEntry> {
    const e = await this.#p.directory.find(ref);
    if (!e || e.ref !== ref || (kind !== undefined && e.kind !== kind)) throw new Refused('unknown handle');
    return e;
  }
  #zone(e: EdgeEntry): { ref: string; name: string; path: string } {
    if (!e.zone) throw new Refused('no zone');
    return { ref: e.zone.ref, name: e.zone.name, path: `/zones/${segment(e.zone.id)}` };
  }
  #account(e: EdgeEntry): string { return `/accounts/${segment(e.accountId)}`; }
  #script(e: EdgeEntry): string { return `${this.#account(e)}/workers/scripts/${segment(e.script ?? '')}`; }
  #ruleset(e: EdgeEntry): string { return `${this.#zone(e).path}/rulesets/${segment(e.rulesetId ?? '')}`; }
  /** Written into a new record or rule, so that it can be recognized without guessing by its name. */
  marker(targetRef: string): string { return `sceno-${digestJson({ made: targetRef }).slice(0, 32)}`; }

  // --- reads ---
  async #records(e: EdgeEntry, query: Record<string, string>): Promise<JsonObject[]> {
    const got = asArray(await this.#wire.call(e.credentialRef, READS.dns, 'GET', `${this.#zone(e).path}/dns_records`, { query: { ...query, per_page: 100 } })).map(asObject);
    if (got.length >= 100) throw new Error('too many records to be sure');
    return got;
  }
  async #record(e: EdgeEntry): Promise<JsonObject | null> {
    if (e.id !== null) return this.#wire.find(e.credentialRef, READS.dns, `${this.#zone(e).path}/dns_records/${segment(e.id)}`);
    const made = await this.#records(e, { 'comment.exact': this.marker(e.ref) });
    if (made.length > 1) throw new Error('two records with one mark');
    return made[0] ?? null;
  }
  async #rules(e: EdgeEntry): Promise<JsonObject[]> { return asArray(asObject(await this.#wire.call(e.credentialRef, READS.ruleset, 'GET', this.#ruleset(e)))['rules'] ?? []).map(asObject); }
  #isRule(e: EdgeEntry, r: JsonObject): boolean { return e.id !== null ? r['id'] === e.id : r['ref'] === this.marker(e.ref); }
  async #routes(e: EdgeEntry): Promise<(RouteFact & { id: string })[]> {
    const zone = this.#zone(e);
    const all = await this.#wire.all(e.credentialRef, READS.routes, `${zone.path}/workers/routes`);
    return Promise.all(all.map(async (r) => ({ id: asText(r['id']), ref: await this.#p.directory.known('worker.route', zone.ref, asText(r['id'])), pattern: asText(r['pattern']), worker: typeof r['script'] === 'string' && r['script'] ? r['script'] : null })));
  }
  async #selectors(e: EdgeEntry, list: unknown): Promise<Selector[] | null> {
    const out: Selector[] = [];
    for (const s of asArray(list ?? []).map(asObject)) {
      const [type = '', more] = Object.keys(s);
      if (more !== undefined || !isPlainObject(s[type])) return null;
      const field = { everyone: '', any_valid_service_token: '', group: 'id', login_method: 'id', service_token: 'token_id' }[type];
      const body = s[type];
      if (field === undefined || Object.keys(body).join() !== field) return null;
      if (!field) { out.push({ type, ref: null }); continue; }
      const ref = await this.#p.directory.known('access.group', e.scopeRef, `${type}:${asText(body[field])}`);
      if (ref === null) return null;
      out.push({ type, ref });
    }
    return out;
  }
  async #policyFact(e: EdgeEntry, r: JsonObject): Promise<PolicyFact | null> {
    const [include, exclude, needed] = [await this.#selectors(e, r['include']), await this.#selectors(e, r['exclude']), await this.#selectors(e, r['require'])];
    if (!include || !exclude || !needed || !['allow', 'deny', 'non_identity', 'bypass'].includes(String(r['decision']))) return null;
    return { ref: await this.#p.directory.known('access.policy', e.scopeRef, asText(r['id'])), decision: String(r['decision']), include, exclude, require: needed };
  }
  /** The apps that use this policy, each with all of its policies in order. */
  async #apps(e: EdgeEntry): Promise<AppFact[]> {
    const out: AppFact[] = [];
    for (const a of await this.#wire.all(e.credentialRef, READS.apps, `${this.#account(e)}/access/apps`)) {
      const list = asArray(a['policies'] ?? []).map(asObject);
      const order = list.map((p) => p['precedence']);
      if (!list.some((p) => p['id'] === e.id)) continue;
      const ref = await this.#p.directory.known('access.app', e.scopeRef, asText(a['id']));
      const policies = await Promise.all([...list].sort((x, y) => Number(x['precedence']) - Number(y['precedence'])).map((p) => this.#policyFact(e, p)));
      out.push({ ref, administrative: (a['tags'] as readonly unknown[] | undefined)?.includes('administrative') === true, // Without a clear order nobody can say which policy decides.
        policies: policies.every((p) => p !== null) && order.every((n) => Number.isInteger(n)) && new Set(order).size === order.length ? policies : null });
    }
    return out;
  }
  async #live(e: EdgeEntry): Promise<LiveFact> {
    const d = asArray(asObject(await this.#wire.call(e.credentialRef, READS.deployments, 'GET', `${this.#script(e)}/deployments`))['deployments']).map(asObject)[0];
    const v = asArray(asObject(await this.#wire.call(e.credentialRef, READS.versions, 'GET', `${this.#script(e)}/versions`, { query: { page: 1, per_page: 1 } }))['items']).map(asObject)[0];
    const serving = d ? asArray(d['versions']).map(asObject) : [];
    const settings = asObject(await this.#wire.call(e.credentialRef, READS.settings, 'GET', `${this.#script(e)}/settings`));
    return { versions: digestJson(serving.map((s) => ({ id: s['version_id'] ?? null, share: s['percentage'] ?? null }))), moreLogging: isPlainObject(settings['observability']) && Object.keys(settings['observability']).some((k) => k !== 'enabled'), serving: serving.length, newestServes: v !== undefined && serving.some((s) => s['version_id'] === v['id']) };
  }

  async #seen(e: EdgeEntry): Promise<Seen> {
    const unknown: string[] = [];
    const absent: Seen = { value: null, unknown: [] };
    switch (e.kind) {
      case 'dns.record': {
        const r = await this.#record(e);
        if (!r) return absent;
        const [zone, type] = [this.#zone(e), String(r['type'])];
        if (r['zone_id'] !== undefined && r['zone_id'] !== e.zone?.id) throw new Error('a record of another zone');
        const text = type === 'TXT' ? await this.#p.texts.refOf(asText(r['content'])) : null;
        if (!['A', 'AAAA', 'CNAME', 'MX', 'TXT'].includes(type)) return { value: null, unknown: ['/type'], complete: false };
        if (type === 'TXT' && text === null) unknown.push('/textRef');
        if (isPlainObject(r['settings']) && Object.keys(r['settings']).length) unknown.push('/settings');
        return { value: { zoneRef: zone.ref, name: asText(r['name']).toLowerCase(), type, content: type === 'TXT' ? null : asText(r['content']).toLowerCase(), textRef: text ?? (type === 'TXT' ? e.ref : null), priority: type === 'MX' ? Number(r['priority'] ?? 0) : null, proxied: r['proxied'] === true, ttlSeconds: r['ttl'] === 1 ? 'auto' : Number(r['ttl']) }, unknown };
      }
      case 'worker.route': {
        if (e.id === null) return absent;
        const r = await this.#wire.find(e.credentialRef, READS.routes, `${this.#zone(e).path}/workers/routes/${segment(e.id ?? '')}`);
        if (!r) return absent;
        // A PUT replaces the whole route, so whatever is not understood would be lost. False is what a route without it has.
        if (Object.entries(r).some(([k, v]) => !ROUTE_KEYS.has(k) && !(k === 'request_limit_fail_open' && v === false))) unknown.push('/other');
        return { value: { zoneRef: this.#zone(e).ref, pattern: asText(r['pattern']), worker: typeof r['script'] === 'string' && r['script'] ? r['script'] : null }, unknown };
      }
      case 'zone.setting': {
        const r = await this.#wire.find(e.credentialRef, READS.setting, `${this.#zone(e).path}/settings/${segment(e.id ?? '')}`);
        if (!r || r['id'] !== e.id) return absent;
        // The plan of the zone, or a setting above it, decides this one.
        if (r['editable'] === false) unknown.push('/editable');
        return { value: { zoneRef: this.#zone(e).ref, setting: e.id, value: asText(r['value']) }, unknown };
      }
      case 'waf.rule': {
        const all = await this.#rules(e);
        const at = all.findIndex((r) => this.#isRule(e, r));
        const r = all[at];
        if (!r) return absent;
        const read = readExpression(String(r['expression']));
        unknown.push(...Object.keys(r).filter((k) => !RULE_KEYS.has(k)).map(() => '/other'));
        if (!read) return { value: null, unknown: ['/conditions'], complete: false };
        return { value: { zoneRef: this.#zone(e).ref, rulesetRef: e.rulesetRef, action: asText(r['action']), enabled: r['enabled'] !== false, position: at + 1, match: read.match, conditions: read.conditions as unknown as JsonObject[] }, unknown, raw: r };
      }
      case 'access.policy': {
        const r = await this.#wire.find(e.credentialRef, READS.policy, `${this.#account(e)}/access/policies/${segment(e.id ?? '')}`);
        if (!r) return absent;
        const [fact, apps] = [await this.#policyFact(e, r), await this.#apps(e)];
        // A PUT replaces the whole policy, so whatever is not understood would be lost.
        unknown.push(...Object.keys(r).filter((k) => !POLICY_KEYS.has(k)).map(() => '/other'));
        const session = minutes(r['session_duration'] ?? '24h');
        if (!fact || !session || !apps.length || (typeof r['app_count'] === 'number' && r['app_count'] !== apps.length) || apps.some((a) => a.ref === null)) return { value: null, unknown: ['/rules'], complete: false };
        return { value: { name: asText(r['name']), decision: fact.decision, include: fact.include, exclude: fact.exclude, require: fact.require, appRefs: apps.map((a) => a.ref), administrative: apps.some((a) => a.administrative), sessionMinutes: session }, unknown };
      }
      case 'worker.settings': {
        const r = await this.#wire.find(e.credentialRef, READS.settings, `${this.#script(e)}/settings`);
        if (!r) return absent;
        unknown.push(...Object.keys(r).filter((k) => !SETTING_KEYS.has(k)).map(() => '/other'));
        const bindings = await Promise.all(asArray(r['bindings']).map(asObject).map((b) => this.#binding(e, b, unknown)));
        return { value: { worker: e.script, compatibilityDate: asText(r['compatibility_date']), compatibilityFlags: asArray(r['compatibility_flags'] ?? []).map(asText), bindings, observability: isPlainObject(r['observability']) ? r['observability']['enabled'] === true : false }, unknown: [...new Set(unknown)], raw: r };
      }
      case 'worker.secret': {
        const names = asArray(await this.#wire.call(e.credentialRef, READS.secrets, 'GET', `${this.#script(e)}/secrets`)).map((s) => asObject(s)['name']);
        if (!names.includes(e.alias)) return absent;
        const known = await this.#p.secrets.get(e.ref);
        // A write was sent and nobody knows whether it landed. Cloudflare cannot tell either.
        if (!known || await this.#p.secrets.begun(e.ref)) return { value: null, unknown: [], complete: false };
        return { value: { worker: e.script, binding: e.alias, ...known }, unknown };
      }
    }
  }
  #setting(value: unknown): string {
    if (this.#p.settingSalt.length < 16) throw new Error('no salt for settings');
    return refFor('setting', { salt: this.#p.settingSalt, value });
  }
  async #binding(e: EdgeEntry, o: JsonObject, unknown: string[]): Promise<JsonObject> {
    const name = typeof o['name'] === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(o['name']) ? o['name'] : 'UNREADABLE';
    const type = (Object.keys(BINDING_TYPES) as Binding['type'][]).find((t) => BINDING_TYPES[t][0] === o['type']);
    if (!type || name === 'UNREADABLE') { unknown.push(`/bindings/${name}`); return { name, type: 'ai', ref: null }; }
    const field = BINDING_TYPES[type][1];
    const extra = { 'durable-object': ['class_name'], ratelimit: ['namespace_id', 'simple'], 'var-digest': ['text'] }[type as string] ?? [];
    if (Object.keys(o).some((k) => !['name', 'type', field, ...extra].includes(k))) unknown.push(`/bindings/${name}`);
    let ref: string | null = null;
    if (field) ref = await this.#p.directory.known(KIND_OF[type] as Kind, e.scopeRef, asText(o[field]));
    else if (type === 'secret') ref = await this.#p.directory.known('secret', e.script ?? '', name);
    else if (type === 'var-digest') ref = this.#setting(String(o['text'] ?? ''));
    else if (type === 'ratelimit') ref = this.#setting({ namespace_id: o['namespace_id'] ?? null, simple: o['simple'] ?? null });
    if (ref === null && (field || type === 'secret')) unknown.push(`/bindings/${name}/ref`);
    return { name, type, ref };
  }

  async read(targetRef: string, kind: Kind): Promise<Snapshot> {
    const e = await this.#entry(targetRef, kind);
    let seen = await this.#seen(e);
    // Text that does not fit the schema could be anything, so none of it is kept.
    if (seen.value && valueProblems(kind, seen.value).some((p) => !/^\/: [A-Z]/.test(p))) seen = { value: null, unknown: [], complete: false };
    const complete = seen.complete !== false;
    const body = {
      targetRef, kind, environment: e.environment, scopeRef: e.scopeRef, alias: e.alias, state: !complete ? 'inaccessible' : seen.value ? 'present' : 'absent', aliasTaken: false, complete, value: seen.value, digest: stateDigest(kind, seen.value),
      observedAt: iso(this.#p.clock.now()), isolated: e.isolated, unknownFields: [...new Set(seen.unknown)], dependents: [],
    } as const;
    return { ref: refFor('snap', body), ...body };
  }

  /** What is around the target now, without the target itself. */
  async context(targetRef: string, after: Value): Promise<EdgeContext> {
    const e = await this.#entry(targetRef);
    const known = this.#p.directory;
    switch (e.kind) {
      case 'dns.record': {
        const [zone, name] = [this.#zone(e), String(after['name']).toLowerCase()];
        if (!inZone(name, zone.name)) return { kind: e.kind, zone: zone.name, records: [], routes: [] };
        const own = await this.#record(e);
        const queries: Record<string, string>[] = [...new Set([name, ...parentsIn(name, zone.name), ...wildcardsOver(name, zone.name)])].map((n) => ({ 'name.exact': n }));
        if (typeof after['content'] === 'string' && after['type'] !== 'MX') queries.push({ 'content.exact': after['content'] });
        const all = (await Promise.all(queries.map((q) => this.#records(e, q)))).flat();
        const records = [...new Map(all.map((r) => [asText(r['id']), r])).entries()].filter(([id]) => id !== own?.['id']).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r);
        return {
          kind: e.kind, zone: zone.name, routes: (await this.#routes(e)).map(({ id: _id, ...r }) => r),
          // The content of other TXT records stays out: it can be a token.
          records: await Promise.all(records.map(async (r) => ({ ref: await known.known('dns.record', zone.ref, asText(r['id'])), name: asText(r['name']).toLowerCase(), type: String(r['type']), content: r['type'] === 'TXT' ? null : asText(r['content']).toLowerCase(), proxied: r['proxied'] === true, ttlSeconds: r['ttl'] === 1 || r['proxied'] === true ? 300 : Number(r['ttl']) }))),
        };
      }
      case 'worker.route': {
        const worker = after['worker'] === null ? null : await known.worker(e.accountId, String(after['worker']));
        return { kind: e.kind, target: after['worker'] !== null && !worker ? 'unknown' : worker && worker.environment !== e.environment ? 'other-environment' : 'known', others: (await this.#routes(e)).filter((r) => r.id !== e.id).map(({ id: _id, ...r }) => r) };
      }
      case 'zone.setting': {
        const pair = TLS_PAIR[String(e.id)];
        const r = pair === undefined ? null : await this.#wire.find(e.credentialRef, READS.setting, `${this.#zone(e).path}/settings/${pair}`);
        return { kind: e.kind, other: typeof r?.['value'] === 'string' ? r['value'] : null };
      }
      case 'waf.rule': {
        const others: (RuleFact | null)[] = await Promise.all((await this.#rules(e)).filter((r) => !this.#isRule(e, r)).map(async (r) => {
          const read = readExpression(String(r['expression']));
          const skips = isPlainObject(r['action_parameters']) ? r['action_parameters'] : {};
          // An exception can pass over the rest of these rules, or only over other products.
          const action = r['action'] === 'skip' && skips['ruleset'] !== 'current' && skips['phase'] !== 'current' ? 'skip-other' : asText(r['action']);
          if (!read || !RULE_ACTIONS.has(action) || Object.keys(r).some((k) => !NEIGHBOUR_KEYS.has(k))) return null;
          return { ref: await known.known('waf.rule', e.rulesetRef ?? '', asText(r['id'])), action, enabled: r['enabled'] !== false, ...read };
        }));
        return { kind: e.kind, others: others.every((r) => r !== null) ? others : null, samples: await known.samples(targetRef) };
      }
      case 'access.policy': return { kind: e.kind, apps: await this.#apps(e), visitors: await known.visitors(targetRef) };
      case 'worker.settings': case 'worker.secret': return { kind: e.kind, live: await this.#live(e) };
    }
  }

  // --- the one write ---
  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    let secret: EdgeEntry | null = null;
    const r = await this.#wire.write(q, async () => {
      if (this.#p.execution !== 'simulator') throw new Refused('there is no live execution');
      const e = await this.#entry(q.targetRef);
      const action = (Object.keys(KINDS[e.kind].operations) as Action[]).find((a) => KINDS[e.kind].operations[a]?.id === q.operationId);
      if (!action || q.value === null || q.environment !== e.environment) throw new Refused('not a recipe of this adapter');
      const seen = await this.#seen(e);
      if (seen.unknown.length) throw new Refused('something here is not understood');
      if (seen.complete === false || (action === 'create') !== (seen.value === null)) throw new Refused('not the approved state');
      if (variantProblems(e.kind, action, seen.value, q.value).length) throw new Refused('no recipe for this change');
      const call = await this.#call(e, action, normalize(e.kind, q.value), seen);
      if (e.kind === 'worker.secret') { await this.#p.secrets.begin(e.ref); secret = e; }
      return { ...call, credentialRef: e.credentialRef };
    }, async () => {
      if (!secret || !q.value) return null;
      await this.#p.secrets.put(secret.ref, { secretRef: String(q.value['secretRef']), secretVersion: Number(q.value['secretVersion']) });
      await this.#p.secrets.end(secret.ref);
      return null;
    });
    // Cloudflare said no, or nothing left. The old version is still the one in use.
    if (secret !== null && r.kind !== 'accepted') await this.#p.secrets.end(q.targetRef);
    return r;
  }

  async #call(e: EdgeEntry, action: Action, v: Value, seen: Seen): Promise<Pick<ApiRequest, 'method' | 'path' | 'body'>> {
    const method = KINDS[e.kind].operations[action]?.method as ApiRequest['method'];
    if (v['zoneRef'] !== undefined && v['zoneRef'] !== e.zone?.ref) throw new Refused('another zone');
    switch (e.kind) {
      case 'dns.record': {
        const zone = this.#zone(e);
        if (!inZone(String(v['name']), zone.name) || (action === 'create' && v['name'] !== e.alias)) throw new Refused('another name');
        const content = v['type'] === 'TXT' ? await this.#p.texts.text(String(v['textRef'])) : v['content'];
        if (typeof content !== 'string') throw new Refused('unknown text');
        const body = { type: v['type'], name: v['name'], content, ttl: PUT_TTL(v['ttlSeconds']), proxied: v['proxied'], ...(v['priority'] === null ? {} : { priority: v['priority'] }) } as JsonObject;
        return action === 'create' ? { method, path: `${zone.path}/dns_records`, body: { ...body, comment: this.marker(e.ref) } } : { method, path: `${zone.path}/dns_records/${segment(asText((await this.#record(e))?.['id']))}`, body };
      }
      case 'worker.route': return { method, path: `${this.#zone(e).path}/workers/routes/${segment(e.id ?? '')}`, body: { pattern: v['pattern'], ...(v['worker'] === null ? {} : { script: v['worker'] }) } as JsonObject };
      case 'zone.setting':
        if (v['setting'] !== e.id) throw new Refused('another setting');
        return { method, path: `${this.#zone(e).path}/settings/${segment(e.id ?? '')}`, body: { value: v['value'] } as JsonObject };
      case 'waf.rule': {
        if (v['rulesetRef'] !== e.rulesetRef) throw new Refused('another ruleset');
        // Cloudflare takes the whole rule. What this code does not model is sent back as it was read.
        const { description, ref } = seen.raw ?? {};
        const body = { action: v['action'], expression: expressionOf(v['match'], v['conditions'] as readonly Condition[]), enabled: v['enabled'], position: { index: v['position'] }, ...(description === undefined ? {} : { description }), ref: action === 'create' ? this.marker(e.ref) : ref ?? asText(seen.raw?.['id']) } as JsonObject;
        return { method, path: action === 'create' ? `${this.#ruleset(e)}/rules` : `${this.#ruleset(e)}/rules/${segment(asText(seen.raw?.['id']))}`, body };
      }
      case 'access.policy': {
        const list = async (l: unknown): Promise<JsonObject[]> => Promise.all((l as readonly Selector[]).map(async (s): Promise<JsonObject> => {
          if (s.ref === null) return { [s.type]: {} };
          const [type, id] = (await this.#p.directory.idOf('access.group', s.ref) ?? '').split(':');
          if (type !== s.type || !id) throw new Refused('unknown group');
          return { [s.type]: { [s.type === 'service_token' ? 'token_id' : 'id']: id } };
        }));
        return { method, path: `${this.#account(e)}/access/policies/${segment(e.id ?? '')}`, body: { name: v['name'], decision: v['decision'], include: await list(v['include']), exclude: await list(v['exclude']), require: await list(v['require']), session_duration: `${Number(v['sessionMinutes'])}m` } as JsonObject };
      }
      case 'worker.settings': {
        if (v['worker'] !== e.script) throw new Refused('another Worker');
        const old = (seen.value?.['bindings'] ?? []) as readonly Binding[];
        const bindings = await Promise.all((v['bindings'] as readonly Binding[]).map(async (b): Promise<JsonObject> => {
          const o = old.find((x) => x.name === b.name);
          // An unchanged binding is inherited, so no secret or setting is ever read or sent.
          if (o && o.type === b.type && o.ref === b.ref) return { name: b.name, type: 'inherit' };
          const [type, field] = BINDING_TYPES[b.type];
          const id = field && b.ref !== null ? await this.#p.directory.idOf(KIND_OF[b.type] as Kind, b.ref) : null;
          if (!field || id === null) throw new Refused('unknown resource');
          return { name: b.name, type, [field]: id };
        }));
        return { method, path: `${this.#script(e)}/settings`, body: { settings: { compatibility_date: v['compatibilityDate'], compatibility_flags: v['compatibilityFlags'], bindings, observability: seen.value?.['observability'] === v['observability'] && isPlainObject(seen.raw?.['observability']) ? seen.raw['observability'] : { enabled: v['observability'] } } } as JsonObject };
      }
      case 'worker.secret': {
        if (v['worker'] !== e.script || v['binding'] !== e.alias) throw new Refused('another secret');
        // Not Cloudflare's own form. The credential broker of #90 swaps the handle for the value after this process.
        return { method, path: `${this.#script(e)}/secrets`, body: { name: e.alias, type: 'secret_text', text_from: { ref: v['secretRef'], version: v['secretVersion'] } } as JsonObject };
      }
    }
  }
}
