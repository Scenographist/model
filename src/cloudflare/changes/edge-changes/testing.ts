// A made-up Cloudflare edge: one zone with records, routes, settings and a
// ruleset, one Access policy, and one Worker. It opens no connection.
import type { ManualClock } from '../../../core/clock.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { compileCatalog } from '../../architecture/catalog/index.ts';
import { catalogueOf, iso, type Action, type ApiAnswer, type ApiRequest, type ChangeRequest, type Desired, type SendContext, type Snapshot, type Transport, type Value } from '../planner/index.ts';
import { ACTOR, MemoryLocks, PROJECT, SCOPE, World } from '../planner/testing.ts';
import { EdgeAdapter, type EdgeEntry, type EdgeKind, type EdgePorts } from './adapter.ts';
import type { Confirmation, EdgeReview, EdgeWork, Seen } from './changes.ts';
import fragment from './fragment.ts';
import { expressionOf, type Condition, type Sample, type Visitor } from './rules.ts';

export const ACCOUNT = 'ac00000000000000000000000000de01';
export const ZONE_ID = 'ze00000000000000000000000000de01';
export const RULESET_ID = 'rs00000000000000000000000000de01';
export const CREDENTIAL = 'synthetic-credential-edge';
/** Never leaves the lab. A test looks for it in everything that does. */
export const SECRET_VALUE = 'synthetic-secret-value';
export const TOKEN_TEXT = 'synthetic-verification=token';
export type LabFault = 'timeout-before' | 'timeout-after' | 'late' | 'delayed' | 'garbage-after' | { readonly status: number };

const NAMES: ReadonlySet<string> = new Set(['A', 'AAAA', 'CNAME']);

/** Counts what changes. `log` is the full list of outgoing calls. */
export class EdgeLab implements Transport {
  readonly clock: ManualClock;
  readonly log: { readonly method: string; readonly path: string; readonly query: object | null; readonly body: JsonObject | null }[] = [];
  readonly faults: { readonly fault: LabFault; readonly delayMs?: number }[] = [];
  effects = 0;
  records: JsonObject[] = [];
  routes: JsonObject[] = [];
  settings = new Map<string, JsonObject>();
  rules: JsonObject[] = [];
  policies = new Map<string, JsonObject>();
  apps: { id: string; tags: string[]; policies: string[] }[] = [];
  /** Place of a policy in its app. */
  precedence: (i: number) => number | null = (i) => i + 1;
  script: JsonObject = {};
  secrets: string[] = [];
  /** Newest first. */
  versions: string[] = ['version-0001'];
  serving: { version_id: string; percentage: number }[] = [{ version_id: 'version-0001', percentage: 100 }];
  /** Runs once, right before the next write arrives. */
  beforeWrite: (() => void) | null = null;
  #late: { at: number; run: () => void }[] = [];
  #n = 0;
  constructor(clock: ManualClock) { this.clock = clock; }

