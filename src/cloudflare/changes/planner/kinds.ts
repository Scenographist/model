// Every resource kind a change may touch, with its desired-state schema and the
// facts the planner needs about it. A kind that is not here does not exist.
import { validate, type Schema } from '../../../core/json-schema.ts';
import type { ResourceKind } from '../../architecture/catalog/index.ts';
import { covers, diff, loses, type Change, type Keyed } from './diff.ts';
import {
  BINDING, HOST, MIGRATION, type Action, type Environment, type Manager, type Risk, type Value,
  bool, constant, date, gitSha, hex64, int, list, maxRisk, name, nullable, obj, oneOf, ref, set, str,
} from './primitives.ts';

/** One provider call, as an adapter contract. Path variables are never filled in here. */
export interface Operation {
  readonly id: string;
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Template below /client/v4. Only an adapter resolves it, from an authorized handle. */
  readonly path: string;
  /** Candidate permission group. It is not evidence of a grant. */
  readonly permission: string;
  readonly scope: 'account' | 'zone';
}

export const KIND_NAMES = [
  'access.policy', 'd1.database', 'd1.migrations', 'dns.record', 'do.namespace', 'kv.namespace', 'pages.deployment', 'queue', 'queue.consumer',
  'r2.bucket', 'waf.rule', 'worker.build', 'worker.deployment', 'worker.route', 'worker.secret', 'worker.settings', 'worker.version', 'zone.setting',
] as const;
export type Kind = (typeof KIND_NAMES)[number];

export interface KindSpec {
  /** What the catalogue of #73 calls the resource. Several kinds of change can touch one resource. */
  readonly resource: ResourceKind;
  readonly schema: Schema;
  readonly operations: Readonly<Partial<Record<Action, Operation>>>;
  /** Outside development the same call belongs to another tool, so that no development grant fits it. */
  readonly released: Readonly<Partial<Record<Action, Operation>>>;
  /** Actions without a provider call here. They always end in a packet for a person. */
  readonly review: readonly Action[];
  /** What the change does beyond the resource itself. */
  readonly effects: readonly string[];
  /** The plan must name evidence that the previous state can come back. */
  readonly needsRecovery: boolean;
  /** Lowest class for a write in isolated development. */
  readonly floor: Risk;
  /** Managers whose resources may be changed through an executor. Others get a review packet. */
  readonly executors: readonly Manager[];
  /** A change here would need a new resource. The planner never replaces one silently. */
  readonly immutable: readonly string[];
  readonly keyed: Keyed;
  /** Named lists whose order also means something. */
  readonly ordered: readonly string[];
  /** Named lists whose items change as one. */
  readonly whole: readonly string[];
  /** Lists whose items come and go in normal use, so that a missing one is no loss. */
  readonly turnover: readonly string[];
  /** The field that holds the resource's own name. */
  readonly naming: string | null;
  /** Another spelling of the same value, made equal. */
  readonly canonical: (value: Value) => Value;
  /** Lists without order. Normalizing sorts them. */
  readonly sets: readonly string[];
  readonly defaults: Value;
  /** Handles of other resources this value needs, with the kind each must have. */
  readonly references: (value: Value) => readonly Reference[];
  /** Rules a schema cannot express. Returns codes. */
  readonly check: (value: Value) => readonly string[];
  readonly raises: (change: Change) => Risk;
  /** Time after which a missing change is no longer explained by propagation. */
  readonly settleMs: number;
  readonly artifact?: string;
  /** The provider never shows this state, so a receipt can only say that the write was accepted. */
  readonly hidden?: true;
}

export interface Reference { readonly ref: string; readonly kind: Kind; readonly path: string }

const A = '/accounts/{account_id}';
const Z = '/zones/{zone_id}';
const W = `${A}/workers/scripts/{script_name}`;
const op = (id: string, method: Operation['method'], path: string, permission: string): Operation =>
  ({ id, method, path, permission, scope: path.startsWith(Z) ? 'zone' : 'account' });

