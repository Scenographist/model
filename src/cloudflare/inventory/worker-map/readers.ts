// Reads about one Worker or Pages project. Every projection names the fields it
// keeps. Values of variables, commit messages, authors, hosts and source text
// are never copied out of the provider's answer.
import { GIT_SHA } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Environment, ResourceKind } from '../../architecture/catalog/index.ts';
import {
  asArray, asOne, boolAt, type Child, type Children, childrenOf, countAt, type Coverage, heldIn, HEX32, nameAt, nodeId, type Observation, type ObservedEdge, type ObservedNode, type Reader, SKIP, stringAt,
  type Subject, targetOf, timeAt, WORKERS,
} from '../graph/index.ts';
import { BUILDS_READ, DEPLOYMENTS_READ, DOMAINS, PAGES_PROJECT, PAGES_PROJECTS, PAGES_READ, QUEUE_NAMES, ROUTES, SCHEDULES, SETTINGS_READ, SOURCE_READ, SUBDOMAIN, VERSION_BUILDS, VERSIONS_READ } from './operations.ts';
import { BINDING } from './config.ts';
import { type SourceSummary, summarizeSource } from './source.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WORD = /^[a-z][a-z0-9_:-]{0,40}$/;
const NAME = /^[\x21-\x7e]{1,255}$/;
const idOf = (x: { readonly id: string }): string => x.id;
/** The list at one key of an object result. */
const listAt = (key: string) => (result: unknown): readonly unknown[] | null => (isPlainObject(result) && Array.isArray(result[key]) ? result[key] : null);
const at = (item: unknown, key: string): unknown => (isPlainObject(item) && Object.hasOwn(item, key) ? item[key] : undefined);
/** Provider words as shared codes. */
const word = (item: unknown, key: string): string | undefined => stringAt(item, key, WORD)?.replaceAll(/[_:]/g, '-');
const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const script = ({ on }: Subject) => ({ account: on.account, path: { script_name: on.providerId } });
const project = ({ on }: Subject) => ({ account: on.account, path: { project_name: on.providerId } });

/** Types whose names say nothing private. Others are only counted unless the configuration names them. */
export const PLAIN_TYPES: ReadonlySet<string> = new Set(['ai', 'assets', 'd1', 'durable_object_namespace', 'kv_namespace', 'queue', 'r2_bucket', 'ratelimit', 'service', 'vectorize', 'version_metadata', 'workflow', 'browser', 'images', 'hyperdrive', 'analytics_engine']);
export interface SeenBinding {
  readonly name: string;
  readonly type: string;
  /** What it points to, by provider identity. Null when the type has none; `unknown` when it was not said. */
  readonly target: { readonly kind: ResourceKind; readonly providerId: string } | null | 'unknown';
}
/** A name that must be matched with an id before it can say anything about ownership. */
interface RawBinding extends Omit<SeenBinding, 'target'> { readonly target: SeenBinding['target'] | { readonly queue: string } }

function binding(item: unknown): RawBinding | null {
  const [name, type] = [nameAt(item, 'name'), stringAt(item, 'type', /^[a-z][a-z0-9_]{0,39}$/)];
  // A secret may be called anything, because it is only counted.
  if (name === undefined || type === undefined || (PLAIN_TYPES.has(type) && !BINDING.test(name))) return null;
  const to = (kind: ResourceKind, id: string | undefined): RawBinding => ({ name, type, target: id === undefined ? 'unknown' : { kind, providerId: id } });
  switch (type) {
    case 'd1': return to('d1', stringAt(item, 'database_id', UUID) ?? stringAt(item, 'id', UUID));
    case 'kv_namespace': return to('kv', stringAt(item, 'namespace_id', HEX32));
    case 'durable_object_namespace': return to('durable-object', stringAt(item, 'namespace_id', HEX32));
    case 'service': return to('worker', stringAt(item, 'service', NAME));
    case 'vectorize': return to('vectorize', stringAt(item, 'index_name', NAME));
    case 'workflow': return to('workflow', stringAt(item, 'workflow_name', NAME));
    case 'r2_bucket': {
      const bucket = stringAt(item, 'bucket_name', NAME);
      const where = at(item, 'jurisdiction');
      // One name can exist once in every jurisdiction.
      return to('r2', bucket === undefined || where === undefined ? bucket : where === 'default' ? bucket : typeof where === 'string' && WORD.test(where) ? `${where}/${bucket}` : undefined);
    }
    case 'queue': { const queue = stringAt(item, 'queue_name', NAME); return { name, type, target: queue === undefined ? 'unknown' : { queue } }; }
    default: return { name, type, target: null };
  }
}

