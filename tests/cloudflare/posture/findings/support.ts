// Runs synthetic projects through the readers of #90 and the tools of #95.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import type { Json, JsonObject } from '../../../../src/core/json-schema.ts';
import { compileCatalog, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedScope, createInventory, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import type { IdentityReport } from '../../../../src/cloudflare/identity/profile/index.ts';
import { CONTROLS_FRAGMENT, createControls } from '../../../../src/cloudflare/posture/controls/index.ts';
import { type Assessment, type CaptureInput, createPosture, type Finding, FINDINGS_FRAGMENT, type RuleId, ruleRefOf, type RuleSummary } from '../../../../src/cloudflare/posture/findings/index.ts';
import { createStateMap, STATE_FRAGMENT } from '../../../../src/cloudflare/inventory/state-map/index.ts';
import { createWorkerMap, WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { ACCOUNT, counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, type Script, world, ZONE } from '../../inventory/graph/support/fakes.ts';

export const CANARY = 'canary-51d0-do-not-show';
const FRAGMENTS = [INVENTORY_FRAGMENT, WORKER_FRAGMENT, STATE_FRAGMENT, CONTROLS_FRAGMENT, FINDINGS_FRAGMENT];
export const catalog = compileCatalog(FRAGMENTS, { ungated: true });

const DNS = ['www', 'api', 'mail', 'old'], RULESETS = ['custom-rules', 'rate-limit', 'managed-rules'], APPS = ['admin', 'ops', 'docs'], API = ['create-project', 'list-projects', 'legacy'];
/** Everything that an "@name" can mean in the corpus. */
const NAMES = [...DNS, ...RULESETS, ...APPS, ...API, 'provider-managed'];
const idOf = (name: string): string => hex(0x500 + (NAMES.includes(name) ? NAMES.indexOf(name) : 100 + [...name].reduce((n, c) => n + c.charCodeAt(0), 0)));
const inZone = { account: 'main', zone: 'site' };
export const SCOPE: AssignedScope = scopeOf({
  environment: 'production', allowedOps: FRAGMENTS.flatMap((f) => f.operations.map(operationId)),
  accounts: [{ alias: 'main', accountId: ACCOUNT, grants: ['Account Settings Read', 'Access: Apps and Policies Read', 'Workers Scripts Read', 'Workers R2 Storage Read'] }],
  zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: ['Zone Read', 'DNS Read', 'Zone Settings Read', 'Zone WAF Read', 'Domain API Gateway Read'] }],
  resources: [
    ...DNS.map((alias) => ({ alias, kind: 'dns-record' as const, providerId: idOf(alias), ...inZone })), ...RULESETS.map((alias) => ({ alias, kind: 'ruleset' as const, providerId: idOf(alias), ...inZone })),
    ...APPS.map((alias) => ({ alias, kind: 'access-app' as const, providerId: idOf(alias), account: 'main' })), ...API.map((alias) => ({ alias, kind: 'api-operation' as const, providerId: idOf(alias), ...inZone })),
    { alias: 'api-worker', kind: 'worker' as const, providerId: 'api-worker', account: 'main' }, { alias: 'assets', kind: 'r2' as const, providerId: 'stage-assets', account: 'main' },
  ],
});

type Map_<T = JsonObject> = Record<string, T>;
export interface World {
  provider: { dns: Map_ | string; otherDns: Map_; ssl: Json; minTls: Json; rulesets: Map_<{ phase: string; rules: Json }> | string; otherRulesets: Map_<{ phase: string; rules: Json }>; apps: Map_ | string; policies: Map_<Json>; api: Map_ | string; otherApi: Map_; /** The public addresses of the Worker and of the bucket. */ subdomain: Json; developmentUrl: Json; bucketDomains: Json };
  worker: { status: 'ok' | 'partial'; bindings: JsonObject[]; others?: JsonObject[] } | null;
  grants: { verified: [string, string, string][]; unknown: [string, string, string][] } | null;
  dependencies: { complete: boolean; packages: { name: string; version: string | null }[] } | null;
  baseline: JsonObject;
  exceptions: JsonObject[];
}
export interface Case { readonly id: string; readonly area: string; readonly change: Record<string, Json> }
const CORPUS = new URL('./corpus/', import.meta.url);
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, CORPUS), 'utf8'));
export const CASES = read('cases.json') as readonly Case[];
/** What version 1 of the rules found. Labels made for that version are scored against this, and never against later rules. */
export const FOUND_V1 = read('findings.rules-v1.json') as { readonly rules: readonly string[]; readonly findings: Readonly<Record<string, readonly string[]>> };
export interface Labels { readonly by: string; readonly labels: Readonly<Record<string, readonly (readonly string[])[]>> }
/** The author's labels, and those of anybody who adds `labels.<name>.json`. */
export const LABELS: ReadonlyMap<string, Labels> = new Map(readdirSync(CORPUS).filter((f) => /^labels\..+\.json$/.test(f)).sort().map((f) => [f.slice(7, -5), read(f) as Labels]));