const BINDING_TARGETS = {
  d1: 'd1.database', r2: 'r2.bucket', kv: 'kv.namespace', queue: 'queue', 'durable-object': 'do.namespace', service: 'worker.deployment',
} as const;
/** Bindings that carry no setting of their own. */
const BARE_BINDINGS = ['ai', 'assets', 'version-metadata'] as const;
/** A secret points at its handle. The other two carry a setting, and `ref` is a handle made of its digest, so a changed setting shows. */
const PLAIN_BINDINGS = [...BARE_BINDINGS, 'ratelimit', 'secret', 'var-digest'] as const;
export interface Binding { readonly name: string; readonly type: keyof typeof BINDING_TARGETS | (typeof PLAIN_BINDINGS)[number]; readonly ref: string | null }
const binding: Schema = obj({ name: str(BINDING, 64), type: oneOf(...Object.keys(BINDING_TARGETS), ...PLAIN_BINDINGS), ref: nullable(ref) });
const flags = set(str('^[a-z0-9_]{1,64}$', 64), 40);

const bindingRefs = (value: Value): Reference[] => (value['bindings'] as readonly Binding[]).flatMap((b) =>
  (b.type in BINDING_TARGETS && b.ref !== null ? [{ ref: b.ref, kind: BINDING_TARGETS[b.type as keyof typeof BINDING_TARGETS], path: `/bindings/${b.name}/ref` }] : []));
const bindingCheck = (value: Value): string[] =>
  (value['bindings'] as readonly Binding[]).some((b) => (BARE_BINDINGS as readonly string[]).includes(b.type) !== (b.ref === null)) ? ['BINDING_REFERENCE'] : [];

/** A binding to a secret appears, goes or points elsewhere. */
export const touchesSecret = (c: Change): boolean => covers('/bindings', c.path) && [c.before, c.after].some((t) => t !== null && t.includes('"type":"secret"'));

const refAt = (kind: Kind, ...paths: readonly string[]) => (value: Value): Reference[] =>
  paths.flatMap((p) => (typeof value[p] === 'string' ? [{ ref: value[p], kind, path: `/${p}` }] : []));
const none = (): [] => [];
const isDate = (v: unknown): boolean => typeof v === 'string' && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;

const base = {
  released: {}, review: [], effects: [], needsRecovery: false, floor: 'D', executors: ['api'], immutable: [], keyed: {}, ordered: [], whole: [], turnover: [], naming: null, canonical: (v: Value): Value => v, sets: [], defaults: {}, references: none, check: none, raises: (): Risk => 'R', settleMs: 60_000,
} satisfies Partial<KindSpec>;
/** Network, access, secret, migration and routing changes need a person in every environment. */
const supervised = { ...base, floor: 'H' } satisfies Partial<KindSpec>;

const JURISDICTION = nullable(oneOf('eu', 'fedramp'));
const LOCATION = nullable(oneOf('wnam', 'enam', 'weur', 'eeur', 'apac', 'oc'));
const zone = ref;

export const TLS_SETTINGS = {
  min_tls_version: ['1.0', '1.1', '1.2', '1.3'],
  ssl: ['off', 'flexible', 'full', 'strict'],
  tls_1_3: ['off', 'on', 'zrt'],
  always_use_https: ['off', 'on'],
  automatic_https_rewrites: ['off', 'on'],
} as const;

export const WAF_FIELDS = ['ip.src.country', 'ip.src', 'http.host', 'http.request.uri.path', 'http.request.method', 'cf.threat_score'] as const;
export const ACCESS_SELECTORS = ['everyone', 'group', 'service_token', 'login_method', 'any_valid_service_token'] as const;
const selector = obj({ type: oneOf(...ACCESS_SELECTORS), ref: nullable(ref) });
const selectors = (min: number): Schema => set(selector, 50, min);

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;
const byText = (a: unknown, b: unknown): number => { const x = JSON.stringify(a); const y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; };
/** The short form. An address that does not parse stays as it is and fails its check. */
const ipv6 = (s: string): string => { try { return new URL(`http://[${s}]/`).hostname.slice(1, -1); } catch { return s; } };
const isIpv6 = (s: string): boolean => { try { return s.includes(':') && new URL(`http://[${s}]/`).hostname.length > 2; } catch { return false; } };

