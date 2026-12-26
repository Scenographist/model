// A made-up Cloudflare for one account's Workers, versions, deployments and builds,
// and everything else a release needs in a test. It opens no connection.
import type { ManualClock } from '../../../core/clock.ts';
import { sha256 } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { iso, refFor, type Binding, type ChangePlan, type EffectPorts, type Kind, type Snapshot, type Value } from '../planner/index.ts';
import { SCOPE, World } from '../planner/testing.ts';
import {
  type AdapterPorts, artifactDigest, PINNED_BUILD_COMMAND, settingRef, STAGE_ONLY_COMMAND, triggerDigest, triggerRest, WorkerAdapter, type ApiAnswer, type ApiRequest, type BuildRecord, type Payload, type SendContext, type Transport, type TriggerDefinition, type WorkerEntry,
} from './adapter.ts';
import { API_CONTRACT, CAPABILITY_VERSION, migrationState, RECEIPT_SCHEMA, sealReceipt, type HealthReceipt, type IdentityReceipt, type PreflightReport, type ReleaseRecord } from './product.ts';
import type { Probe, ReleaseInput, ReleasePorts, ReleaseStore, Release } from './release.ts';

export const ACCOUNT = 'ac00000000000000000000000000de01';
export const SCRIPT = 'scenographist-dev-lab';
export const TAG = 'tag0000000000000000000000000de01';
export const TRIGGER_UUID = '00000000-0000-4000-8000-0000000000a1';
export const TARGETS = { version: 'ref_worker-version-dev1', deployment: 'ref_worker-deploy-dev1', trigger: 'ref_worker-trigger-dev1' } as const;
type Targets = { readonly [K in keyof typeof TARGETS]: string };
export const SECRET = 'synthetic-credential-dev';
export const COMMIT_1 = '1'.repeat(40);
export const COMMIT_2 = '2'.repeat(40);
export const LOCKFILE = sha256('lockfile');

export type LabFault =
  /** Nothing arrives, no answer. */
  | 'timeout-before'
  /** It is done, no answer. */
  | 'timeout-after'
  /** No answer now, and it is done after `delayMs`. */
  | 'late'
  /** Done, but reads show it after `delayMs`. */
  | 'delayed'
  | 'garbage-after'
  | { readonly status: number };
interface Script { readonly on: 'build' | 'upload' | 'traffic' | 'read'; readonly fault: LabFault; readonly delayMs?: number; skip?: number }
export interface LabVersion { readonly id: string; readonly modules: Payload['modules']; readonly main: string; readonly runtime: JsonObject; readonly bindings: readonly JsonObject[]; readonly annotations: JsonObject; readonly buildUuid: string | null }
interface LabBuild { readonly uuid: string; readonly commit: string; readonly startedAt: number; readonly build: string; readonly deploy: string; readonly outcome: string; readonly ms: number; done: boolean }
interface Shown<T> { readonly at: number; readonly item: T }

/** Counts what changes. `log` is the full list of outgoing calls. */
export class WorkerLab implements Transport {
  readonly clock: ManualClock;
  readonly log: { readonly method: string; readonly path: string; readonly operationId: string; readonly body: JsonObject | null }[] = [];
  readonly effects: { readonly what: 'build' | 'upload' | 'traffic'; readonly id: string }[] = [];
  readonly faults: Script[] = [];
  trigger: Omit<TriggerDefinition, 'rest' | 'others'> = { branch: 'develop', buildCommand: PINNED_BUILD_COMMAND, deployCommand: STAGE_ONLY_COMMAND, rootDirectory: '/' };
  /** What else Cloudflare says about the trigger, and other triggers of the same Worker. */
  triggerMore: JsonObject = { trigger_name: 'dev', branch_excludes: [], path_includes: ['*'], path_excludes: [], created_on: '2026-01-01T00:00:00Z' };
  otherTriggers: readonly JsonObject[] = [];
  get rawTrigger(): JsonObject { return { ...this.triggerMore, trigger_uuid: TRIGGER_UUID, branch_includes: [this.trigger.branch], build_command: this.trigger.buildCommand, deploy_command: this.trigger.deployCommand, root_directory: this.trigger.rootDirectory }; }
  get definition(): TriggerDefinition { return { ...this.trigger, rest: triggerRest(this.rawTrigger), others: this.otherTriggers.length }; }
  /** What the next build makes. */
  buildResult: { outcome: string; ms: number; payload: Payload | null; runtime?: JsonObject; bindings?: readonly JsonObject[]; deploys?: boolean } = { outcome: 'success', ms: 120_000, payload: null };
  #versions: Shown<LabVersion>[] = [];
  #deployments: Shown<{ id: string; versions: readonly { version_id: string; percentage: number }[]; annotations: JsonObject }>[] = [];
  #builds: LabBuild[] = [];
  #late: { at: number; run: () => void }[] = [];
  #n = 0;