  get writes(): number { return this.log.filter((l) => l.method !== 'GET').length; }
  settle(): void { const now = this.clock.now(); for (const l of this.#late.filter((x) => x.at <= now)) l.run(); this.#late = this.#late.filter((x) => x.at > now); }
  #id(kind: string): string { return `${kind}-${String(++this.#n).padStart(6, '0')}`; }
  record(body: JsonObject): string { const id = this.#id('record'); this.records.push({ id, zone_id: ZONE_ID, ...body }); return id; }
  route(pattern: string, script: string | null): string { const id = this.#id('route'); this.routes.push({ id, pattern, ...(script ? { script } : {}), request_limit_fail_open: false }); return id; }
  rule(action: string, match: string, conditions: readonly Condition[], more: JsonObject = {}): string { const id = this.#id('rule'); this.rules.push({ id, ref: id, version: '1', action, expression: expressionOf(match, conditions), enabled: true, description: 'made by hand', ...more }); return id; }

  async send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    this.log.push({ method: q.method, path: q.path, query: q.query ?? null, body: q.body ?? null });
    this.settle();
    const silent = (): Promise<never> => { queueMicrotask(() => this.clock.advance(context.timeoutMs ?? 5_000)); return new Promise(() => { /* no answer */ }); };
    if (context.credential.secret !== CREDENTIAL) return this.#reply(403, null);
    if (q.method === 'GET') return this.#get(q);
    const hook = this.beforeWrite;
    this.beforeWrite = null;
    hook?.();
    const { fault = null, delayMs = 30_000 } = this.faults.shift() ?? {};
    if (isPlainObject(fault)) return this.#reply(fault.status, null);
    if (fault === 'timeout-before') return silent();
    if (fault === 'late') { this.#late.push({ at: this.clock.now() + delayMs, run: () => { this.#write(q); } }); return silent(); }
    let answer: ApiAnswer;
    if (fault === 'delayed') { this.#late.push({ at: this.clock.now() + delayMs, run: () => { this.#write(q); } }); answer = this.#reply(200, {}); } else answer = this.#write(q);
    if (fault === 'timeout-after') return silent();
    return fault === 'garbage-after' ? { status: 200, headers: {}, body: `<html>${SECRET_VALUE}</html>` } : answer;
  }
  #reply(status: number, result: unknown): ApiAnswer {
    return { status, headers: {}, body: JSON.stringify({ success: status < 300, errors: status < 300 ? [] : [{ code: 1, message: `refused for ${CREDENTIAL} and ${SECRET_VALUE}` }], messages: [], result }) };
  }
  #policy(id: string): JsonObject | null { const p = this.policies.get(id); return p ? { id, app_count: this.apps.filter((a) => a.policies.includes(id)).length, ...p } : null; }

  #get(q: ApiRequest): ApiAnswer {
    const zone = q.path.startsWith(`/zones/${ZONE_ID}/`) ? q.path.slice(`/zones/${ZONE_ID}/`.length).split('/') : null;
    const account = q.path.startsWith(`/accounts/${ACCOUNT}/`) ? q.path.slice(`/accounts/${ACCOUNT}/`.length).split('/') : null;
    const one = (r: unknown): ApiAnswer => (r ? this.#reply(200, r) : this.#reply(404, null));
    if (zone?.[0] === 'dns_records') {
      if (zone[1]) return one(this.records.find((r) => r['id'] === zone[1]));
      const [name, comment, content] = [q.query?.['name.exact'], q.query?.['comment.exact'], q.query?.['content.exact']];
      return this.#reply(200, this.records.filter((r) => (name === undefined || r['name'] === name) && (comment === undefined || r['comment'] === comment) && (content === undefined || r['content'] === content)));
    }
    if (zone?.[0] === 'workers') return zone[2] ? one(this.routes.find((r) => r['id'] === zone[2])) : this.#reply(200, this.routes);
    if (zone?.[0] === 'settings') return one(this.settings.get(zone[1] ?? ''));
    if (zone?.[0] === 'rulesets') return zone[1] === RULESET_ID ? this.#reply(200, { id: RULESET_ID, rules: this.rules }) : this.#reply(404, null);
    if (account?.[0] === 'access' && account[1] === 'policies') return one(this.#policy(account[2] ?? ''));
    if (account?.[0] === 'access') return this.#reply(200, this.apps.map((a) => ({ id: a.id, tags: a.tags, policies: a.policies.map((p, i) => ({ ...this.#policy(p), precedence: this.precedence(i) })) })));
    if (account?.[1] === 'scripts' && account[2] === 'dev-lab') {
      if (account[3] === 'settings') return this.#reply(200, this.script);
      if (account[3] === 'secrets') return this.#reply(200, this.secrets.map((name) => ({ name, type: 'secret_text' })));
      if (account[3] === 'deployments') return this.#reply(200, { deployments: [{ versions: this.serving }] });
      if (account[3] === 'versions') return this.#reply(200, { items: this.versions.slice(0, 1).map((id) => ({ id })) });
    }
    return this.#reply(404, null);
  }
  /** An edit outside a deployment makes a version from the newest one, and it serves at once. */
  #newVersion(): void { const id = `version-${String(this.versions.length + 1).padStart(4, '0')}`; this.versions.unshift(id); this.serving = [{ version_id: id, percentage: 100 }]; }

  #write(q: ApiRequest): ApiAnswer {
    const body = q.body ?? {};
    const parts = q.path.split('/').slice(3);
    const at = parts[parts.length - 1];
    const done = (r: unknown): ApiAnswer => { this.effects += 1; return this.#reply(200, r); };
    if (parts[0] === 'dns_records') {
      const old = this.records.find((r) => r['id'] === at);
      if (q.method === 'PATCH' && !old) return this.#reply(404, null);
      const next: JsonObject = { ...old, zone_id: ZONE_ID, ...body };
      const same = this.records.filter((r) => r !== old && r['name'] === next['name']);
      if (NAMES.has(String(next['type'])) && same.some((r) => NAMES.has(String(r['type'])) && [r['type'], next['type']].includes('CNAME'))) return this.#reply(400, null);
      if (old) this.records[this.records.indexOf(old)] = next; else this.records.push({ id: this.#id('record'), ...next });
      return done(next);
    }
    if (parts[0] === 'workers' && parts[1] === 'routes') {
      const old = this.routes.find((r) => r['id'] === at);
      if (!old) return this.#reply(404, null);
      if (this.routes.some((r) => r !== old && r['pattern'] === body['pattern'])) return this.#reply(409, null);
      this.routes[this.routes.indexOf(old)] = { id: at ?? '', request_limit_fail_open: false, ...body };
      return done(body);
    }
    if (parts[0] === 'settings') { const old = this.settings.get(at ?? ''); if (!old || old['editable'] === false) return this.#reply(403, null); this.settings.set(at ?? '', { ...old, ...body }); return done(body); }
    if (parts[0] === 'rulesets') {
      const old = this.rules.findIndex((r) => r['id'] === at);
      if (q.method === 'PATCH' && old < 0) return this.#reply(404, null);
      const { position, ...rest } = body;
      const index = isPlainObject(position) ? Number(position['index']) : this.rules.length + 1;
      // A rule is replaced as a whole. What the call leaves out is gone.
      const next = { id: old < 0 ? this.#id('rule') : at ?? '', version: '2', ...rest };
      if (old >= 0) this.rules.splice(old, 1);
      this.rules.splice(index - 1, 0, next);
      return done({ id: RULESET_ID, rules: this.rules });
    }
    if (parts[0] === 'access') { const old = this.policies.get(at ?? ''); if (!old) return this.#reply(404, null); this.policies.set(at ?? '', { ...body, reusable: true }); return done(body); }
    if (at === 'settings') {
      const s = body['settings'] as JsonObject;
      const old = this.script['bindings'] as readonly JsonObject[];
      const bindings = (s['bindings'] as readonly JsonObject[]).map((b) => (b['type'] === 'inherit' ? old.find((o) => o['name'] === b['name']) ?? null : b));
      if (bindings.includes(null)) return this.#reply(400, null);
      this.script = { ...this.script, ...s, bindings: bindings as JsonObject[] };
      this.#newVersion();
      return done(this.script);
    }
    if (at === 'secrets') { if (!this.secrets.includes(String(body['name']))) this.secrets.push(String(body['name'])); this.#newVersion(); return done({ name: body['name'], type: 'secret_text' }); }
    return this.#reply(404, null);
  }
}

export const REFS = {
  zone: 'ref_zone-lab-example01', record: 'ref_dns-lab-app-000001', newRecord: 'ref_dns-lab-new-000001', text: 'ref_dns-lab-text-00001', route: 'ref_route-lab-api-0001', wide: 'ref_route-lab-all-0001', newRoute: 'ref_route-lab-new-0001',
  tls: 'ref_tls-lab-minimum001', ssl: 'ref_tls-lab-mode-00001', ruleset: 'ref_ruleset-lab-000001', rule: 'ref_rule-lab-paths-0001', skip: 'ref_rule-lab-office-001', newRule: 'ref_rule-lab-new-00001', policy: 'ref_policy-lab-admin01',
  adminApp: 'ref_app-lab-admin-00001', otherPolicy: 'ref_policy-lab-other01', settings: 'ref_worker-lab-setting1', secret: 'ref_secret-lab-mail-001', admins: 'ref_group-lab-admins01', staff: 'ref_group-lab-staff-001', robots: 'ref_token-lab-robots01',
  db: 'ref_dev-lab-d1-000001', otherDb: 'ref_dev-lab-d1-000002', bucket: 'ref_dev-lab-r2-000001', stored: 'ref_stored-mail-key-01', otherStored: 'ref_stored-mail-key-02', words: 'ref_text-lab-verify-01', newWords: 'ref_text-lab-verify-02',
} as const;
const OFFICE: Condition = { field: 'ip.src', operator: 'in', values: ['192.0.2.0/24'] };
const ADMIN_PATH: Condition = { field: 'http.request.uri.path', operator: 'prefix', values: ['/admin'] };

/** One development zone and Worker, with everything around them that a change can break. */
export class EdgeWorld {
  readonly world = new World();
  readonly clock = this.world.clock;
  readonly lab = new EdgeLab(this.clock);
  readonly entries = new Map<string, EdgeEntry>();
  /** `kind|boundary|identifier` and the handle it has. */
  readonly names = new Map<string, string>();
  readonly texts = new Map<string, string>([[REFS.words, TOKEN_TEXT], [REFS.newWords, `${TOKEN_TEXT}-2`]]);
  readonly secretNow = new Map<string, { secretRef: string; secretVersion: number }>([[REFS.secret, { secretRef: REFS.stored, secretVersion: 3 }]]);
  readonly secretOpen = new Set<string>();
  readonly vault = new Set([`${REFS.stored}@2`, `${REFS.stored}@3`, `${REFS.stored}@4`, `${REFS.otherStored}@1`]);
  readonly workers = new Map<string, { ref: string; environment: 'development' | 'preview' | 'production' }>([['dev-lab', { ref: 'ref_worker-lab-api-0001', environment: 'development' }], ['dev-lab-pages', { ref: 'ref_worker-lab-page-001', environment: 'development' }], ['live', { ref: 'ref_worker-live-000001', environment: 'production' }]]);
  readonly reviews = new Map<string, EdgeReview>();
  readonly landed = new Map<string, string>();
  readonly confirmations = new Map<string, Confirmation>();
  readonly locks = new MemoryLocks();
  visitors: Visitor[] = [
    { ref: 'ref_visitor-admin-0001', admin: true, service: false, holds: [REFS.admins, REFS.staff] }, { ref: 'ref_visitor-staff-0001', admin: false, service: false, holds: [REFS.staff] },
    { ref: 'ref_visitor-robot-0001', admin: false, service: true, holds: [REFS.robots] }, { ref: 'ref_visitor-nobody-001', admin: false, service: false, holds: [] },
  ];
  samples: Sample[] = [
    { ref: 'ref_sample-home-page01', expect: 'pass', request: { 'ip.src': '198.51.100.7', 'ip.src.country': 'DE', 'http.request.method': 'GET', 'http.host': 'app.lab.example', 'http.request.uri.path': '/', 'cf.threat_score': '0' } },
    { ref: 'ref_sample-office-0001', expect: 'pass', request: { 'ip.src': '192.0.2.9', 'ip.src.country': 'DE', 'http.request.method': 'GET', 'http.host': 'app.lab.example', 'http.request.uri.path': '/admin', 'cf.threat_score': '0' } },
    { ref: 'ref_sample-attacker-01', expect: 'stopped', request: { 'ip.src': '203.0.113.5', 'ip.src.country': 'XX', 'http.request.method': 'GET', 'http.host': 'app.lab.example', 'http.request.uri.path': '/admin', 'cf.threat_score': '80' } },
  ];
  /** What resolvers answer with. By default they follow the lab after `lagMs`. */
  seen: Seen[] | null = null;
  lagMs = 0;
  readonly ports: EdgePorts;
  readonly adapter: EdgeAdapter;
  readonly ctx: EdgeWork;

  constructor(settingSalt = 'synthetic-salt-of-this-test') {
    const zone = { ref: REFS.zone, id: ZONE_ID, name: 'lab.example' };
    const { lab } = this;
    const add = (ref: string, kind: EdgeKind, alias: string, id: string | null, permission: string, more: Partial<EdgeEntry> = {}): void => {
      const e: EdgeEntry = { ref, kind, alias, environment: 'development', scopeRef: SCOPE, accountId: ACCOUNT, isolated: true, zone, id, rulesetRef: null, rulesetId: null, script: null, credentialRef: 'ref_credential-edge-0001', scopes: [], ...more };
      const boundary = e.zone?.ref ?? SCOPE;
      this.entries.set(ref, { ...e, scopes: [{ permission, boundaryRef: boundary }, { permission: 'Zone Read', boundaryRef: boundary }] });
      if (id !== null) this.names.set(`${kind}|${kind === 'waf.rule' ? REFS.ruleset : boundary}|${id}`, ref);
    };
    add(REFS.record, 'dns.record', 'app.lab.example', lab.record({ type: 'A', name: 'app.lab.example', content: '192.0.2.10', ttl: 1, proxied: true }), 'DNS Write');
    add(REFS.newRecord, 'dns.record', 'new.lab.example', null, 'DNS Write');
    add(REFS.text, 'dns.record', '_verify.lab.example', lab.record({ type: 'TXT', name: '_verify.lab.example', content: TOKEN_TEXT, ttl: 600, proxied: false }), 'DNS Write');
    add(REFS.route, 'worker.route', 'app.lab.example/api/*', lab.route('app.lab.example/api/*', 'dev-lab'), 'Workers Routes Write');
    add(REFS.wide, 'worker.route', 'app.lab.example/*', lab.route('app.lab.example/*', 'dev-lab-pages'), 'Workers Routes Write');
    add(REFS.newRoute, 'worker.route', 'new.lab.example/*', null, 'Workers Routes Write');
    lab.settings.set('min_tls_version', { id: 'min_tls_version', value: '1.2', editable: true });
    lab.settings.set('tls_1_3', { id: 'tls_1_3', value: 'on', editable: true });
    lab.settings.set('ssl', { id: 'ssl', value: 'full', editable: true });
    add(REFS.tls, 'zone.setting', 'min_tls_version', 'min_tls_version', 'Zone Settings Write');
    add(REFS.ssl, 'zone.setting', 'ssl', 'ssl', 'Zone Settings Write');
    const ruleset = { rulesetRef: REFS.ruleset, rulesetId: RULESET_ID };
    add(REFS.skip, 'waf.rule', 'office', lab.rule('skip', 'all', [OFFICE], { action_parameters: { ruleset: 'current' }, logging: { enabled: true } }), 'Zone WAF Write', ruleset);
    add(REFS.rule, 'waf.rule', 'paths', lab.rule('block', 'all', [ADMIN_PATH]), 'Zone WAF Write', ruleset);
    add(REFS.newRule, 'waf.rule', 'score', null, 'Zone WAF Write', ruleset);
    lab.policies.set('policy-admin', { name: 'admins', decision: 'allow', include: [{ group: { id: 'group-admins' } }], exclude: [], require: [], session_duration: '8h', reusable: true });
    lab.policies.set('policy-other', { name: 'robots', decision: 'non_identity', include: [{ service_token: { token_id: 'token-robots' } }], exclude: [], require: [], session_duration: '1h', reusable: true });
    lab.apps.push({ id: 'app-admin', tags: ['administrative'], policies: ['policy-admin', 'policy-other'] });
    add(REFS.policy, 'access.policy', 'admins', 'policy-admin', 'Access: Apps and Policies Write', { zone: null });
    for (const [key, ref] of [
      ['access.policy|SCOPE|policy-other', REFS.otherPolicy], ['access.app|SCOPE|app-admin', REFS.adminApp], ['access.group|SCOPE|group:group-admins', REFS.admins], ['access.group|SCOPE|group:group-staff', REFS.staff], ['access.group|SCOPE|service_token:token-robots', REFS.robots],
      ['d1.database|SCOPE|db-0001', REFS.db], ['d1.database|SCOPE|db-0002', REFS.otherDb], ['r2.bucket|SCOPE|dev-lab-files', REFS.bucket], ['secret|dev-lab|MAIL_KEY', REFS.secret],
    ] as const) this.names.set(key.replace('SCOPE', SCOPE), ref);
    lab.script = {
      compatibility_date: '2026-06-01', compatibility_flags: ['nodejs_compat'], observability: { enabled: true }, bindings: [
        { name: 'DB', type: 'd1', id: 'db-0001' }, { name: 'FILES', type: 'r2_bucket', bucket_name: 'dev-lab-files' }, { name: 'MAIL_KEY', type: 'secret_text' }, { name: 'MODE', type: 'plain_text', text: SECRET_VALUE }, { name: 'ASSETS', type: 'assets' },
      ],
    };
    lab.secrets = ['MAIL_KEY'];
    add(REFS.settings, 'worker.settings', 'dev-lab', 'dev-lab', 'Workers Scripts Write', { zone: null, script: 'dev-lab' });
    add(REFS.secret, 'worker.secret', 'MAIL_KEY', 'MAIL_KEY', 'Workers Scripts Write', { zone: null, script: 'dev-lab' });

    const w = this.world;
    for (const [ref, kind, alias, value] of [[REFS.db, 'd1.database', 'dev-lab-db', { name: 'dev-lab-db' }], [REFS.otherDb, 'd1.database', 'dev-lab-db-2', { name: 'dev-lab-db-2' }], [REFS.bucket, 'r2.bucket', 'dev-lab-files', { name: 'dev-lab-files' }]] as const) w.cloud.put({ ref, kind, alias, value });
    this.ports = {
      clock: this.clock, transport: lab, requestId: '00000000-0000-4000-8000-000000000001', settingSalt, execution: 'simulator',
      credentials: { resolve: (ref) => (ref === 'ref_credential-edge-0001' ? { ref, secret: CREDENTIAL } : null) },
      directory: {
        find: async (ref) => this.entries.get(ref) ?? null, known: async (kind, boundary, id) => this.names.get(`${kind}|${boundary}|${id}`) ?? null,
        idOf: async (kind, ref) => [...this.names].find(([k, r]) => r === ref && k.startsWith(`${kind}|`))?.[0].split('|')[2] ?? null, worker: async (_a, name) => this.workers.get(name) ?? null,
        visitors: async () => this.visitors, samples: async () => this.samples,
      },
      texts: { refOf: async (text) => [...this.texts].find(([, t]) => t === text)?.[0] ?? null, text: async (ref) => this.texts.get(ref) ?? null },
      secrets: { get: async (ref) => this.secretNow.get(ref) ?? null, put: async (ref, now) => { this.secretNow.set(ref, now); }, begin: async (ref) => { this.secretOpen.add(ref); }, begun: async (ref) => this.secretOpen.has(ref), end: async (ref) => { this.secretOpen.delete(ref); } },
    };
    this.adapter = new EdgeAdapter(this.ports);
    const read = (ref: string, kind: Parameters<EdgeAdapter['read']>[1]): Promise<Snapshot> => (this.entries.has(ref) ? this.adapter.read(ref, kind) : w.cloud.read(ref));
    this.ctx = {
      clock: this.clock, ledger: w.ledger, approvals: w.approvals, catalogue: w.catalogue, policy: w.policy, prices: w.prices, desired: w.desired, evidence: w.evidence, plans: w.plans, projectRef: PROJECT, actorRef: ACTOR,
      ownership: { claims: (ref) => this.#owned(ref) }, observer: { read }, provider: this.adapter, adapter: this.adapter, directory: this.ports.directory, snapshots: w.snapshots, locks: this.locks,
      reviews: { put: async (r) => { this.reviews.set(r.planRef, structuredClone(r)); }, get: async (ref) => this.reviews.get(ref) ?? null, of: async (ref) => [...this.reviews.values()].filter((r) => r.targetRef === ref) }, confirmations: { get: async (ref) => this.confirmations.get(ref) ?? null },
      vault: { has: async (ref, version) => this.vault.has(`${ref}@${version}`) },
      landed: { first: async (ref, at) => { if (!this.landed.has(ref)) this.landed.set(ref, at); return this.landed.get(ref) ?? at; } },
      probe: { look: async () => this.seen ?? (this.clock.now() >= this.#changedAt + this.lagMs ? ['after', 'after'] : ['before', 'after']) },
    };
  }
  /** When the newest applied change was sent. */
  get #changedAt(): number { return Math.max(0, ...[...this.world.ledger.entries.values()].map((e) => (e.startedAt ? Date.parse(e.startedAt) : 0))); }
  #owned(ref: string): ReturnType<EdgeWork['ownership']['claims']> {
    const e = this.entries.get(ref);
    if (e && !this.world.cloud.resources.has(ref)) this.world.cloud.resources.set(ref, { ref, kind: e.kind, alias: e.alias, value: null, environment: e.environment, scopeRef: e.scopeRef, isolated: e.isolated, dependents: [], manager: 'api' });
    return this.world.ownership.claims(ref);
  }
  /** The real catalogue with only this issue's operations. */
  get published(): EdgeWork['catalogue'] { return catalogueOf(compileCatalog([fragment], { ungated: true })); }

  async snap(ref: string): Promise<Snapshot> { const s = await this.adapter.read(ref, (this.entries.get(ref) as EdgeEntry).kind); this.world.addSnapshot(s); return s; }
  /** What is there now, with some fields changed. */
  async value(ref: string, change: Value = {}): Promise<Value> { return { ...(await this.snap(ref)).value, ...change }; }
  async ask(action: Action, ref: string, value: Value, extra: Partial<Desired> = {}): Promise<ChangeRequest> {
    const { kind } = this.entries.get(ref) as EdgeEntry;
    const s = await this.snap(ref);
    return { action, kind, targetRef: ref, desiredRef: this.world.want(kind, value, extra), snapshotRef: s.ref, ownerRef: (await this.ctx.ownership.claims(ref)).claims[0]?.ref ?? '' };
  }
  /** One person looked at the review, accepts its effects and approves the plan. */
  approve(planRef: string, change: Partial<Confirmation> = {}): string {
    const [plan, review] = [this.world.planDocs.get(planRef), this.reviews.get(planRef)];
    if (!plan) throw new Error('plan it first');
    if (review) this.confirmations.set(planRef, { planRef, reviewRef: review.ref, codes: review.findings.map((f) => f.code), principalRef: 'ref_person-reviewer01', principalKind: 'human', at: iso(this.clock.now()), ...change });
    return this.world.approve(plan);
  }
  mark(ref: string): string { return this.adapter.marker(ref); }
}