export const KINDS: Readonly<Record<Kind, KindSpec>> = {
  /** The newest build that a trigger ran. `run` counts the builds of this commit, so building it again is a change. */
  'worker.build': {
    ...base, resource: 'worker-build',
    effects: ['RUNS_BUILD', 'STAGED_VERSION'],
    schema: obj({ worker: name, triggerRef: ref, triggerDigest: hex64, sourceCommit: gitSha, run: int(1, 1000) }),
    operations: {
      create: op('worker.build/trigger', 'POST', `${A}/builds/triggers/{trigger_uuid}/builds`, 'Workers CI Write'),
      update: op('worker.build/trigger', 'POST', `${A}/builds/triggers/{trigger_uuid}/builds`, 'Workers CI Write'),
    },
    immutable: ['/worker', '/triggerRef'],
  },
  /** The newest uploaded version of a Worker. It serves no traffic. */
  'worker.version': {
    ...base, resource: 'worker-version',
    effects: ['STAGED_VERSION'],
    schema: obj({
      worker: name, artifactDigest: hex64, sourceCommit: gitSha, recipe: oneOf('workers-build', 'direct-upload'), triggerRef: nullable(ref),
      compatibilityDate: date, compatibilityFlags: flags, bindings: list(binding, 100), migrationTag: nullable(str('^[A-Za-z0-9_-]{1,64}$', 64)),
    }, ['compatibilityFlags', 'triggerRef', 'migrationTag']),
    operations: { update: op('worker.deploy/version-upload', 'POST', `${W}/versions`, 'Workers Scripts Write') },
    executors: ['wrangler'], immutable: ['/worker'], keyed: { '/bindings': 'name' }, sets: ['/compatibilityFlags'],
    defaults: { compatibilityFlags: [], triggerRef: null, migrationTag: null },
    references: bindingRefs,
    check: (v) => [
      ...bindingCheck(v), ...(isDate(v['compatibilityDate']) ? [] : ['COMPATIBILITY_DATE']),
      ...((v['recipe'] === 'workers-build') === (v['triggerRef'] !== null) ? [] : ['RECIPE_TRIGGER']),
    ],
    // Cloudflare refuses an upload that changes a Durable Object class; it needs a full deploy.
    raises: (c) => (c.path === '/migrationTag' || touchesSecret(c) ? 'H' : 'R'), whole: ['/bindings'],
    artifact: 'artifactDigest',
  },
  'worker.deployment': {
    ...base, resource: 'worker-deployment',
    effects: ['SERVES_TRAFFIC'],
    schema: obj({ worker: name, versions: list(obj({ versionRef: ref, percentage: int(1, 100) }), 2, 1), artifactDigest: hex64 }),
    operations: {
      deploy: op('worker.deploy/traffic', 'POST', `${W}/deployments`, 'Workers Scripts Write'),
      rollback: op('worker.rollback/default', 'POST', `${W}/deployments`, 'Workers Scripts Write'),
    },
    released: { deploy: op('release.promote/traffic', 'POST', `${W}/deployments`, 'Workers Scripts Write') },
    executors: ['wrangler'], immutable: ['/worker'], keyed: { '/versions': 'versionRef' }, turnover: ['/versions'],
    check: (v) => ((v['versions'] as readonly { percentage: number }[]).reduce((n, x) => n + x.percentage, 0) === 100 ? [] : ['TRAFFIC_SUM']),
    artifact: 'artifactDigest',
  },
  /** Cloudflare Pages is a separate product. Its rollback never touches the Worker. */
  'pages.deployment': {
    ...base, resource: 'pages-deployment',
    effects: ['SERVES_TRAFFIC'],
    schema: obj({ project: name, releaseRef: ref, artifactDigest: hex64, buildId: str('^[a-z0-9]{8,64}$', 64), apiWorker: name }),
    operations: {
      deploy: op('release.promote/pages', 'POST', `${A}/pages/projects/{project_name}/deployments`, 'Pages Write'),
      rollback: op('release.promote/pages-rollback', 'POST', `${A}/pages/projects/{project_name}/deployments/{deployment_id}/rollback`, 'Pages Write'),
    },
    executors: ['wrangler'], immutable: ['/project'], artifact: 'artifactDigest',
  },
  'd1.database': {
    ...base, resource: 'd1', naming: 'name',
    schema: obj({ name, jurisdiction: JURISDICTION, locationHint: LOCATION, readReplication: oneOf('auto', 'disabled') }, ['jurisdiction', 'locationHint', 'readReplication']),
    operations: {
      create: op('state.create/d1', 'POST', `${A}/d1/database`, 'D1 Write'),
      configure: op('state.configure/d1', 'PATCH', `${A}/d1/database/{database_id}`, 'D1 Write'),
      delete: op('state.delete/d1', 'DELETE', `${A}/d1/database/{database_id}`, 'D1 Write'),
    },
    immutable: ['/name', '/jurisdiction', '/locationHint'], defaults: { jurisdiction: null, locationHint: null, readReplication: 'disabled' },
  },
  /**
   * Which migrations a database has. The planner sees names and digests, never SQL.
   * The product's own `operate.ts migrate` applies them, so a person runs it from the packet.
   */
  'd1.migrations': {
    ...supervised, resource: 'd1', review: ['update'],
    needsRecovery: true, effects: ['DATABASE_SCHEMA'],
    schema: obj({ databaseRef: ref, sourceCommit: gitSha, applied: list(obj({ name: str(MIGRATION, 215), digest: hex64 }), 2000) }),
    operations: {}, immutable: ['/databaseRef'], references: refAt('d1.database', 'databaseRef'), keyed: { '/applied': 'name' }, ordered: ['/applied'],
    raises: (c) => (/^\/applied\/[^/]+(?:\/|$)/.test(c.path) && c.change !== 'add' ? 'X' : 'R'),
  },
  'r2.bucket': {
    ...base, resource: 'r2', naming: 'name',
    schema: obj({ name, jurisdiction: JURISDICTION, locationHint: LOCATION, storageClass: oneOf('Standard', 'InfrequentAccess') }, ['jurisdiction', 'locationHint', 'storageClass']),
    operations: {
      create: op('state.create/r2', 'POST', `${A}/r2/buckets`, 'Workers R2 Storage Write'),
      configure: op('state.configure/r2', 'PATCH', `${A}/r2/buckets/{bucket_name}`, 'Workers R2 Storage Write'),
      delete: op('state.delete/r2', 'DELETE', `${A}/r2/buckets/{bucket_name}`, 'Workers R2 Storage Write'),
    },
    immutable: ['/name', '/jurisdiction', '/locationHint'], defaults: { jurisdiction: null, locationHint: null, storageClass: 'Standard' },
  },
  'kv.namespace': {
    ...base, resource: 'kv', naming: 'title',
    schema: obj({ title: name }),
    operations: {
      create: op('state.create/kv', 'POST', `${A}/storage/kv/namespaces`, 'Workers KV Storage Write'),
      delete: op('state.delete/kv', 'DELETE', `${A}/storage/kv/namespaces/{namespace_id}`, 'Workers KV Storage Write'),
    },
    immutable: ['/title'],
  },
  queue: {
    ...base, resource: 'queue', naming: 'name',
    schema: obj({ name, deliveryDelaySeconds: int(0, 43_200), messageRetentionSeconds: int(60, 1_209_600) }, ['deliveryDelaySeconds', 'messageRetentionSeconds']),
    operations: {
      create: op('state.create/queue', 'POST', `${A}/queues`, 'Queues Write'),
      configure: op('state.configure/queue', 'PATCH', `${A}/queues/{queue_id}`, 'Queues Write'),
      delete: op('state.delete/queue', 'DELETE', `${A}/queues/{queue_id}`, 'Queues Write'),
    },
    immutable: ['/name'], defaults: { deliveryDelaySeconds: 0, messageRetentionSeconds: 345_600 },
    // A shorter retention discards messages that are already waiting.
    raises: (c) => (c.path === '/messageRetentionSeconds' && Number(c.after) < Number(c.before) ? 'H' : 'R'),
  },
  'queue.consumer': {
    ...base, resource: 'queue-consumer',
    schema: obj({
      queueRef: ref, worker: name, deadLetterQueueRef: ref, maxRetries: int(0, 100), maxBatchSize: int(1, 100), maxBatchTimeoutSeconds: int(0, 60),
      maxConcurrency: nullable(int(1, 250)), retryDelaySeconds: int(0, 43_200),
    }, ['maxConcurrency', 'retryDelaySeconds']),
    operations: {
      create: op('state.create/queue-consumer', 'POST', `${A}/queues/{queue_id}/consumers`, 'Queues Write'),
      configure: op('state.configure/queue-consumer', 'PUT', `${A}/queues/{queue_id}/consumers/{consumer_id}`, 'Queues Write'),
    },
    immutable: ['/queueRef'], defaults: { maxConcurrency: null, retryDelaySeconds: 0 }, references: refAt('queue', 'queueRef', 'deadLetterQueueRef'),
    check: (v) => (v['queueRef'] === v['deadLetterQueueRef'] ? ['DLQ_IS_SOURCE'] : []),
    raises: (c) => (['/deadLetterQueueRef', '/worker'].includes(c.path) && c.change !== 'add' ? 'H' : 'R'),
  },
  /** One class of a Worker and the lifecycle history that made it. */
  'do.namespace': {
    ...supervised, resource: 'durable-object',
    needsRecovery: true, review: ['create', 'update'], effects: ['BLOCKS_ROLLBACK', 'SERVES_TRAFFIC'],
    schema: obj({
      worker: name, binding: str(BINDING, 64), className: str('^[A-Za-z_$][A-Za-z0-9_$]{0,127}$', 128), storage: oneOf('sqlite', 'kv'),
      history: list(obj({ tag: str('^[A-Za-z0-9_-]{1,64}$', 64), digest: hex64 }), 200, 1),
    }),
    operations: {}, executors: ['wrangler'], immutable: ['/worker', '/storage', '/className'], keyed: { '/history': 'tag' }, ordered: ['/history'],
  },
  'dns.record': {
    ...supervised, resource: 'dns-record', naming: 'name',
    canonical: (v) => (v['type'] === 'AAAA' && typeof v['content'] === 'string' ? { ...v, content: ipv6(v['content']) } : v),
    effects: ['PUBLIC_DNS'],
    schema: obj({
      zoneRef: zone, name: str(HOST, 253), type: oneOf('A', 'AAAA', 'CNAME', 'MX', 'TXT'), content: nullable(str('^[A-Za-z0-9.:_-]{1,253}$', 253)),
      /** Text records can hold verification tokens, so only a handle and a digest are kept. */
      textRef: nullable(ref), priority: nullable(int(0, 65_535)), proxied: bool, ttlSeconds: { anyOf: [constant('auto'), int(30, 86_400)] },
    }, ['content', 'textRef', 'priority', 'proxied', 'ttlSeconds']),
    operations: {
      create: op('edge.configure/dns-create', 'POST', `${Z}/dns_records`, 'DNS Write'),
      update: op('edge.configure/dns-edit', 'PATCH', `${Z}/dns_records/{dns_record_id}`, 'DNS Write'),
    },
    immutable: ['/zoneRef'], defaults: { content: null, textRef: null, priority: null, proxied: false, ttlSeconds: 'auto' }, settleMs: 86_400_000,
    check: (v) => {
      const content = v['content'];
      const type = v['type'] as string;
      const ok = typeof content !== 'string' ? type === 'TXT'
        : type === 'A' ? IPV4.test(content) : type === 'AAAA' ? isIpv6(content) : type !== 'TXT' && new RegExp(HOST, 'u').test(content);
      return [
        ...(ok ? [] : ['DNS_CONTENT']), ...((type === 'TXT') === (v['textRef'] !== null) ? [] : ['DNS_TEXT']),
        ...((type === 'MX') === (v['priority'] !== null) ? [] : ['DNS_PRIORITY']),
        ...(v['proxied'] === true && (!['A', 'AAAA', 'CNAME'].includes(type) || v['ttlSeconds'] !== 'auto') ? ['DNS_PROXY'] : []),
      ];
    },
  },
  /** A new route joins a Worker to a public name, so only a person adds one. */
  'worker.route': {
    ...supervised, resource: 'route',
    review: ['create'],
    effects: ['SERVES_TRAFFIC'],
    schema: obj({ zoneRef: zone, pattern: str('^(?:\\*\\.?)?[a-z0-9.-]{1,253}/[A-Za-z0-9._~/-]{0,200}\\*?$', 460), worker: nullable(name) }),
    operations: {
      update: op('edge.configure/route-edit', 'PUT', `${Z}/workers/routes/{route_id}`, 'Workers Routes Write'),
    },
    immutable: ['/zoneRef'],
  },
  'zone.setting': {
    ...supervised, resource: 'zone',
    effects: ['WHOLE_ZONE'],
    schema: { oneOf: Object.entries(TLS_SETTINGS).map(([setting, values]) => obj({ zoneRef: zone, setting: constant(setting), value: oneOf(...values) })) },
    operations: { configure: op('edge.configure/tls-setting', 'PATCH', `${Z}/settings/{setting_id}`, 'Zone Settings Write') },
    immutable: ['/zoneRef', '/setting'],
  },
  'waf.rule': {
    ...supervised, resource: 'ruleset',
    canonical: (v) => ({ ...v, conditions: [...v['conditions'] as readonly { values: readonly string[] }[]].map((c) => ({ ...c, values: [...c.values].sort() })).sort(byText) }),
    effects: ['REQUEST_FILTER'],
    schema: obj({
      zoneRef: zone, rulesetRef: ref, action: oneOf('block', 'managed_challenge', 'js_challenge', 'log', 'skip'), enabled: bool, position: int(1, 1000),
      match: oneOf('all', 'any'),
      conditions: list(obj({ field: oneOf(...WAF_FIELDS), operator: oneOf('in', 'not_in', 'prefix', 'ge'), values: set(str('^[A-Za-z0-9./:_-]{1,128}$', 128), 100, 1) }), 10, 1),
    }),
    operations: {
      create: op('edge.configure/waf-create', 'POST', `${Z}/rulesets/{ruleset_id}/rules`, 'Zone WAF Write'),
      update: op('edge.configure/waf-edit', 'PATCH', `${Z}/rulesets/{ruleset_id}/rules/{rule_id}`, 'Zone WAF Write'),
    },
    immutable: ['/zoneRef', '/rulesetRef'], sets: ['/conditions'],
  },
  'access.policy': {
    ...supervised, resource: 'access-policy',
    effects: ['WHO_MAY_ENTER'],
    schema: obj({
      name, decision: oneOf('allow', 'deny', 'non_identity', 'bypass'), include: selectors(1), exclude: selectors(0), require: selectors(0),
      appRefs: set(ref, 100, 1), administrative: bool, sessionMinutes: int(1, 43_200),
    }, ['exclude', 'require']),
    operations: { update: op('edge.configure/access-policy', 'PUT', `${A}/access/policies/{policy_id}`, 'Access: Apps and Policies Write') },
    sets: ['/include', '/exclude', '/require', '/appRefs'], defaults: { exclude: [], require: [] },
    check: (v) => (['include', 'exclude', 'require'].flatMap((k) => v[k] as readonly { type: string; ref: string | null }[])
      .some((s) => ['everyone', 'any_valid_service_token'].includes(s.type) !== (s.ref === null)) ? ['ACCESS_SELECTOR'] : []),
  },
  /** Settings of a live Worker. Cloudflare turns an edit into a new version that serves at once. */
  'worker.settings': {
    ...supervised, resource: 'worker',
    effects: ['NEW_VERSION', 'SERVES_TRAFFIC'],
    schema: obj({ worker: name, compatibilityDate: date, compatibilityFlags: flags, bindings: list(binding, 100), observability: bool }, ['compatibilityFlags', 'observability']),
    operations: { configure: op('edge.configure/worker-settings', 'PATCH', `${W}/settings`, 'Workers Scripts Write') },
    immutable: ['/worker'], keyed: { '/bindings': 'name' }, whole: ['/bindings'], sets: ['/compatibilityFlags'], defaults: { compatibilityFlags: [], observability: true },
    references: bindingRefs, check: (v) => [...bindingCheck(v), ...(isDate(v['compatibilityDate']) ? [] : ['COMPATIBILITY_DATE'])],
  },
  /** Points a Worker secret at a version in a secret store. The value never passes through here. */
  'worker.secret': {
    ...supervised, resource: 'worker',
    effects: ['NEW_VERSION', 'SERVES_TRAFFIC'],
    schema: obj({ worker: name, binding: str(BINDING, 64), secretRef: ref, secretVersion: int(1, 1_000_000) }),
    operations: { configure: op('edge.configure/worker-secret', 'PUT', `${W}/secrets`, 'Workers Scripts Write') },
    executors: ['api', 'wrangler'], immutable: ['/worker', '/binding'], hidden: true,
  },
};

