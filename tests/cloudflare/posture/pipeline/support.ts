// The whole pipeline on the real transport (#82), simulator (#74), profile
// (#75), policy (#83) and ledger (#84). Only the provider is synthetic.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import type { Fragment, Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { childKeyOf, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createStateMap, STATE_FRAGMENT, STATE_READERS, TEMPLATE_TEXTS } from '../../../../src/cloudflare/inventory/state-map/index.ts';
import { createWorkerMap, declarationOf, pagesConfig, readPagesProjects, WORKER_FRAGMENT, workerConfig } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { CONTROLS_FRAGMENT, createControls } from '../../../../src/cloudflare/posture/controls/index.ts';
import { createPosture, FINDINGS_FRAGMENT } from '../../../../src/cloudflare/posture/findings/index.ts';
import { createPipeline, type Report, type RunInput } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { allDocuments, createMetrics, METRICS_FRAGMENT } from '../../../../src/cloudflare/signals/analytics/index.ts';
import INCIDENT_FRAGMENT from '../../../../src/cloudflare/signals/incident-evidence/fragment.ts';
import { idFor, type Kind } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { integrated } from '../../inventory/graph/support/integrated.ts';

export const REVIEW = 'https://github.com/synthetic/project/pull/7';
export const DAY = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
const LIMITS = { enabled: true, maxDuration: 86_400, maxNumberOfFields: 30, maxPageSize: 10_000, notOlderThan: 2_678_400 };
export const FRAGMENTS: readonly Fragment[] = [INVENTORY_FRAGMENT, WORKER_FRAGMENT, STATE_FRAGMENT, CONTROLS_FRAGMENT, METRICS_FRAGMENT, INCIDENT_FRAGMENT, FINDINGS_FRAGMENT];
/** What the simulated Worker has, as its Wrangler file would say it. */
const CONFIG = (environment: string, suffix: string, id: (kind: string, n?: number) => string): string => {
  const at = environment === 'development' ? '' : `env.${environment}.`;
  return `name = "stage-app-dev"
compatibility_date = "2025-12-01"
${at ? `[env.${environment}]\nname = "stage-app${suffix}"` : ''}
workers_dev = false
preview_urls = false
triggers = { crons = ["0 3 * * *"] }
[[${at}d1_databases]]
binding = "DB"
database_name = "stage-db${suffix}"
database_id = "${id('d1')}"
[[${at}r2_buckets]]
binding = "ASSETS"
bucket_name = "stage-assets${suffix}"
[[${at}kv_namespaces]]
binding = "CACHE"
id = "${id('kv')}"
[[${at}queues.producers]]
binding = "JOBS"
queue = "stage-jobs${suffix}"
[[${at}durable_objects.bindings]]
name = "ROOMS"
class_name = "Room"
[[${at}queues.consumers]]
queue = "stage-jobs${suffix}"
dead_letter_queue = "stage-jobs-dlq${suffix}"
`;
};

const DB = new DatabaseSync(':memory:');
DB.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO d1_migrations (name) VALUES ('0001_first.sql')");

type Answer = { status: number; headers: Record<string, string>; body: string };
export const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Answer => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: typeof value === 'string' ? value : JSON.stringify(value) });
export const ok = (result: unknown): Answer => json({ success: true, errors: [], messages: [], result });
export interface Wire { readonly method: string; readonly path: string; readonly operationId: string; readonly body?: { query: string } }

export interface Options { readonly environment?: 'production' | 'preview' | 'development'; /** Answers in place of the provider. Null lets the provider answer. */ readonly provider?: (q: Wire) => Answer | null; readonly fragments?: readonly Fragment[]; readonly startsAfterMs?: number; readonly baseline?: (ref: (alias: string) => string, project: string) => JsonObject; readonly identity?: boolean; /** Whether the product's configuration is given. */ readonly declared?: boolean; /** More assigned buckets, by name. */ readonly buckets?: readonly string[]; readonly limits?: { pages?: number; steps?: number; ms?: number }; /** Changes an answer on its way to the pipeline. */ readonly answer?: (tool: string, input: Record<string, unknown>, r: Result) => Result }