export function worldOf(change: Case['change'] = {}): World {
  const base = read('world.json') as World;
  for (const [path, value] of Object.entries(change)) {
    const keys = path.slice(1).split('/'), last = keys.pop()!;
    const at = keys.reduce<unknown>((v, k) => (v as Record<string, unknown>)[k], base) as Record<string, Json> | Json[];
    assert.ok(at && typeof at === 'object', path);
    if (value === '(removed)') { assert.ok(Object.hasOwn(at, last), path); if (Array.isArray(at)) at.splice(Number(last), 1); else delete at[last]; }
    else if (Array.isArray(at) && last === '-') at.push(value);
    else (at as Record<string, Json>)[last] = structuredClone(value);
  }
  return base;
}

const named = (value: Json, name: (alias: string) => string): Json => JSON.parse(JSON.stringify(value), (_k, v: unknown) => (typeof v === 'string' && v.startsWith('@') && !v.endsWith('here') ? name(v.slice(1)) : v)) as Json;
const answer = (v: unknown) => (typeof v === 'string' ? failure(v as 'DENIED') : page(v));
export const provider = (w: () => World): Script => ({ operation, scope }) => {
  const p = named(w().provider as unknown as Json, idOf) as unknown as World['provider'];
  const all = (own: Map_ | string, others: Map_, key = 'id'): unknown => (typeof own === 'string' ? own : Object.entries({ ...others, ...own }).map(([name, v]) => ({ [key]: idOf(name), name: CANARY, comment: CANARY, ...v })));
  const sets = typeof p.rulesets === 'string' ? {} : p.rulesets;
  switch (operation) {
    case 'controls.read-dns/default': return answer(all(p.dns, p.otherDns));
    case 'controls.read-ssl/default': return answer(p.ssl);
    case 'controls.read-min-tls-version/default': return answer(p.minTls);
    case 'controls.read-rulesets/default': return answer(typeof p.rulesets === 'string' ? p.rulesets : [
      { id: idOf('provider-managed'), kind: 'managed', phase: 'http_request_firewall_managed' }, ...Object.entries({ ...sets, ...p.otherRulesets }).map(([n, r]) => ({ id: idOf(n), kind: 'zone', phase: r.phase, name: CANARY })),
    ]);
    case 'controls.read-ruleset/default': { const [n, r] = Object.entries(sets).find(([name]) => idOf(name) === scope.path['ruleset_id'])!; return answer(typeof r.rules === 'string' ? r.rules : { id: idOf(n), kind: 'zone', ...r }); }
    case 'controls.read-access-apps/default': return answer(all(p.apps, {}));
    case 'controls.read-access-policies/default': return answer(Object.entries(p.policies).find(([name]) => idOf(name) === scope.path['app_id'])![1]);
    case 'controls.read-api-operations/default': return answer(all(p.api, p.otherApi, 'operation_id'));
    case 'worker.read-subdomain/default': return answer(p.subdomain);
    case 'state.read-bucket-development-url/default': return answer(p.developmentUrl);
    case 'state.read-bucket-domains/default': return answer(Array.isArray(p.bucketDomains) ? { domains: p.bucketDomains.map((d, i) => ({ domain: `${i}.${CANARY}`, zoneName: CANARY, ...(d as JsonObject), zoneId: { '@here': ZONE, '@elsewhere': hex(0xbad) }[String((d as JsonObject)['zone'])] })) } : p.bucketDomains);
    default: return failure('NOT_FOUND');
  }
};

export const REVIEW = 'https://github.com/synthetic/project/pull/7';
export interface Assessed { readonly assessmentRef: string; readonly snapshotRef: string; readonly baselineRef: string; readonly summary: readonly RuleSummary[]; readonly findings: readonly Finding[] }
export const dataOf = <T = Assessed>(r: Result): T => { assert.ok(r.data, `${r.status} ${r.error?.code}`); return r.data as T; };