export const isKind = (kind: string): kind is Kind => (KIND_NAMES as readonly string[]).includes(kind);
export const kindSpec = (kind: string): KindSpec | null => (isKind(kind) ? KINDS[kind] : null);

/** Problem codes for a value of a kind. Paths and rule names only, never the value. */
export function valueProblems(kind: Kind, value: unknown): string[] {
  const spec = KINDS[kind];
  const { valid, errors } = validate(spec.schema, value);
  if (!valid) return [...new Set(errors.map((e) => `${e.path || '/'}: ${e.keyword}`))];
  const full = { ...spec.defaults, ...(value as Value) };
  const keyed = Object.entries(spec.keyed).flatMap(([path, key]) => {
    const items = full[path.slice(1)] as readonly Value[];
    return new Set(items.map((i) => i[key])).size === items.length ? [] : [`${path}: DUPLICATE_NAME`];
  });
  return [...keyed, ...spec.check(full).map((c) => `/: ${c}`)];
}

/** One form per meaning: defaults filled in, sets sorted, named lists in name order. */
export function normalize(kind: Kind, value: Value): Value {
  const spec = KINDS[kind];
  const out: Record<string, unknown> = { ...spec.canonical({ ...spec.defaults, ...value }) };
  for (const path of spec.sets) out[path.slice(1)] = [...(out[path.slice(1)] as unknown[])].sort(byText);
  for (const [path, key] of Object.entries(spec.keyed)) {
    if (spec.ordered.includes(path)) continue;
    out[path.slice(1)] = [...(out[path.slice(1)] as Value[])].sort((a, b) => byText(a[key], b[key]));
  }
  return out;
}