export async function open({ environment = 'production', provider = () => null, fragments = FRAGMENTS, startsAfterMs = 30 * 3_600_000, baseline, identity = true, declared = true, buckets = [], limits, answer }: Options = {}) {
  const suffix = { production: '', preview: '-preview', development: '-dev' }[environment];
  const config = workerConfig(CONFIG(environment, suffix, (kind, n = 1) => idFor(kind as Kind, 'aurora', environment, n)), environment);
  const site_ = environment === 'development' ? null : pagesConfig(`name = "stage-site${suffix}"\n[[services]]\nbinding = "API"\nservice = "stage-app${suffix}"\n`, environment);
  const inZone = { account: 'main', zone: 'site' }, seen: Wire[] = [];
  const w = await integrated({
    fragments, declaredAs: { db: `stage-db${suffix}`, cache: 'CACHE', jobs: `stage-jobs${suffix}`, 'jobs-dlq': `stage-jobs-dlq${suffix}`, room: 'Room' }, readers: { ...READERS, ...STATE_READERS, 'pages-project': readPagesProjects }, environment, startsAfterMs, declaration: declared ? declarationOf('r1', config, site_) : null, templates: Object.assign(Object.fromEntries(allDocuments().map((d) => [d.id, d.text])), TEMPLATE_TEXTS), identity: { entitlements: ['sensitive-read'], signs: true },
    intercept: (raw) => {
      const q = raw as Wire;
      seen.push(q);
      const given = provider(q);
      if (given) return given;
      // The simulator does not run SQL, so SQLite stands in.
      if (q.operationId.startsWith('state.query-')) return ok([{ success: true, results: DB.prepare((q.body as unknown as { sql: string }).sql).all(), meta: {} }]);
      // The simulator has no limits of a dataset, and no figures of a queue.
      if (q.operationId.startsWith('metrics.read-queue/')) return ok({ backlog_count: 0, backlog_bytes: 0, oldest_message_timestamp_ms: 0 });
      const [, side, dataset] = q.operationId.includes('-limits/') ? /\b(accounts|zones)\(.*?settings \{ (\w+)/s.exec(q.body!.query)! : [];
      return dataset ? json({ data: { viewer: { [side!]: [{ settings: { [dataset]: LIMITS } }] } }, errors: null }) : null;
    },
    resources: (id) => [
      { alias: 'apex', kind: 'dns-record', providerId: id('dns'), ...inZone }, { alias: 'rate', kind: 'ruleset', providerId: id('ruleset', 2), ...inZone }, { alias: 'admin', kind: 'access-app', providerId: id('access-app'), account: 'main' },
      { alias: 'create', kind: 'api-operation', providerId: id('api-operation', 2), ...inZone }, ...buckets.map((name) => ({ alias: name, kind: 'r2' as const, providerId: name, account: 'main' })),
    ],
  });
  const { session } = w;
  const controls = createControls({ session }), workers = createWorkerMap({ session, worker: declared ? config : null, pages: declared ? site_ : null }), state = createStateMap({ session, worker: declared ? config : null, history: { classes: new Map([['Room', { sqlite: true }]]), d1: [{ name: '0001_first.sql', sha256: 'a'.repeat(64) }] }, schema: null }), metrics = createMetrics({ session });
  const documents = new Map<string, unknown>();
  const posture = createPosture({ session, controls: controls.snapshots, baselines: (ref) => documents.get(ref) ?? null, exceptions: (ref) => documents.get(ref) ?? null });
  const tools: Record<string, { call(tool: string, input: unknown): Promise<Result> }> = { 'inventory.list': w.inventory, 'worker.inspect': workers, 'state.inspect': state, 'controls.inspect': controls, 'metrics.query': metrics, 'posture.assess': posture };
  const asked: string[] = [], spent: { tool: string; variant: string; calls: number; ms: number }[] = [];
  let n = 0;
  const pipeline = createPipeline({
    session, catalog: session.options.catalog, posture, ...(limits ? { limits } : {}), newRequestId: () => `00000000-0000-4000-9000-${String(++n).padStart(12, '0')}`,
    call: (tool, input) => { const i = input as Record<string, unknown>; const variant = String(i['view'] ?? i['kind'] ?? i['series'] ?? 'default'), at = [seen.length, w.clock.now()] as const; asked.push(`${tool}/${variant}`); 
      // A test that makes up a cursor gets the first page again, and changes it.
      const { page: _, ...plain } = i;
      const done = w.ask(tools[tool]!, tool, answer ? plain : input).then((r) => { spent.push({ tool, variant, calls: seen.length - at[0], ms: w.clock.now() - at[1] }); return r; });
      return answer ? done.then((r) => answer(tool, i, r)) : done; },
  });
  const site = w.ref('site'), main = w.ref('main'), baselineRef = session.refOf('baseline');
  /** What identity.inspect says about the grants (#75). This profile lists the operations of the pipeline only, so its parts are asked for here. */
  const grants = (): NonNullable<RunInput['identity']> => {
    const { authority } = w.policy.t, session_ = w.policy.session('observer', { entitlements: ['sensitive-read'] }), { verified, unknown } = authority.grants(session_), profile = authority.profile(session_);
    const aliases = [{ alias: profile.project, kind: 'project' }, ...profile.accountAliases.map(({ alias }: { alias: string }) => ({ alias, kind: 'account' })), ...profile.zoneAllowlist.map(({ alias }: { alias: string }) => ({ alias, kind: 'zone' }))];
    return { observedAt: new Date(w.clock.now()).toISOString(), report: { view: 'permissions', aliases, active: true, expiresAt: null, blockedReasons: [], verifiedGrants: verified, unknownGrants: unknown } as unknown as NonNullable<RunInput['identity']>['report'] };
  };
  const base: JsonObject = {
    schema: 'sceno.cloudflare.posture-baseline/v1', ref: baselineRef, revision: 'baseline-1', project: 'aurora', environment, reviewedIn: REVIEW, maxAgeMinutes: 60,
    tls: [{ target: site, modes: ['strict', 'full'], minimum: '1.2' }], dns: [{ target: w.ref('apex'), recordTypes: ['CNAME', 'A'], proxied: true }], dnsZones: [site], waf: [{ target: site, phase: 'http_ratelimit', reach: 'any' }], access: [{ target: w.ref('admin'), public: false }],
    api: [{ target: w.ref('create'), verb: 'POST' }], apiZones: [site], bindings: declared ? [w.ref('api')] : [], advisories: [],
    grants: identity ? grants().report.verifiedGrants.map((g) => ({ slot: g.slot, group: g.permissionGroup, scopeRef: g.scopeAlias === 'main' ? main : site })) : [],
    workers: [{ target: w.ref('api'), workersDev: false, previewUrls: false }], buckets: [{ target: w.ref('assets'), developmentUrl: false, customDomains: true }],
  };
  const document = { ...base, ...baseline?.(w.ref, session.projectRef()) };
  documents.set(baselineRef, document);
  const run = async (more: Partial<RunInput> = {}): Promise<Report> => {
    const done = pipeline.run({ baselineRef, window: DAY, ...(identity ? { identity: grants() } : {}), ...more });
    return done;
  };
  const clean = (r: unknown): void => assert.doesNotMatch(JSON.stringify(r), /canary|borealis|aurora\.example|r2\.dev"?:|stage-app|stage-assets/i);
  return { ...w, seen, asked, spent, run, clean, posture, documents, baselineRef };
}

export type World = Awaited<ReturnType<typeof open>>;
/** Turns the simulated project into one that meets its baseline: no public address, and nothing bound that the file does not name. */
const fixed = (q: Wire): ReturnType<typeof ok> | null => (q.path.endsWith('/subdomain') ? ok({ enabled: false, previews_enabled: false }) : null);
/** The simulated Worker has one variable and one secret, which a Wrangler file for bindings does not name. */
const only = (...given: ((q: Wire) => ReturnType<typeof ok> | null)[]) => (q: Wire) => { for (const f of given) { const a = f(q); if (a) return a; } return null; };
const bindings = (w: () => World) => (q: Wire) => {
  if (!q.path.endsWith('/settings') || !q.path.includes('/workers/')) return null;
  const { id } = w();
  return ok({ compatibility_date: '2025-12-01', bindings: [
    { type: 'd1', name: 'DB', id: id('d1') }, { type: 'r2_bucket', name: 'ASSETS', bucket_name: 'stage-assets' }, { type: 'kv_namespace', name: 'CACHE', namespace_id: id('kv') }, { type: 'queue', name: 'JOBS', queue_name: 'stage-jobs' },
    { type: 'durable_object_namespace', name: 'ROOMS', class_name: 'Room', namespace_id: id('do-namespace') },
  ] });
};
const ADVISORY = { id: 'SYN-2026-0001', package: 'sample-parser', introduced: '1.0.0', fixed: '1.4.2', severity: 'high', reviewedIn: 'https://github.com/synthetic/advisories/pull/1' };
/** What `worker.inspect` with the view `routes` gives for them. */
export const addressesOf = ({ session, scope, id }: World): { ref: string; revision: string }[] => {
  const on = scope.resources.find((r) => r.kind === 'worker')!;
  return ([['route', 'api.aurora.example/*', null], ['domain', 'live.aurora.example', true]] as const).map(([kind, address, enabled]) => ({ ref: session.refOf(childKeyOf({ scope, on }, kind, id(kind))), revision: session.refOf(JSON.stringify(['address', scope.project, scope.environment, JSON.stringify([kind, address, enabled])])) }));
};
/** A project without any deviation. `breaks` answers first. */
export async function sound(breaks: (q: Wire, w: World) => ReturnType<typeof ok> | null = () => null, more: Options = {}) {
  let w!: World;
  w = await open({ ...more, provider: only((q) => breaks(q, w), fixed, bindings(() => w)), baseline: () => ({ advisories: [ADVISORY] }) });
  // The route and the custom domain of the simulated Worker are approved, like everything else here.
  const { baselineRef, documents } = w, document = documents.get(baselineRef) as { workers: object[] };
  documents.set(baselineRef, { ...document, workers: document.workers.map((x) => ({ ...x, addresses: addressesOf(w) })) });
  const dependencies = () => [{ target: w.ref('api'), observedAt: new Date(w.clock.now()).toISOString(), complete: true, packages: [{ name: 'sample-parser', version: '1.4.2' }] }];
  return { w, run: (given: Partial<RunInput> = {}) => w.run({ dependencies: dependencies(), ...given }) };
}
export const reading = (r: Report, tool: string, variant: string, alias?: string) => r.readings.find((x) => x.tool === tool && x.variant === variant && (alias === undefined || x.alias === alias))!;
export const lines = (r: Report): string[] => r.assessment.findings.map((f) => [f.ruleId, f.classification, f.subject ?? '-', ...f.conditions, ...f.reasons].join(' ')).sort();
export const value = (r: Report, series: string) => { const m = r.measurements.find((x) => x.series === series)!; return [m.state, m.value, m.complete]; };
