// A made-up service in production: a Worker with versions and traffic, a Pages
// site with deployments, a database history, browsers and a probe. No connection.
import type { ManualClock } from '../../../core/clock.ts';
import { digestJson, sha256 } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { API_CONTRACT, migrationState, RECEIPT_SCHEMA, sealReceipt, settingRef, type D1Entry, type HealthReceipt, type IdentityReceipt, type ReleaseRecord } from '../dev-release/index.ts';
import { D1, DURABLE_OBJECTS, health, record } from '../dev-release/testing.ts';
import { iso, planChange, refFor, type ApiAnswer, type ApiRequest, type ChangePlan, type ChangeRequest, type Kind, type PlannerContext, type SendContext, type Transport, type Value } from '../planner/index.ts';
import { MemoryLocks, SCOPE, World } from '../planner/testing.ts';
import { RecoveryAdapter, type RecoveryAdapterPorts, webNote, webRef, type ServiceEntry } from './adapter.ts';
import { evidenceRef, type Settlement, releaseEvidence, type CaseConfirmation, type CaseStore, type KnownGood, type OpenInput, type RecoveryCase, type RecoveryPorts } from './cases.ts';
import type { Limits, Package, Probe, StoredState } from './rules.ts';

export const ACCOUNT = 'ac0000000000000000000000000099';
export const SCRIPT = 'lab-api';
export const PROJECT_NAME = 'lab-web';
export const SECRET = 'synthetic-credential-recovery';
export const TARGETS = { worker: 'ref_recovery-worker-01', web: 'ref_recovery-web-0001' } as const;
export const commitOf = (n: number): string => String(n).repeat(40);
const CLASSES: readonly unknown[] = DURABLE_OBJECTS;

export interface Build { readonly n: number; readonly d1?: readonly D1Entry[]; readonly classes?: readonly unknown[]; readonly contract?: string; readonly webContract?: string; readonly assets?: readonly string[] }
/** Release `n`, as the registry knows it. */
export function pack({ n, d1 = D1, classes = CLASSES, contract = API_CONTRACT, webContract = contract, assets = [`/assets/chunk-${n}.js`] }: Build): Package {
  const commit = commitOf(n);
  const entry = `/assets/index-${n}.js`;
  const identity: IdentityReceipt = sealReceipt({ schema: RECEIPT_SCHEMA, mode: 'fixture', kind: 'identity', commit, build: { buildId: `build000${n}`, entry, entrySha256: sha256(`entry ${n}`) }, migrations: migrationState(d1, classes) } as const);
  return {
    commit, identity, d1, classes, api: { artifactDigest: sha256(`api ${n}`), record: record('api', commit, { apiContract: contract }) },
    web: { artifactDigest: sha256(`web ${n}`), record: record('frontend', commit, { apiContract: webContract }), assets: [entry, '/favicon.svg', ...assets] },
  };
}

export type LabFault = 'timeout-before' | 'timeout-after' | 'late' | 'delayed' | { readonly status: number };
export interface Version { readonly id: string; readonly pkg: Package; readonly bindings: readonly JsonObject[]; readonly runtime: JsonObject; readonly by: string; readonly note?: string }
interface Site { readonly id: string; readonly pkg: Package; readonly status: string; readonly environment: string; readonly note?: string }
interface At<T> { readonly at: number; readonly item: T }

export const PROVIDER_BINDINGS: readonly JsonObject[] = [
  { name: 'DB', type: 'd1', id: 'd1-lab' }, { name: 'BUCKET', type: 'r2_bucket', bucket_name: 'lab-files' }, { name: 'GENERATION_JOB', type: 'durable_object_namespace', namespace_id: 'do-lab', class_name: 'GenerationJob' },
  { name: 'SESSION_SECRET', type: 'secret_text' }, { name: 'ENVIRONMENT', type: 'plain_text', text: 'production' },
];
const RESOURCES: ServiceEntry['resources'] = [
  { ref: 'ref_recovery-d1-000001', type: 'd1', id: 'd1-lab' }, { ref: 'ref_recovery-r2-000001', type: 'r2', id: 'lab-files' }, { ref: 'ref_recovery-r2-000002', type: 'r2', id: 'lab-exports' },
  { ref: 'ref_recovery-do-000001', type: 'durable-object', id: 'do-lab' }, { ref: 'ref_recovery-secret-01', type: 'secret', id: 'SESSION_SECRET' },
];
export const ENVIRONMENT_REF = settingRef('production');