/** Whether a person would miss something after this change. */
export const isLoss = (kind: Kind, c: Change): boolean => loses(c, KINDS[kind].sets) && !KINDS[kind].turnover.some((t) => covers(t, c.path));

/** The canonical difference between two states of a kind. */
export function changesOf(kind: Kind, before: Value | null, after: Value | null): Change[] {
  const { keyed, ordered, whole } = KINDS[kind];
  return diff(before === null ? null : normalize(kind, before), after === null ? null : normalize(kind, after), keyed, ordered, whole);
}

/** What the change does beyond the resource itself. */
export const effectsOf = (kind: Kind, action: Action, changes: readonly Change[]): string[] => (!changes.length ? [] : [
  ...KINDS[kind].effects, ...(action === 'delete' ? ['DATA_LOSS'] : []),
  // Nothing here can say whether the secret exists or whose it is.
  ...(kind === 'worker.secret' || changes.some((c) => touchesSecret(c) || c.path === '' && c.after?.includes('"type":"secret"')) ? ['UNVERIFIED_SECRET_REFERENCE'] : []),
].sort());

/**
 * The class of a change. Each part of the diff has its own class and the change
 * has the highest, so cutting a change into pieces cannot make any piece hide.
 */
export const operationOf = (kind: Kind, action: Action, environment: Environment): Operation | undefined =>
  (environment === 'development' ? undefined : KINDS[kind].released[action]) ?? KINDS[kind].operations[action];
/** Every provider call that some plan can name. */
export const allOperations = (): Operation[] => Object.values(KINDS).flatMap((k) => [...Object.values(k.operations), ...Object.values(k.released)]);

export function riskOf(input: { kind: Kind; action: Action; environment: Environment; isolated: boolean; changes: readonly Change[] }): { risk: Risk; reasons: string[] } {
  const spec = KINDS[input.kind];
  const found: [Risk, string][] = [[spec.floor, `KIND_${spec.floor}`]];
  if (input.action === 'delete') found.push(['X', 'DELETION']);
  if (input.environment !== 'development') found.push(['H', 'ENVIRONMENT']);
  if (!input.isolated) found.push(['H', 'SHARED_RESOURCE']);
  if (input.action === 'rollback') found.push(['H', 'ROLLBACK']);
  for (const c of input.changes) {
    if (input.action !== 'delete' && isLoss(input.kind, c)) found.push(['H', 'REMOVAL']);
    const raised = spec.raises(c);
    if (raised !== 'R') found.push([raised, 'FIELD']);
  }
  return { risk: maxRisk(...found.map(([r]) => r)), reasons: [...new Set(found.map(([, why]) => why))].sort() };
}