/** One session over a project whose configuration a test can change. */
export function setup(first: World = worldOf()) {
  let now = first;
  const w = world(SCOPE);
  w.answer = provider(() => now);
  w.decision = () => 'approved';
  const inventory = createInventory({ ...w.ports, catalog, readers: READERS, declaration: null, refKey: REF_KEY, random: counter() });
  const { session } = inventory;
  const controls = createControls({ session });
  const [workers, state] = [createWorkerMap({ session, worker: null, pages: null }), createStateMap({ session, worker: null, history: null, schema: null })];
  const documents = new Map<string, unknown>();
  const posture = createPosture({ session, controls: controls.snapshots, baselines: (ref) => documents.get(ref) ?? null, exceptions: (ref) => documents.get(ref) ?? null });
  const ref = (alias: string): string => (alias === 'project' ? session.projectRef() : session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias && n.kind !== 'project')!.key));
  const names = new Map(['project', 'site', 'main', 'api-worker', 'assets', ...DNS, ...RULESETS, ...APPS, ...API].map((n) => [ref(n), n]));
  const ask = (tool: string, input: object, target = ref('project')): Promise<Result> => posture.call(tool, { v: 1, requestId: REQUEST_ID, target, ...input });
  const inspect = (view: string): Promise<Result> => controls.call('controls.inspect', { v: 1, requestId: REQUEST_ID, target: ref(view === 'access' ? 'main' : 'site'), view });
  const exposure = (): Promise<Result> => workers.call('worker.inspect', { v: 1, requestId: REQUEST_ID, target: ref('api-worker'), view: 'exposure' });
  const publicAccess = (): Promise<Result> => state.call('state.inspect', { v: 1, requestId: REQUEST_ID, target: ref('assets'), view: 'publicAccess' });
  const at = (): string => new Date(session.options.clock.now()).toISOString();
  const shared = { project: SCOPE.project, environment: SCOPE.environment, reviewedIn: REVIEW };
  const baseline = (more: JsonObject = {}): JsonObject => ({ schema: 'sceno.cloudflare.posture-baseline/v1', ref: session.refOf('baseline'), revision: 'baseline-1', ...shared, ...named(now.baseline as unknown as Json, ref) as unknown as JsonObject, ...more });
  const exceptions = (entries: readonly JsonObject[] = now.exceptions, more: JsonObject = {}): JsonObject => ({
    schema: 'sceno.cloudflare.posture-exceptions/v1', ref: session.refOf('exceptions'), revision: 'exceptions-1', ...shared,
    entries: entries.map(({ rule, version, ...x }) => ({ ...named(x as unknown as Json, ref) as unknown as JsonObject, ruleRef: ruleRefOf({ id: rule as RuleId, version: version as number }) })), ...more,
  });
  const store = (document: JsonObject): string => { documents.set(document['ref'] as string, document); return document['ref'] as string; };

  /** An answer in the shape of worker.inspect, settings (#86). */
  const worker = (): Result => ({
    v: 1, requestId: REQUEST_ID, status: now.worker!.status, evidenceRefs: [], observedAt: at(), warnings: now.worker!.status === 'ok' ? [] : ['binding-not-readable'], auditId: 'audit',
    data: { resource: { ref: ref('api-worker'), environment: SCOPE.environment }, bindings: now.worker!.bindings, others: now.worker!.others ?? [], cronState: 'matched' },
  } as unknown as Result);
  const identity = (): NonNullable<CaptureInput['identity']> => {
    const grant = ([slot, permissionGroup, scopeAlias]: [string, string, string]) => ({ slot, permissionGroup, scopeAlias });
    return { observedAt: at(), report: {
      view: 'permissions', aliases: [{ alias: SCOPE.project, kind: 'project' }], active: true, expiresAt: '2026-01-02T00:00:00.000Z', blockedReasons: [],
      verifiedGrants: now.grants!.verified.map((g) => ({ ...grant(g), expiresAt: '2026-01-11T00:00:00.000Z' })), unknownGrants: now.grants!.unknown.map((g) => ({ ...grant(g), reason: 'NOT_ATTESTED' })),
    } as unknown as IdentityReport };
  };
  /** Reads everything once and gives the capture's input. */
  async function readings(views: readonly string[] = ['dns', 'tls', 'waf', 'access', 'apiShield']): Promise<CaptureInput> {
    const taken: string[] = [];
    // A read that gave nothing cannot be captured, so its rule has to say that nothing was seen.
    for (const view of views) { const r = await inspect(view); if (r.data) taken.push(dataOf<{ snapshotRef: string }>(r).snapshotRef); }
    const given = async (r: Promise<Result>): Promise<Result[]> => { const x = await r; return x.data ? [x] : []; };
    return {
      controls: taken, exposure: await given(exposure()), buckets: await given(publicAccess()), ...(now.worker ? { workers: [worker()] } : {}), ...(now.grants ? { identity: identity() } : {}),
      ...(now.dependencies ? { dependencies: [{ target: ref('api-worker'), observedAt: at(), ...now.dependencies }] } : {}),
    };
  }
  async function assess(snapshotRef?: string): Promise<Result> {
    const taken = snapshotRef ?? posture.capture(await readings());
    return ask('posture.assess', { snapshotRef: taken, baselineRef: store(baseline()), ...(now.exceptions.length ? { exceptionsRef: store(exceptions()) } : {}) });
  }
  return {
    w, inventory, controls, posture, ref, names, ask, inspect, baseline, exceptions, store, worker, exposure, publicAccess, identity, readings, assess, documents,
    /** What the world looks like from now on. */
    become: (next: World) => { now = next; }, calls: () => w.attempts.length,
  };
}
/** A finding in the words of the labels. */
export const lineOf = (f: Finding, names: ReadonlyMap<string, string>): string => [f.classification, f.severity, f.ruleId, names.get(f.targetRef) ?? '?', ...(f.subject === undefined ? [] : [f.subject])].join('|');
export const linesOf = (a: Pick<Assessment, 'findings'> | Assessed, names: ReadonlyMap<string, string>): string[] => a.findings.map((f) => lineOf(f, names)).sort();