  constructor(clock: ManualClock) { this.clock = clock; }

  #id(kind: string): string { return `${sha256(`${kind} ${++this.#n}`).slice(0, 8)}-0000-4000-8000-${String(this.#n).padStart(12, '0')}`; }
  get builds(): readonly LabBuild[] { return this.#builds; }
  get traffic(): readonly { version_id: string; percentage: number }[] { this.#settle(); return this.#deployments[0]?.item.versions ?? []; }
  version(id: string): LabVersion | undefined { return this.#versions.find((v) => v.item.id === id)?.item; }
  count(what: 'build' | 'upload' | 'traffic'): number { this.#settle(); return this.effects.filter((e) => e.what === what).length; }
  get writes(): number { return this.log.filter((l) => l.method === 'POST').length; }

  /** Puts a version there without a call, as an earlier release or as someone else's change. */
  seedVersion(v: Omit<LabVersion, 'id'>, at = this.clock.now()): string { const id = this.#id('version'); this.#versions.unshift({ at, item: { ...v, id } }); return id; }
  seedTraffic(versions: readonly { version_id: string; percentage: number }[], at = this.clock.now(), annotations: JsonObject = {}): void { this.#deployments.unshift({ at, item: { id: this.#id('deployment'), versions, annotations } }); }
  /** Somebody else's build, long done. It made no version that is still there. */
  seedBuild(commit: string): void { this.#builds.unshift({ uuid: this.#id('build'), commit, startedAt: 0, build: this.trigger.buildCommand, deploy: this.trigger.deployCommand, outcome: 'success', ms: 0, done: true }); }
  dropVersion(id: string): void { this.#versions = this.#versions.filter((v) => v.item.id !== id); }

  #settle(): void {
    const now = this.clock.now();
    for (const l of this.#late.filter((x) => x.at <= now)) l.run();
    this.#late = this.#late.filter((x) => x.at > now);
    for (const b of this.#builds.filter((x) => !x.done && x.startedAt + x.ms <= now)) {
      b.done = true;
      const r = this.buildResult;
      if (b.outcome !== 'success' || !r.payload) continue;
      const id = this.seedVersion({ modules: r.payload.modules, main: r.payload.main, runtime: r.runtime ?? {}, bindings: r.bindings ?? [], annotations: {}, buildUuid: b.uuid });
      this.effects.push({ what: 'upload', id });
      if (r.deploys) { this.seedTraffic([{ version_id: id, percentage: 100 }]); this.effects.push({ what: 'traffic', id }); }
    }
  }
  #seen<T>(list: readonly Shown<T>[]): T[] { return list.filter((x) => x.at <= this.clock.now()).map((x) => x.item); }

  async send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    this.log.push({ method: q.method, path: q.path, operationId: q.operationId, body: q.body ?? null });
    this.#settle();
    const step = q.method === 'GET' ? 'read' : q.path.endsWith('/versions') ? 'upload' : q.path.endsWith('/deployments') ? 'traffic' : 'build';
    const at = this.faults.findIndex((f) => f.on === step);
    let script: Script | null = this.faults[at] ?? null;
    if (script?.skip) { script.skip -= 1; script = null; } else if (script) this.faults.splice(at, 1);
    const fault = script?.fault ?? null;
    const delay = script?.delayMs ?? 30_000;
    const reply = (status: number, result: unknown): ApiAnswer => ({ status, headers: {}, body: JSON.stringify({ success: status < 300, errors: status < 300 ? [] : [{ code: 1, message: `refused for ${SECRET}` }], messages: [], result }) });
    const silent = (): Promise<never> => { queueMicrotask(() => this.clock.advance(context.timeoutMs ?? 5_000)); return new Promise(() => { /* no answer */ }); };
    if (context.credential.secret !== SECRET) return reply(403, null);
    if (fault !== null && typeof fault === 'object') return reply(fault.status, null);
    if (fault === 'timeout-before') return silent();
    if (q.method === 'GET') return this.#get(q, reply);
    if (fault === 'late') { this.#late.push({ at: this.clock.now() + delay, run: () => { this.#post(q, 0, reply); } }); return silent(); }
    const answer = this.#post(q, fault === 'delayed' ? delay : 0, reply);
    if (fault === 'timeout-after') return silent();
    return fault === 'garbage-after' ? { status: 200, headers: {}, body: '<html>' } : answer;
  }

  #get(q: ApiRequest, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    const worker = `/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}`;
    const builds = `/accounts/${ACCOUNT}/builds`;
    const show = (b: LabBuild): JsonObject => ({
      build_uuid: b.uuid, trigger_uuid: TRIGGER_UUID, status: b.done ? 'stopped' : 'running', build_outcome: b.done ? b.outcome : null,
      build_trigger_metadata: { commit_hash: b.commit, branch: this.trigger.branch, build_command: b.build, deploy_command: b.deploy },
    });
    if (q.path === `${worker}/versions`) return reply(200, { items: this.#seen(this.#versions).slice(0, 100).map((v, i, all) => ({ id: v.id, number: all.length - i })) });
    if (q.path.startsWith(`${worker}/versions/`)) {
      const v = this.#seen(this.#versions).find((x) => q.path === `${worker}/versions/${x.id}`);
      if (!v) return reply(404, null);
      return reply(200, { id: v.id, annotations: v.annotations, resources: { script: { etag: artifactDigest(v) }, ...(Object.keys(v.runtime).length ? { script_runtime: v.runtime } : {}), bindings: v.bindings } });
    }
    if (q.path === `${worker}/deployments`) return reply(200, { deployments: this.#seen(this.#deployments) });
    if (q.path === `${builds}/workers/${TAG}/triggers`) return reply(200, [this.rawTrigger, ...this.otherTriggers]);
    if (q.path === `${builds}/workers/${TAG}/builds`) { const [page, size] = [Number(q.query?.['page'] ?? 1), Number(q.query?.['per_page'] ?? 50)]; return reply(200, this.#builds.map(show).slice((page - 1) * size, page * size)); }
    if (q.path === `${builds}/builds`) return reply(200, this.#builds.filter((b) => b.uuid === this.version(String(q.query?.['version_ids']))?.buildUuid).map(show));
    const one = this.#builds.find((b) => q.path === `${builds}/builds/${b.uuid}`);
    return one ? reply(200, show(one)) : reply(404, null);
  }

  #post(q: ApiRequest, delay: number, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    const body = q.body ?? {};
    const at = this.clock.now() + delay;
    if (q.path === `/accounts/${ACCOUNT}/builds/triggers/${TRIGGER_UUID}/builds`) {
      const b: LabBuild = { uuid: this.#id('build'), commit: String(body['commit_hash']), startedAt: this.clock.now(), build: this.trigger.buildCommand, deploy: this.trigger.deployCommand, outcome: this.buildResult.outcome, ms: this.buildResult.ms, done: false };
      this.#builds.unshift(b);
      this.effects.push({ what: 'build', id: b.uuid });
      return reply(200, { build_uuid: b.uuid, status: 'queued' });
    }
    if (q.path === `/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/versions`) {
      const m = body['metadata'] as JsonObject;
      // A binding to static files needs the files, new or kept.
      if ((m['bindings'] as readonly JsonObject[]).some((b) => b['type'] === 'assets') && m['keep_assets'] !== true) return reply(400, null);
      const kept = (this.#versions[0]?.item.bindings ?? []).filter((b) => (m['keep_bindings'] as readonly string[]).includes(String(b['type'])));
      const id = this.seedVersion({
        modules: body['modules'] as unknown as Payload['modules'], main: String(m['main_module']), annotations: m['annotations'] as JsonObject, buildUuid: null, bindings: [...m['bindings'] as readonly JsonObject[], ...kept],
        runtime: { compatibility_date: m['compatibility_date'], compatibility_flags: m['compatibility_flags'], migration_tag: this.#versions[0]?.item.runtime['migration_tag'] ?? null },
      }, at);
      this.effects.push({ what: 'upload', id });
      return reply(200, { id });
    }
    if (q.path === `/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/deployments`) {
      const versions = body['versions'] as unknown as { version_id: string; percentage: number }[];
      if (!versions.every((v) => this.version(v.version_id))) return reply(404, null);
      this.seedTraffic(versions, at, body['annotations'] as JsonObject);
      this.effects.push({ what: 'traffic', id: versions[0]?.version_id ?? '' });
      return reply(200, { id: this.#deployments[0]?.item.id });
    }
    return reply(404, null);
  }
}

export const payload = (text: string): Payload => ({ main: 'index.js', modules: [{ name: 'index.js', text: `export default { fetch: () => new Response(${JSON.stringify(text)}) };` }], settings: { ENVIRONMENT: 'development', RL_DEFAULT: { namespace_id: '1001', simple: { limit: 60, period: 60 } } } });
const RESOURCES: WorkerEntry['resources'] = [
  { ref: 'ref_dev-lab-d1-000001', type: 'd1', id: '00000000-0000-4000-8000-0000000000d1' }, { ref: 'ref_dev-lab-r2-000001', type: 'r2', id: 'dev-lab-files' }, { ref: 'ref_dev-lab-queue-0001', type: 'queue', id: 'dev-lab-jobs' },
  { ref: 'ref_dev-lab-do-job-001', type: 'durable-object', id: 'dons-job' }, { ref: 'ref_dev-lab-secret-001', type: 'secret', id: 'SESSION_SECRET' },
];
const KIND_OF: Partial<Record<Binding['type'], Kind>> = { d1: 'd1.database', r2: 'r2.bucket', queue: 'queue', 'durable-object': 'do.namespace' };
/** The product's bindings, as a development Worker has them. */
export const BINDINGS: readonly Binding[] = [
  { name: 'DB', type: 'd1', ref: 'ref_dev-lab-d1-000001' }, { name: 'BUCKET', type: 'r2', ref: 'ref_dev-lab-r2-000001' }, { name: 'GENERATION_QUEUE', type: 'queue', ref: 'ref_dev-lab-queue-0001' },
  { name: 'GENERATION_JOB', type: 'durable-object', ref: 'ref_dev-lab-do-job-001' }, { name: 'SESSION_SECRET', type: 'secret', ref: 'ref_dev-lab-secret-001' }, { name: 'ASSETS', type: 'assets', ref: null },
  { name: 'CF_VERSION_METADATA', type: 'version-metadata', ref: null }, { name: 'RL_DEFAULT', type: 'ratelimit', ref: settingRef(payload('').settings['RL_DEFAULT'] as JsonObject) }, { name: 'ENVIRONMENT', type: 'var-digest', ref: settingRef('development') },
];
export const PROVIDER_BINDINGS: readonly JsonObject[] = [
  { name: 'DB', type: 'd1', id: '00000000-0000-4000-8000-0000000000d1' }, { name: 'BUCKET', type: 'r2_bucket', bucket_name: 'dev-lab-files' }, { name: 'GENERATION_QUEUE', type: 'queue', queue_name: 'dev-lab-jobs' },
  { name: 'GENERATION_JOB', type: 'durable_object_namespace', namespace_id: 'dons-job', class_name: 'GenerationJob' }, { name: 'SESSION_SECRET', type: 'secret_text' }, { name: 'ASSETS', type: 'assets' },
  { name: 'CF_VERSION_METADATA', type: 'version_metadata' }, { name: 'RL_DEFAULT', type: 'ratelimit', namespace_id: '1001', simple: { limit: 60, period: 60 } }, { name: 'ENVIRONMENT', type: 'plain_text', text: 'development' },
];
export const RUNTIME: JsonObject = { compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], migration_tag: 'v2' };

export const D1 = [{ name: '0001_first.sql', sha256: sha256('one') }, { name: '0002_second.sql', sha256: sha256('two') }];
export const DURABLE_OBJECTS = [{ tag: 'v1', new_sqlite_classes: ['GenerationJob'] }, { tag: 'v2', new_sqlite_classes: ['SceneGraph'] }];
export const identity = (commit = COMMIT_2, d1 = D1, objects: readonly unknown[] = DURABLE_OBJECTS): IdentityReceipt => sealReceipt({
  schema: RECEIPT_SCHEMA, mode: 'fixture', kind: 'identity', commit, build: { buildId: `b-${commit.slice(0, 8)}`, entry: '/assets/index-abc.js', entrySha256: sha256(`entry ${commit}`) }, migrations: migrationState(d1, objects),
} as const);
export const preflight = (change: Partial<PreflightReport> = {}): PreflightReport => ({ target: 'preview', ok: true, remote: 'verified', findings: [{ code: 'REMOTE_OK', level: 'info', field: 'target', message: 'synthetic' }], migrationDigest: sha256('migrations'), ...change });
export const record = (component: ReleaseRecord['component'], commit = COMMIT_2, change: Partial<ReleaseRecord> = {}): ReleaseRecord =>
  ({ component, artifactId: commit, revision: commit, builtAt: '2026-01-01T00:00:00.000Z', apiContract: API_CONTRACT, capabilityContract: CAPABILITY_VERSION, ...change });
export const health = (release: string, change: Partial<Omit<HealthReceipt, 'digest'>> = {}): HealthReceipt => sealReceipt({
  schema: RECEIPT_SCHEMA, mode: 'fixture', kind: 'health', release, environment: 'preview', origin: 'loopback', outcome: 'passed', code: null, releasePair: 'compatible',
  checks: { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: 'passed' }, ...change,
} as const);

class MemoryReleases implements ReleaseStore {
  readonly docs = new Map<string, Release>();
  /** Breaks this many saves: before or after they are stored. */
  fail: { when: 'before' | 'after'; skip: number; times: number } | null = null;
  async get(ref: string): Promise<Release | null> { return structuredClone(this.docs.get(ref) ?? null); }
  async save(next: Release): Promise<void> {
    const f = this.fail;
    const broken = f !== null && f.skip-- <= 0 && f.times-- > 0;
    if (broken && f.when === 'before') throw new Error('synthetic store failure');
    if ((this.docs.get(next.ref)?.revision ?? 0) !== next.revision - 1) throw new Error('someone else saved first');
    this.docs.set(next.ref, structuredClone(next));
    if (broken) throw new Error('synthetic store failure');
  }
}

/** One development Worker that serves release 1, and the planner's stand-ins around it. */
export class ReleaseWorld {
  readonly world = new World();
  readonly clock = this.world.clock;
  readonly lab = new WorkerLab(this.clock);
  readonly releases = new MemoryReleases();
  readonly payloads = new Map<string, Payload>();
  /** What the builds recorded. Both releases have the same static files. */
  readonly records = new Map<string, BuildRecord>();
  built(p: Payload, sourceCommit: string, change: Partial<BuildRecord> = {}): void {
    const digest = artifactDigest(p);
    this.payloads.set(digest, p);
    this.records.set(digest, { artifactDigest: digest, sourceCommit, buildCommand: PINNED_BUILD_COMMAND, lockfileDigest: LOCKFILE, assetsDigest: sha256('static files'), ...change });
  }
  entry: WorkerEntry = {
    versionTarget: TARGETS.version, deploymentTarget: TARGETS.deployment, trigger: { ref: TARGETS.trigger, uuid: TRIGGER_UUID }, alias: SCRIPT, scopeRef: SCOPE, environment: 'development', isolated: true, accountId: ACCOUNT, scriptName: SCRIPT,
    scriptTag: TAG, credentialRef: 'ref_credential-dev-00001', resources: RESOURCES,
  };
  /** The digests of the migrations that the development database has. */
  migrations: IdentityReceipt['migrations'] | null = identity().migrations;
  /** What the probe answers. By default it follows the traffic. */
  probe: ((release: Release) => Probe) | null = null;
  readonly version1: string;
  readonly adapter: WorkerAdapter;
  readonly ports: ReleasePorts;
  readonly #targets: Targets;
  readonly #bindings: typeof BINDINGS;

  /** A host gives its own handles for this Worker and what it is bound to, and its own way to the lab. */
  constructor(host: { readonly names?: ReadonlyMap<string, string>; readonly wire?: Pick<AdapterPorts, 'transport' | 'credentials'> } = {}) {
    const named = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_k, v: unknown) => (typeof v === 'string' ? host.names?.get(v) ?? v : v)) as T;
    const targets = this.#targets = named<Targets>(TARGETS), resources = named(RESOURCES);
    this.#bindings = named(BINDINGS);
    const mine = (ref: string): boolean => Object.values(targets).includes(ref);
    this.entry = { ...this.entry, versionTarget: targets.version, deploymentTarget: targets.deployment, trigger: { ref: targets.trigger, uuid: TRIGGER_UUID }, scopeRef: named(SCOPE), resources };
    const first = payload('release 1');
    this.built(first, COMMIT_1);
    this.version1 = this.lab.seedVersion({ modules: first.modules, main: first.main, runtime: RUNTIME, bindings: PROVIDER_BINDINGS, buildUuid: null, annotations: { 'workers/tag': COMMIT_1, 'workers/message': `artifact=${artifactDigest(first)}` } });
    this.lab.seedTraffic([{ version_id: this.version1, percentage: 100 }]);
    for (const r of resources) { const kind = KIND_OF[r.type]; if (kind) this.world.cloud.resources.set(r.ref, { ref: r.ref, kind, alias: r.id, value: this.#resourceValue(kind), environment: 'development', scopeRef: this.entry.scopeRef, isolated: true, dependents: [], manager: 'api' }); }
    const next = payload('release 2');
    this.built(next, COMMIT_2);
    this.lab.buildResult = { outcome: 'success', ms: 120_000, payload: next, runtime: RUNTIME, bindings: PROVIDER_BINDINGS };
    this.adapter = new WorkerAdapter({
      clock: this.clock, transport: this.lab, requestId: '00000000-0000-4000-8000-000000000001', payloads: { get: async (d) => this.payloads.get(d) ?? null },
      credentials: { resolve: (ref) => (ref === this.entry.credentialRef ? { ref, secret: SECRET } : null) }, ...host.wire,
      directory: { find: async (ref) => (mine(ref) ? this.entry : null) },
    });
    // The planner reads bound resources from its own stand-in and this Worker from the lab.
    const observer = { read: (ref: string, kind: Kind): Promise<Snapshot> => (mine(ref) ? this.adapter.read(ref, kind) : this.world.cloud.read(ref)), landed: (ref: string, kind: Kind, key: string): Promise<boolean> => (mine(ref) ? this.adapter.landed(ref, kind, key) : Promise.resolve(false)) };
    const w = this.world;
    this.ports = {
      clock: this.clock, ledger: w.ledger, approvals: w.approvals, catalogue: w.catalogue, policy: w.policy, prices: w.prices, desired: w.desired, evidence: w.evidence, observer, provider: this.adapter,
      ownership: { claims: (ref: string) => this.#owned(ref) }, plans: w.plans, adapter: this.adapter, directory: { find: async () => this.entry }, payloads: { get: async (d) => this.payloads.get(d) ?? null }, builds: { get: async (d) => this.records.get(d) ?? null }, releases: this.releases,
      migrations: { applied: async () => this.migrations },
      health: { probe: async (r) => (this.probe ?? ((x) => this.follow(x)))(r) },
    };
  }
  #resourceValue(kind: Kind): Value {
    return kind === 'queue' ? { name: 'dev-lab-jobs' } : kind === 'do.namespace' ? { worker: SCRIPT, binding: 'GENERATION_JOB', className: 'GenerationJob', storage: 'sqlite', history: [{ tag: 'v1', digest: sha256('v1') }] } : { name: 'dev-lab' };
  }
  #owned(ref: string): ReturnType<EffectPorts['ownership']['claims']> {
    const kind = this.#kind(ref);
    if (kind) this.world.cloud.resources.set(ref, { ref, kind, alias: SCRIPT, value: null, environment: 'development', scopeRef: this.entry.scopeRef, isolated: true, dependents: [], manager: kind === 'worker.build' ? 'api' : 'wrangler' });
    return this.world.ownership.claims(ref);
  }
  #kind(ref: string): Kind | null { const t = this.#targets; return ref === t.version ? 'worker.version' : ref === t.deployment ? 'worker.deployment' : ref === t.trigger ? 'worker.build' : null; }

  versionRef(id: string): string { return refFor('version', { account: ACCOUNT, script: SCRIPT, id }); }
  /** A healthy answer from whatever version has most of the traffic. */
  follow(r: Release): Probe {
    const id = [...this.lab.traffic].sort((a, b) => b.percentage - a.percentage)[0]?.version_id ?? '';
    return { servingVersionRef: this.versionRef(id), receipt: health(r.packet.identity.digest), frontend: record('frontend'), api: record('api') };
  }
  input(change: Partial<ReleaseInput> = {}): ReleaseInput {
    return {
      environment: 'development', versionTarget: this.#targets.version, recipe: 'direct-upload', sourceCommit: COMMIT_2, artifactDigest: artifactDigest(payload('release 2')), compatibilityDate: '2026-08-01', compatibilityFlags: ['nodejs_compat'],
      bindings: this.#bindings, migrationTag: 'v2', buildCommand: PINNED_BUILD_COMMAND, lockfileDigest: LOCKFILE, identity: identity(), preflight: preflight(), triggerDigest: null, buildRun: 1, ...change,
    };
  }
  buildInput(change: Partial<ReleaseInput> = {}): ReleaseInput { return this.input({ recipe: 'workers-build', triggerDigest: triggerDigest(this.lab.definition), ...change }); }

  /** Plans one step through the real planner and lets a person approve it. */
  async approved(kind: Kind, value: Value, removes: readonly string[] = []): Promise<{ plan: ChangePlan; planRef: string; grantRef: string }> {
    const { planChange } = await import('../planner/index.ts');
    const target = this.#targets[kind === 'worker.version' ? 'version' : kind === 'worker.deployment' ? 'deployment' : 'trigger'];
    const snapshot = await this.adapter.read(target, kind);
    this.world.addSnapshot(snapshot);
    const w = this.world;
    const ctx = { ...w, clock: this.clock, ownership: this.ports.ownership } as unknown as World;
    const claims = await this.ports.ownership.claims(target);
    const plan = await planChange({ action: kind === 'worker.deployment' ? 'deploy' : snapshot.value === null ? 'create' : 'update', kind, targetRef: target, desiredRef: w.want(kind, value, { removes }), snapshotRef: snapshot.ref, ownerRef: claims.claims[0]?.ref ?? '' }, ctx);
    await w.plans.put(plan);
    return { plan, planRef: plan.ref, grantRef: w.approve(plan) };
  }
  now(): string { return iso(this.clock.now()); }
}