export interface Settings {
  /** Some bindings could not be read, so none may be called absent. */
  readonly unreadable: boolean;
  readonly compatibilityDate: string | null;
  readonly bindings: readonly SeenBinding[];
  readonly crons: readonly string[] | null;
  readonly coverage: Coverage;
  readonly also: readonly Coverage[];
  readonly observation: Observation;
}

export async function readSettings(s: Subject): Promise<Settings | { readonly coverage: Coverage; readonly gone?: Observation }> {
  const { scope, read, on } = s;
  const { items: [found], coverage } = await read({
    operation: SETTINGS_READ, place: script(s), items: asOne, single: true, identity: () => 'settings',
    project: (item) => {
      const all = at(item, 'bindings');
      const read = Array.isArray(all) ? all.map(binding) : [null];
      // A Worker has one binding of a name. With two there is no telling which one counts.
      const bindings = read.map((b) => (b !== null && read.filter((other) => other?.name === b.name).length > 1 ? null : b));
      return { compatibilityDate: stringAt(item, 'compatibility_date', /^\d{4}-\d{2}-\d{2}$/) ?? null, bindings: bindings.filter((b) => b !== null), unreadable: bindings.includes(null) };
    },
  });
  // Asked for by name, "not found" is an answer.
  if (!found) return { coverage, ...(coverage.state === 'complete' ? { gone: { kind: 'worker', account: on.account, subject: on.providerId, coverage, nodes: [] } } : {}) };
  const also: Coverage[] = [];
  const crons = await read({ operation: SCHEDULES, place: script(s), items: listAt('schedules'), identity: (c: string) => c, project: (item) => stringAt(item, 'cron', /^[0-9A-Za-z*/,\- #]{1,64}$/) ?? null });
  also.push(crons.coverage);
  const ids = new Map<string, string>();
  let queuesKnown = true;
  if (found.bindings.some((b) => b.type === 'queue')) {
    const held = heldIn(scope, on.account, 'queue');
    const queues = await read({
      operation: QUEUE_NAMES, place: { account: on.account }, items: asArray, identity: idOf,
      project: (item): { id: string; name: string } | null | typeof SKIP => {
        const id = nameAt(item, 'queue_id');
        if (id === undefined) return null;
        if (!held.has(id)) return SKIP;
        const name = stringAt(item, 'queue_name', NAME);
        return name === undefined ? null : { id, name };
      },
    });
    for (const q of queues.items) ids.set(q.name, q.id);
    queuesKnown = queues.coverage.state === 'complete';
    also.push(queues.coverage);
  }
  const bindings = found.bindings.map((b): SeenBinding => {
    if (b.target === null || b.target === 'unknown' || !('queue' in b.target)) return b as SeenBinding;
    const id = ids.get(b.target.queue);
    // The list was read in full and the name is not on it: it is a queue that is not ours.
    return { ...b, target: id !== undefined ? { kind: 'queue', providerId: id } : queuesKnown ? { kind: 'queue', providerId: `not-assigned ${b.target.queue}` } : 'unknown' };
  });
  const from = { kind: 'worker', providerId: on.providerId } as const;
  const kindOf = (b: SeenBinding): ObservedEdge['kind'] => (b.type === 'queue' ? 'produces' : b.type === 'service' ? 'dependsOn' : 'binds');
  const unclear = new Set(bindings.filter((b) => b.target === 'unknown').map(kindOf));
  const edges = bindings.flatMap((b): ObservedEdge[] => (b.target === null || b.target === 'unknown' ? [] : [{ kind: kindOf(b), from, to: b.target, label: b.name }]));
  return {
    ...found, bindings, crons: crons.coverage.state === 'complete' ? [...crons.items].sort() : null, coverage, also,
    observation: {
      kind: 'worker', account: on.account, subject: on.providerId, coverage, edges,
      // An answer shows that the Worker exists, and its date.
      nodes: [{ ...from, facts: found.compatibilityDate === null ? {} : { compatibilityDate: found.compatibilityDate } }],
      ...(coverage.state === 'complete' && !found.unreadable ? { edgesComplete: [{ from, kinds: (['binds', 'produces', 'dependsOn'] as const).filter((k) => !unclear.has(k)) }] } : {}),
    },
  };
}

export async function readVersions(s: Subject): Promise<Children<Child>> {
  return childrenOf(s, 'worker-version', await s.read({
    operation: VERSIONS_READ, place: script(s), items: listAt('items'), identity: idOf,
    project: (item): Child | null => {
      const id = stringAt(item, 'id', UUID);
      if (id === undefined) return null;
      const number = countAt(item, 'number');
      const meta = at(item, 'metadata');
      return {
        id, extra: given({ number, createdAt: timeAt(meta, 'created_on'), origin: word(meta, 'source') }),
        node: given({ kind: 'worker-version', providerId: id, facts: number === undefined ? {} : { number }, within: targetOf(s), label: number === undefined ? undefined : `v${number}` }) as ObservedNode,
      };
    },
  }));
}

export interface Deployment extends Child { readonly createdAt: string | undefined; readonly versions: readonly { readonly id: string; readonly percentage: number }[] }
export async function readDeployments(s: Subject): Promise<Children<Deployment> & { readonly active: Deployment | null }> {
  const got = childrenOf(s, 'worker-deployment', await s.read({
    operation: DEPLOYMENTS_READ, place: script(s), items: listAt('deployments'), identity: idOf,
    project: (item): Deployment | null => {
      const id = stringAt(item, 'id', UUID);
      const parts = at(item, 'versions');
      if (id === undefined || !Array.isArray(parts) || parts.length > 20) return null;
      const versions = parts.map((v) => ({ id: stringAt(v, 'version_id', UUID)!, percentage: at(v, 'percentage') as number }));
      const sum = versions.reduce((n, v) => n + (typeof v.percentage === 'number' && v.percentage >= 0 && v.percentage <= 100 ? v.percentage : NaN), 0);
      // Traffic that does not add up would hide a version that is serving.
      if (versions.some((v) => v.id === undefined) || new Set(versions.map((v) => v.id)).size !== versions.length || !(Math.abs(sum - 100) < 0.011)) return null;
      const createdAt = timeAt(item, 'created_on');
      const self = { kind: 'worker-deployment', providerId: id } as const;
      return {
        id, createdAt, versions, extra: given({ createdAt }), node: { ...self, facts: {}, within: targetOf(s) },
        nodes: versions.map((v) => ({ kind: 'worker-version', providerId: v.id, facts: {}, within: targetOf(s) })),
        edges: versions.map((v) => ({ kind: 'deploys', from: self, to: { kind: 'worker-version', providerId: v.id } })),
      };
    },
  }));
  // The provider puts the active deployment first. The dates must agree, and the whole list must be readable.
  const [first] = got.items;
  const sure = got.coverage.state === 'complete' && first?.createdAt !== undefined && got.items.every((d) => d.createdAt !== undefined && d.createdAt <= first.createdAt!);
  return { ...got, active: sure ? first : null };
}

export interface Build extends Child { readonly commit: string | undefined; readonly succeeded: boolean }
export async function readBuilds(s: Subject): Promise<Children<Build>> {
  // Builds belong to the Worker's immutable tag, which only its own listing shows.
  const tags = await s.read({
    operation: WORKERS.read, place: { account: s.on.account }, items: asArray, identity: (t: string) => t,
    project: (item) => (at(item, 'id') === s.on.providerId ? stringAt(item, 'tag', /^[A-Za-z0-9_-]{1,64}$/) ?? null : nameAt(item, 'id') === undefined ? null : SKIP),
  });
  const [tag] = tags.items;
  if (tag === undefined) return childrenOf(s, 'worker-build', { items: [], coverage: tags.coverage.state === 'complete' ? { ...tags.coverage, state: 'unavailable', reasons: ['NOT_FOUND'] } : tags.coverage });
  return childrenOf(s, 'worker-build', await s.read({
    operation: BUILDS_READ, place: { account: s.on.account, path: { external_script_id: tag } }, items: asArray, identity: idOf,
    project: (item): Build | null => {
      const [id, status] = [stringAt(item, 'build_uuid', UUID), word(item, 'status')];
      if (id === undefined || status === undefined) return null;
      const commit = stringAt(at(item, 'build_trigger_metadata'), 'commit_hash', GIT_SHA);
      const outcome = word(item, 'build_outcome');
      return {
        id, commit, succeeded: status === 'stopped' && outcome === 'success', extra: given({ createdAt: timeAt(item, 'created_on'), status, outcome, commit }),
        node: { kind: 'worker-build', providerId: id, facts: {}, within: targetOf(s) },
      };
    },
  }));
}

export interface VersionBuild { readonly id: string; readonly commit: string | undefined }
/** The build that made one version, or null when none did. */
export async function readVersionBuild(s: Subject, version: string): Promise<{ readonly found: VersionBuild | null; readonly coverage: Coverage }> {
  const { items: [seen], coverage } = await s.read({
    operation: VERSION_BUILDS, place: { account: s.on.account }, params: { version_ids: version }, items: asOne, single: true, identity: () => 'build',
    project: (item): { build: VersionBuild | null } | null => {
      const builds = at(item, 'builds');
      if (!isPlainObject(builds)) return null;
      if (!Object.hasOwn(builds, version)) return Object.keys(builds).length ? null : { build: null };
      const id = stringAt(builds[version], 'build_uuid', UUID);
      return id === undefined ? null : { build: { id, commit: stringAt(at(builds[version], 'build_trigger_metadata'), 'commit_hash', GIT_SHA) } };
    },
  });
  return { found: seen?.build ?? null, coverage };
}

/** Where a route or domain applies. The host is left out: it names the zone. */
const shape = (pattern: string): { readonly extra: JsonObject; readonly hidden: boolean } => {
  // A pattern may start with a scheme. What follows it is the host, and not a path.
  const rest = pattern.replace(/^[A-Za-z*][A-Za-z0-9+.*-]*:\/\//, '');
  const cut = rest.indexOf('/');
  const path = cut < 0 ? undefined : rest.slice(cut);
  const plain = path !== undefined && /^\/[A-Za-z0-9*._/-]{0,127}$/.test(path) && !path.includes('//');
  return { extra: given({ wildcardHost: rest.slice(0, cut < 0 ? undefined : cut).includes('*'), path: plain ? path : undefined }), hidden: path !== undefined && !plain };
};

export interface Route extends Child { readonly zone: string; /** It has a path that is not shown. */ readonly hidden: boolean }
export interface Exposure { readonly workersDev: boolean | null; readonly previewUrls: boolean | null }
/** Two switches. One that is missing from the answer is not known, and in particular not off. */
export async function readExposure(s: Subject): Promise<{ readonly found: Exposure | null; readonly coverage: Coverage }> {
  const { items: [found], coverage } = await s.read({
    operation: SUBDOMAIN, place: script(s), items: asOne, single: true, identity: () => 'exposure',
    project: (item): Exposure | null => (isPlainObject(item) ? { workersDev: boolAt(item, 'enabled') ?? null, previewUrls: boolAt(item, 'previews_enabled') ?? null } : null),
  });
  return { found: found ?? null, coverage };
}

/** `mine` says which assigned zones are still ours. Routes of another one are nobody's business here. */
/** `mark` makes an opaque word of an address. It becomes the revision, so that a route that keeps its id and gets another address is seen to change. */
export async function readRoutes(s: Subject, mark: (address: string) => string, mine: (zone: string) => boolean = () => true): Promise<readonly Children<Route>[]> {
  const { scope, read, on } = s;
  const worker = { kind: 'worker', providerId: on.providerId } as const;
  let outside = false;
  const make = (kind: 'route' | 'domain', id: string, zone: string, address: string, extra: JsonObject, hidden = false): Route =>
    ({ id, zone, extra, hidden, node: { kind, providerId: id, facts: {}, within: targetOf(s), zone, revision: mark(JSON.stringify([kind, address, extra['enabled'] ?? null])) }, edges: [{ kind: 'routesTo', from: { kind, providerId: id }, to: worker }] });
  const zones = scope.zones.filter((z) => z.account === on.account && mine(z.alias));
  const domains = await read({
    operation: DOMAINS, place: { account: on.account }, params: { service: on.providerId }, items: asArray, identity: idOf,
    project: (item): Route | null | typeof SKIP => {
      if (nameAt(item, 'service') === undefined || nameAt(item, 'zone_id') === undefined) return null;
      const zone = zones.find((z) => z.zoneId === at(item, 'zone_id'));
      if (at(item, 'service') !== on.providerId) return SKIP;
      // One in a zone of ours that is in doubt has a warning of its own.
      if (!zone) { outside ||= !scope.zones.some((z) => z.account === on.account && z.zoneId === at(item, 'zone_id')); return SKIP; }
      const id = stringAt(item, 'id', /^[A-Za-z0-9-]{1,64}$/);
      const host = stringAt(item, 'hostname', NAME);
      return id === undefined || host === undefined ? null : make('domain', id, zone.alias, host, given({ ...shape(host).extra, enabled: boolAt(item, 'enabled') }));
    },
  });
  // The answer is whole, and still something of this Worker is not in it. That is said, without a name.
  const out = [childrenOf(s, 'domain', outside ? { ...domains, coverage: { ...domains.coverage, reasons: [...domains.coverage.reasons, 'DOMAIN_OUTSIDE_SCOPE'] } } : domains)];
  for (const { alias: zone } of zones) {
    const routes = await read({
      operation: ROUTES, place: { account: on.account, zone }, items: asArray, identity: idOf,
      project: (item): Route | null | typeof SKIP => {
        // A route without a script switches Workers off, so only an unreadable item is in doubt.
        if (at(item, 'script') !== on.providerId) return isPlainObject(item) ? SKIP : null;
        const [id, pattern] = [stringAt(item, 'id', HEX32), stringAt(item, 'pattern', NAME)];
        if (id === undefined || pattern === undefined) return null;
        const { extra, hidden } = shape(pattern);
        return make('route', id, zone, pattern, extra, hidden);
      },
    });
    const got = childrenOf(s, 'route', routes);
    out.push({ ...got, observation: { ...got.observation, zone } });
  }
  return out;
}

export interface PagesDeployment extends Child { readonly createdAt: string | undefined; readonly commit: string | undefined; readonly deployed: boolean }
const pagesDeployment = (s: Subject, item: unknown): PagesDeployment | null => {
  const id = stringAt(item, 'id', UUID);
  if (id === undefined) return null;
  const [stage, status, skipped] = [word(at(item, 'latest_stage'), 'name'), word(at(item, 'latest_stage'), 'status'), boolAt(item, 'is_skipped') ?? false];
  const commit = stringAt(at(at(item, 'deployment_trigger'), 'metadata'), 'commit_hash', GIT_SHA);
  const createdAt = timeAt(item, 'created_on');
  return {
    id, createdAt, commit, deployed: stage === 'deploy' && status === 'success' && !skipped, extra: given({ createdAt, stage, status, skipped, commit }),
    node: { kind: 'pages-deployment', providerId: id, facts: {}, within: targetOf(s) },
  };
};
/** Production and preview share one project. Only this environment's deployments are shown. */
export async function readPagesDeployments(s: Subject, environment: Environment): Promise<Children<PagesDeployment>> {
  return childrenOf(s, 'pages-deployment', await s.read({
    operation: PAGES_READ, place: project(s), items: asArray, identity: idOf, project: (item) => (at(item, 'environment') === environment ? pagesDeployment(s, item) : nameAt(item, 'environment') === undefined ? null : SKIP),
  }));
}

export interface PagesProject { /** Null when the answer does not have them. That is not the same as none. */ readonly services: ReadonlyMap<string, string> | null; readonly live: PagesDeployment | null }
export async function readPagesProject(s: Subject, environment: 'preview' | 'production'): Promise<{ readonly found: PagesProject | undefined; readonly coverage: Coverage }> {
  const { items: [seen], coverage } = await s.read({
    operation: PAGES_PROJECT, place: project(s), items: asOne, single: true, identity: () => 'project',
    project: (item) => {
      const config = at(at(item, 'deployment_configs'), environment);
      if (at(item, 'name') !== s.on.providerId || !isPlainObject(config)) return null;
      const services: [string, string][] = [], known = isPlainObject(config['services']);
      for (const [name, v] of Object.entries(known ? config['services'] as JsonObject : {})) {
        const service = stringAt(v, 'service', NAME);
        if (!BINDING.test(name) || service === undefined) return null;
        services.push([name, service]);
      }
      const canonical = at(item, 'canonical_deployment');
      return { services: known ? services.sort() : null, live: at(canonical, 'environment') === environment ? pagesDeployment(s, canonical) : null };
    },
  });
  return { found: seen && { services: seen.services && new Map(seen.services), live: seen.live }, coverage };
}

/** The source is read, measured and dropped inside the projection. */
export async function readSource(s: Subject): Promise<{ readonly found: SourceSummary | undefined; readonly coverage: Coverage }> {
  const { items: [found], coverage } = await s.read({
    operation: SOURCE_READ, place: script(s), items: asOne, single: true, identity: () => 'source',
    project: (item) => { try { return summarizeSource(item); } catch (error) { if (error instanceof Refusal) return null; throw error; } },
  });
  return { found, coverage };
}

/** Pages projects for inventory.list, with the service bindings of this environment as edges. */
export const readPagesProjects: Reader = async ({ scope, read }) => {
  const out: Observation[] = [];
  for (const { alias: account } of scope.accounts) {
    const held = heldIn(scope, account, 'pages-project');
    if (!held.size) continue;
    const { items, coverage } = await read({
      operation: PAGES_PROJECTS.read, place: { account }, items: asArray, identity: (i: { node: ObservedNode }) => nodeId(i.node),
      project: (item): { node: ObservedNode; services: [string, string][] | null } | null | typeof SKIP => {
        const name = nameAt(item, 'name');
        if (name === undefined) return null;
        if (!held.has(name)) return SKIP;
        const config = at(at(item, 'deployment_configs'), scope.environment);
        const date = stringAt(config, 'compatibility_date', /^\d{4}-\d{2}-\d{2}$/);
        const bound = at(config, 'services');
        const services = Object.entries(isPlainObject(bound) ? bound : {}).map(([k, v]) => [k, stringAt(v, 'service', NAME)] as [string, string]);
        return { node: { kind: 'pages-project', providerId: name, facts: date === undefined ? {} : { compatibilityDate: date } }, services: isPlainObject(config) && isPlainObject(bound) && services.every(([, v]) => v !== undefined) ? services : null };
      },
    });
    out.push({
      kind: 'pages-project', account, coverage, nodes: items.map((i) => i.node),
      edges: items.flatMap((i) => (i.services ?? []).map(([label, service]): ObservedEdge => ({ kind: 'dependsOn', from: i.node, to: { kind: 'worker', providerId: service }, label }))),
      edgesComplete: items.filter((i) => i.services !== null).map((i) => ({ from: { kind: 'pages-project', providerId: i.node.providerId }, kinds: ['dependsOn'] })),
    });
  }
  return out;
};