export class RecoveryLab implements Transport {
  readonly clock: ManualClock;
  /** Every outgoing call, in order. */
  readonly log: { readonly method: string; readonly path: string; readonly operationId: string; readonly body: JsonObject | null }[] = [];
  readonly effects: string[] = [];
  readonly faults: { readonly on: 'read' | 'traffic' | 'web'; readonly fault: LabFault; readonly delayMs?: number; skip?: number }[] = [];
  /** Runs once, right before the next write is handled. */
  onWrite: (() => void) | null = null;
  versions: Version[] = [];
  sites: Site[] = [];
  apiWorker: string | null = SCRIPT;
  #traffic: (At<readonly { version_id: string; percentage: number }[]> & { readonly mark: string | null; readonly n: number })[] = [];
  #live: At<string>[] = [];
  #late: { at: number; run: () => void }[] = [];
  #n = 0;
  constructor(clock: ManualClock) { this.clock = clock; }

  #id(kind: string): string { this.#n += 1; return `${sha256(`${kind} ${this.#n}`).slice(0, 8)}-0000-4000-8000-${String(this.#n).padStart(12, '0')}`; }
  addVersion(pkg: Package, change: Partial<Version> = {}): string {
    const id = this.#id('version');
    this.versions.unshift({ id, pkg, bindings: PROVIDER_BINDINGS, runtime: { compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], migration_tag: 'v2' }, by: 'version_upload', ...change });
    return id;
  }
  addSite(pkg: Package, change: Partial<Site> = {}): string { const id = this.#id('site'); this.sites.unshift({ id, pkg, status: 'success', environment: 'production', ...change }); return id; }
  setTraffic(versions: readonly { version_id: string; percentage: number }[], delay = 0, mark: string | null = null): void { this.#traffic.unshift({ at: this.clock.now() + delay, item: versions, mark, n: this.#traffic.length + 1 }); }
  setSite(id: string, delay = 0): void { this.#live.unshift({ at: this.clock.now() + delay, item: id }); }
  #settle(): void { const now = this.clock.now(); for (const l of this.#late.filter((x) => x.at <= now)) l.run(); this.#late = this.#late.filter((x) => x.at > now); }
  get traffic(): readonly { version_id: string; percentage: number }[] { this.#settle(); return this.#traffic.find((t) => t.at <= this.clock.now())?.item ?? []; }
  get site(): Site | undefined { this.#settle(); const id = this.#live.find((t) => t.at <= this.clock.now())?.item; return this.sites.find((s) => s.id === id); }
  get writes(): string[] { return this.log.filter((l) => l.method === 'POST').map((l) => `${l.operationId} ${l.path}`); }

  async send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    this.log.push({ method: q.method, path: q.path, operationId: q.operationId, body: q.body ?? null });
    this.#settle();
    if (q.method === 'POST') { const hook = this.onWrite; this.onWrite = null; hook?.(); }
    const on = q.method === 'GET' ? 'read' : q.path.includes('/pages/') ? 'web' : 'traffic';
    const at = this.faults.findIndex((f) => f.on === on);
    let f = this.faults[at] ?? null;
    if (f?.skip) { f.skip -= 1; f = null; } else if (f) this.faults.splice(at, 1);
    const reply = (status: number, result: unknown): ApiAnswer => ({ status, headers: {}, body: JSON.stringify({ success: status < 300, errors: status < 300 ? [] : [{ code: 1, message: `refused for ${SECRET}` }], messages: [], result }) });
    const silent = (): Promise<never> => { queueMicrotask(() => this.clock.advance(context.timeoutMs ?? 5_000)); return new Promise(() => { /* no answer */ }); };
    if (context.credential.secret !== SECRET) return reply(403, null);
    if (f && typeof f.fault === 'object') return reply(f.fault.status, null);
    if (f?.fault === 'timeout-before') return silent();
    if (q.method === 'GET') return this.#get(q, reply);
    if (f?.fault === 'late') { this.#late.push({ at: this.clock.now() + (f.delayMs ?? 30_000), run: () => { this.#post(q, 0, reply); } }); return silent(); }
    const answer = this.#post(q, f?.fault === 'delayed' ? f.delayMs ?? 30_000 : 0, reply);
    return f?.fault === 'timeout-after' ? silent() : answer;
  }

  #show(s: Site | undefined): JsonObject | null {
    return s ? { id: s.id, environment: s.environment, latest_stage: { name: 'deploy', status: s.status }, deployment_trigger: { type: 'ad_hoc', metadata: { branch: 'main', commit_hash: s.pkg.commit, commit_message: s.note ?? webNote(s.pkg.web.artifactDigest, s.pkg.identity.build.buildId) } } } : null;
  }
  #get(q: ApiRequest, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    const [worker, project] = [`/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}`, `/accounts/${ACCOUNT}/pages/projects/${PROJECT_NAME}`];
    if (q.path === `${worker}/versions`) return reply(200, { items: this.versions.slice(0, 100).map((v) => ({ id: v.id, annotations: { 'workers/triggered_by': v.by } })) });
    if (q.path === `${worker}/deployments`) return reply(200, { deployments: this.traffic.length ? this.#traffic.filter((x) => x.at <= this.clock.now()).slice(0, 10).map((x) => ({ id: `dep-${x.n}`, created_on: iso(x.at), versions: x.item, annotations: { 'workers/message': x.mark ?? '' } })) : [] });
    const v = this.versions.find((x) => q.path === `${worker}/versions/${x.id}`);
    if (v) return reply(200, { id: v.id, annotations: { 'workers/tag': v.pkg.commit, 'workers/message': v.note ?? `artifact=${v.pkg.api.artifactDigest}`, 'workers/triggered_by': v.by }, resources: { script: { etag: v.pkg.api.artifactDigest }, ...(Object.keys(v.runtime).length ? { script_runtime: v.runtime } : {}), bindings: v.bindings } });
    if (q.path === project) return reply(200, { name: PROJECT_NAME, canonical_deployment: this.#show(this.site), deployment_configs: { production: { services: this.apiWorker === null ? {} : { API: { service: this.apiWorker, environment: 'production' } } } } });
    const [page, size] = [Number(q.query?.['page']), Number(q.query?.['per_page'])];
    if (q.path === `${project}/deployments`) return size > 25 ? reply(400, null) : reply(200, this.sites.slice((page - 1) * size, page * size).map((s) => this.#show(s)));
    return reply(404, null);
  }
  #post(q: ApiRequest, delay: number, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    if (q.path === `/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/deployments`) {
      const wanted = (q.body ?? {})['versions'] as unknown as { version_id: string; percentage: number }[];
      if (!wanted.every((w) => this.versions.slice(0, 100).some((v) => v.id === w.version_id))) return reply(404, null);
      this.setTraffic(wanted, delay, String(((q.body ?? {})['annotations'] as JsonObject)['workers/message']));
      this.effects.push('traffic');
      return reply(200, { id: 'dep' });
    }
    const s = this.sites.find((x) => q.path === `/accounts/${ACCOUNT}/pages/projects/${PROJECT_NAME}/deployments/${x.id}/rollback`);
    if (!s || s.status !== 'success' || s.environment !== 'production') return reply(404, null);
    this.setSite(s.id, delay);
    this.effects.push('web');
    return reply(200, this.#show(s));
  }
}

export class MemoryCases implements CaseStore {
  readonly docs = new Map<string, RecoveryCase>();
  /** Breaks this many saves, before or after they are stored. */
  fail: { when: 'before' | 'after'; skip: number; times: number } | null = null;
  async get(ref: string): Promise<RecoveryCase | null> { return structuredClone(this.docs.get(ref) ?? null); }
  async open(worker: string): Promise<RecoveryCase | null> { return structuredClone([...this.docs.values()].find((c) => c.packet.workerTarget === worker && c.status === 'open') ?? null); }
  async incidentStart(worker: string, ref: string): Promise<string | null> { return [...this.docs.values()].filter((c) => c.packet.workerTarget === worker && c.packet.incident?.ref === ref).map((c) => c.packet.incident?.startedAt ?? '').sort()[0] ?? null; }
  readonly #plans = new Map<string, string>();
  async byPlan(worker: string, planRef: string): Promise<RecoveryCase | null> { const c = this.docs.get(this.#plans.get(planRef) ?? ''); return c?.packet.workerTarget === worker ? structuredClone(c) : null; }
  async save(next: RecoveryCase): Promise<void> {
    const f = this.fail;
    const broken = f !== null && f.skip-- <= 0 && f.times-- > 0;
    if (broken && f.when === 'before') throw new Error('synthetic store failure');
    if ((this.docs.get(next.ref)?.revision ?? 0) !== next.revision - 1) throw new Error('someone else saved first');
    const other = await this.open(next.packet.workerTarget);
    if (next.status === 'open' && other && other.ref !== next.ref) throw new Error('another case is open');
    this.docs.set(next.ref, structuredClone(next));
    if (next.running !== null) this.#plans.set(next.running, next.ref);
    if (broken) throw new Error('synthetic store failure');
  }
}

export const LIMITS: Limits = { revision: digestJson('synthetic limits 1'), stages: [10, 100], soakMs: 300_000, healthMs: 1_800_000, recoveryMs: 1_800_000, knownGoodMs: 7 * 86_400_000, minRequests: 200, maxErrorPpm: 10_000, maxP95Ms: 800, maxOldClientErrorPpm: 20_000 };
/** What people and browsers get. Tests change it to make a release bad. */
export interface Service { errors: number; requests: number; p95Ms: number; oldClientRequests: number; oldClientErrors: number; health: Partial<Omit<HealthReceipt, 'digest'>>; silent: boolean }

/** Release 1 serves people, and the planner's stand-ins are around it. */
export class RecoveryWorld {
  readonly world = new World();
  readonly clock = this.world.clock;
  readonly lab = new RecoveryLab(this.clock);
  readonly cases = new MemoryCases();
  readonly known = new Map<string, KnownGood>();
  readonly packages = new Map<string, Package>();
  readonly confirmed = new Map<string, CaseConfirmation>();
  readonly settlements = new Map<string, Settlement>();
  readonly missing = new Set<string>();
  readonly service: Service = { errors: 0, requests: 1_000, p95Ms: 120, oldClientRequests: 50, oldClientErrors: 0, health: {}, silent: false };
  limitsNow: Limits | null = LIMITS;
  state: StoredState | null = { d1: D1, classes: CLASSES };
  /** Changes what the probe says. */
  onProbe: (p: Probe) => Probe | null = (p) => p;
  entry: ServiceEntry = {
    workerTarget: TARGETS.worker, webTarget: TARGETS.web, environment: 'production', scopeRef: SCOPE, isolated: false, accountId: ACCOUNT, scriptName: SCRIPT, projectName: PROJECT_NAME, apiBinding: 'API', credentialRef: 'ref_credential-lab-001', resources: RESOURCES,
  };
  readonly one: Package;
  readonly version1: string;
  readonly site1: string;
  readonly ctx: RecoveryPorts & PlannerContext;

  readonly targets: { readonly [K in keyof typeof TARGETS]: string };

  /** A host gives its own handles for the service and what it is bound to, and its own way to the lab. */
  constructor(first: Build = { n: 1 }, execution: 'simulator' | 'read-only' = 'simulator', host: { readonly names?: ReadonlyMap<string, string>; readonly wire?: Pick<RecoveryAdapterPorts, 'transport' | 'credentials'> } = {}) {
    const w = this.world, named = (ref: string): string => host.names?.get(ref) ?? ref, targets = this.targets = { worker: named(TARGETS.worker), web: named(TARGETS.web) };
    this.entry = { ...this.entry, workerTarget: targets.worker, webTarget: targets.web, scopeRef: named(SCOPE) };
    this.one = this.register(first);
    this.state = { d1: this.one.d1, classes: this.one.classes };
    this.version1 = this.lab.addVersion(this.one);
    this.site1 = this.lab.addSite(this.one);
    this.lab.setTraffic([{ version_id: this.version1, percentage: 100 }]);
    this.lab.setSite(this.site1);
    const directory = { find: async (t: string): Promise<ServiceEntry | null> => (Object.values(targets).includes(t) ? this.entry : null) };
    const adapter = new RecoveryAdapter({ clock: this.clock, transport: this.lab, requestId: '00000000-0000-4000-8000-000000000099', credentials: { resolve: (ref) => (ref === this.entry.credentialRef ? { ref, secret: SECRET } : null) }, ...host.wire, directory, execution });
    const knownGood = { get: async (ref: string): Promise<KnownGood | null> => structuredClone(this.known.get(ref) ?? null), put: async (k: KnownGood): Promise<void> => { this.known.set(k.ref, structuredClone(k)); } };
    for (const [ref, kind, alias] of [[targets.worker, 'worker.deployment', SCRIPT], [targets.web, 'pages.deployment', PROJECT_NAME]] as const) w.cloud.resources.set(ref, { ref, kind, alias, value: null, environment: 'production', scopeRef: this.entry.scopeRef, isolated: false, dependents: [], manager: 'wrangler' });
    this.ctx = {
      clock: this.clock, catalogue: w.catalogue, policy: w.policy, prices: w.prices, desired: w.desired, snapshots: w.snapshots, ownership: w.ownership, ledger: w.ledger, approvals: w.approvals, plans: w.plans, projectRef: w.projectRef, actorRef: w.actorRef,
      evidence: releaseEvidence(knownGood, w.evidence), observer: adapter, provider: adapter, adapter, directory, cases: this.cases, knownGood, locks: new MemoryLocks(),
      packages: { get: async (c) => this.packages.get(c) ?? null }, state: { read: async () => this.state }, assets: { missing: async (_t, _r, paths) => paths.filter((p) => this.missing.has(p)) },
      probe: { look: async (q) => this.#probe(q.versionRef, q.since) }, limits: { current: async () => this.limitsNow }, confirmations: { get: async (ref) => this.confirmed.get(ref) ?? null }, settlements: { get: async (ref) => this.settlements.get(ref) ?? null },
    };
  }

  register(b: Build): Package { const p = pack(b); this.packages.set(p.commit, p); return p; }
  /** Uploads both sides of a release. Nobody sees it yet. */
  upload(b: Build, change: Partial<Version> = {}): { pkg: Package; version: string } { const pkg = this.register(b); return { pkg, version: this.lab.addVersion(pkg, change) }; }
  versionRef(id: string): string { return refFor('version', { account: ACCOUNT, script: SCRIPT, id }); }

  #probe(versionRef: string, since: string): Probe | null {
    const s = this.service;
    const [top] = [...this.lab.traffic].sort((a, b) => b.percentage - a.percentage);
    const [api, web] = [this.lab.versions.find((v) => v.id === top?.version_id)?.pkg, this.lab.site?.pkg];
    if (s.silent || !api || !web) return null;
    const now = iso(this.clock.now());
    const receipt = health(web.identity.digest, { environment: 'production', ...s.health });
    return this.onProbe({
      at: now, frontend: web.web.record as ReleaseRecord, api: api.api.record, receipt, receiptOf: { digest: receipt.digest, at: now, versionRef },
      window: { versionRef, from: since, to: now, requests: s.requests, errors: s.errors, p95Ms: s.p95Ms, oldClientRequests: s.oldClientRequests, oldClientErrors: s.oldClientErrors },
    });
  }

  /** A plan for the next step of a case, through the real planner, and a person who approves it and its risks. */
  async approved(c: RecoveryCase, codes: readonly string[] | null = null): Promise<{ plan: ChangePlan; planRef: string; grantRef: string }> {
    const s = c.packet.steps[c.done];
    if (!s) throw new Error('the case has no next step');
    const kind: Kind = s.side === 'web' ? 'pages.deployment' : 'worker.deployment';
    const targetRef = this.targets[s.side];
    return this.planned({ action: s.action, kind, targetRef, value: s.value, recoveryRef: s.action === 'rollback' ? evidenceRef(String(c.packet.knownGoodRef), s.side) : null }, c, codes);
  }
  async planned(q: Pick<ChangeRequest, 'action' | 'kind' | 'targetRef'> & { value: Value; recoveryRef: string | null }, c: RecoveryCase, codes: readonly string[] | null = null): Promise<{ plan: ChangePlan; planRef: string; grantRef: string }> {
    const w = this.world;
    const snapshot = await this.ctx.adapter.read(q.targetRef, q.kind);
    w.addSnapshot(snapshot);
    const plan = await planChange({ action: q.action, kind: q.kind, targetRef: q.targetRef, desiredRef: w.want(q.kind, q.value, { recoveryRef: q.recoveryRef }), snapshotRef: snapshot.ref, ownerRef: (await w.ownership.claims(q.targetRef)).claims[0]?.ref ?? '' }, this.ctx);
    await w.plans.put(plan);
    this.confirmed.set(plan.ref, { planRef: plan.ref, caseRef: c.ref, codes: codes ?? c.packet.findings.map((f) => f.code), principalRef: 'ref_person-reviewer01', principalKind: 'human', at: iso(this.clock.now()) });
    return { plan, planRef: plan.ref, grantRef: w.approve(plan) };
  }
  /** The tool call for a plan. */
  input(c: RecoveryCase, a: { plan: ChangePlan; grantRef: string }, change: Record<string, unknown> = {}): Record<string, unknown> {
    const variant = a.plan.operation?.id.split('/')[1];
    return { v: 1, requestId: '00000000-0000-4000-8000-000000000099', target: a.plan.target.ref, change: variant, planRef: a.plan.ref, grantRef: a.grantRef, knownGoodRef: c.packet.knownGoodRef, ...change };
  }
  /** The frontend command of the product, run by a person. */
  deploySite(pkg: Package): void { this.lab.setSite(this.lab.addSite(pkg)); }
  webRef(pkg: Package): string { return webRef(PROJECT_NAME, pkg.commit, pkg.web.artifactDigest); }
  incident(): NonNullable<OpenInput['incident']> { return { ref: 'ref_incident-000000001', startedAt: iso(this.clock.now()) }; }
}
