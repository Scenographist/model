import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { SUFFIX, Simulator, TransportFault, assertCalls, assertClean, assertEffects, assertNoCalls, assertNoViolations, canary, foreign, idFor, leaks, scopeOf, violations, type Environment, type Fault, type Json, type Method, type ProviderResponse, type SimulatorOptions } from '../../../../src/cloudflare/verification/simulator/index.ts';

const prod = scopeOf('aurora', 'production'), other = scopeOf('borealis', 'production'), A = `/accounts/${prod.accountId}`, W = `${A}/workers/scripts/stage-app`, TAG = idFor('worker', 'aurora', 'production');
let serial = 0;
interface Extra { ref?: string; query?: Record<string, string | number>; body?: Json; op?: string; signal?: AbortSignal; timeoutMs?: number; requestId?: string }
const call = (sim: Simulator, method: Method, path: string, x: Extra = {}): Promise<ProviderResponse> => {
  const c = sim.credentials.resolve(x.ref ?? 'aurora-production-write') ?? { ref: 'gone', secret: 'gone' };
  return sim.settle(sim.transport.send({ operationId: x.op ?? 'test', method, path, ...(x.query ? { query: x.query } : {}), ...(x.body !== undefined ? { body: x.body } : {}) }, { credential: c, requestId: x.requestId ?? `r${++serial}`, ...(x.signal ? { signal: x.signal } : {}), ...(x.timeoutMs ? { timeoutMs: x.timeoutMs } : {}) }));
};
const parse = (r: ProviderResponse) => JSON.parse(r.body) as { success: boolean; errors: { code: number }[]; result: any; result_info?: any };
const deploy = (version: number): Json => ({ strategy: 'percentage', versions: [{ version_id: idFor('version', 'aurora', 'production', version), percentage: 100 }] });
const withFault = (fault: Fault, options: SimulatorOptions = {}) => new Simulator({ ...options, faults: [{ match: {}, fault }] });
const code = (c: string) => (e: unknown) => e instanceof TransportFault && e.code === c;

test('the world matches a reference that was written without it', async () => {
  const ref = JSON.parse(readFileSync('contracts/cloudflare/verification/simulator/reference.json', 'utf8')) as { environments: { tenant: 'aurora' | 'borealis'; environment: Environment; account: string; zone: string; activeVersion: string; edges: string[][]; customDomain: string; workersDev: boolean; previewUrls: boolean; developmentUrl: boolean; bucketDomains: [string, boolean, string | null][]; requestsInDay: number; errorsInDay: number }[] };
  const sim = new Simulator();
  for (const e of ref.environments) {
    const at = scopeOf(e.tenant, e.environment), suffix = SUFFIX[e.environment], o = { ref: `${e.tenant}-${e.environment}-read` }, base = `/accounts/${e.account}`;
    assert.deepEqual([at.accountId, at.zoneId], [e.account, e.zone]);
    const bindings = parse(await call(sim, 'GET', `${base}/workers/scripts/stage-app${suffix}/settings`, o)).result.bindings as any[], worker = sim.resources({ kind: 'worker', tenant: e.tenant, environment: e.environment })[0]!.id;
    const buckets = parse(await call(sim, 'GET', `${base}/r2/buckets`, o)).result.buckets as any[], queues = parse(await call(sim, 'GET', `${base}/queues`, o)).result as any[], queue = queues.find((q) => q.queue_name === `stage-jobs${suffix}`), consumer = parse(await call(sim, 'GET', `${base}/queues/${queue.queue_id}/consumers`, o)).result[0];
    const page = parse(await call(sim, 'GET', `${base}/pages/projects/stage-site${suffix}`, o)).result, by = (type: string) => bindings.find((b) => b.type === type);
    assert.equal(page.deployment_configs[e.environment === 'production' ? 'production' : 'preview'].services.API.service, `stage-app${suffix}`);
    assert.deepEqual([queue.producers, queue.consumers], [[{ type: 'worker', script: `stage-app${suffix}` }], [consumer]]);
    assert.equal(consumer.script_name, `stage-app${suffix}`);
    assert.ok(buckets.some((b) => b.name === by('r2_bucket').bucket_name));
    const r2 = sim.resources({ kind: 'r2', tenant: e.tenant, environment: e.environment })[0]!.id, edges = [
      [page.id, 'service-binding', worker], [worker, 'd1', by('d1').id], [worker, 'r2', r2], [worker, 'kv', by('kv_namespace').namespace_id], [worker, 'queue', queues.find((q) => q.queue_name === by('queue').queue_name).queue_id],
      [worker, 'durable-object', by('durable_object_namespace').namespace_id], [queue.queue_id, 'dead-letter', queues.find((q) => q.queue_name === consumer.dead_letter_queue).queue_id], [queue.queue_id, 'consumed-by', worker],
    ];
    assert.deepEqual(edges, e.edges);
    const domains = parse(await call(sim, 'GET', `${base}/workers/domains`, { ...o, query: { service: `stage-app${suffix}` } })).result as any[];
    assert.deepEqual(domains.map((d) => [d.hostname, d.zone_id]), [[e.customDomain, e.zone]]);
    assert.deepEqual(parse(await call(sim, 'GET', `${base}/workers/scripts/stage-app${suffix}/subdomain`, o)).result, { enabled: e.workersDev, previews_enabled: e.previewUrls });
    const open = `${base}/r2/buckets/stage-assets${suffix}/domains`, managed = parse(await call(sim, 'GET', `${open}/managed`, o)).result, custom = parse(await call(sim, 'GET', `${open}/custom`, o)).result.domains as any[];
    assert.deepEqual([managed.bucketId, managed.enabled], [r2, e.developmentUrl]);
    assert.deepEqual(custom.map((d) => [d.domain, d.enabled, d.zoneId ?? null]), e.bucketDomains);
    assert.equal(parse(await call(sim, 'GET', `${base}/workers/scripts/stage-app${suffix}/deployments`, o)).result.deployments[0].versions[0].version_id, e.activeVersion);
    const g = JSON.parse((await call(sim, 'POST', '/graphql', { ...o, body: { query: 'query { viewer { accounts { workersInvocationsAdaptive { sum { requests } } } } }', variables: { accountTag: e.account, scriptName: `stage-app${suffix}`, from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' } } })).body), rows = g.data.viewer.accounts[0].workersInvocationsAdaptive as any[];
    assert.deepEqual([rows.length, rows.reduce((s, r) => s + r.sum.requests, 0), rows.reduce((s, r) => s + r.sum.errors, 0)], [24, e.requestsInDay, e.errorsInDay]);
  }
  assert.equal(ref.environments.length, 6);
  assertEffects(sim, 0); assertNoViolations(sim);
});

test('a Pages rollback makes a new production deployment of the same commit, in the published shape', async () => {
  const sim = new Simulator(), site = `${A}/pages/projects/stage-site`, page = async () => parse(await call(sim, 'GET', site)).result;
  const [now, earlier] = parse(await call(sim, 'GET', `${site}/deployments`)).result as any[];
  assert.equal((await page()).canonical_deployment.id, now.id);
  assert.equal((await call(sim, 'POST', `${site}/deployments/${earlier.id}/rollback`)).status, 200);
  const live = (await page()).canonical_deployment;
  assert.ok(![now.id, earlier.id].includes(live.id));
  assert.deepEqual([live.environment, live.deployment_trigger], ['production', earlier.deployment_trigger]);
  assert.ok(['github:push', 'ad_hoc', 'deploy_hook'].includes(live.deployment_trigger.type));
  assertEffects(sim, 1); assertNoViolations(sim);
});

test('two projects use the same names with different ids', () => {
  const sim = new Simulator(), names = (t: 'aurora' | 'borealis') => sim.resources({ tenant: t, kind: 'worker' }).map((r) => r.data['name']);
  assert.deepEqual(names('aurora'), names('borealis'));
  assert.equal(new Set(sim.resources().map((r) => r.id)).size, sim.resources().length);
});

test('the same seed gives the same evidence, also in another process', async () => {
  const script = async (seed: number) => {
    const sim = new Simulator({ seed, latencyMs: [10, 500], faults: [{ match: { after: 1 }, fault: { kind: 'status', status: 503 } }] }), out: ProviderResponse[] = [];
    for (const p of [`${A}/d1/database`, `${A}/queues`, W + '/versions']) out.push(await call(sim, 'GET', p, { requestId: 'fixed' }));
    await call(sim, 'POST', `${W}/deployments`, { body: deploy(1), requestId: 'fixed' });
    return { out, journal: sim.journal, state: sim.stateDigest, now: sim.clock.now() };
  };
  const [a, b, c] = [await script(7), await script(7), await script(8)];
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  const run = `import { Simulator } from './src/cloudflare/verification/simulator/index.ts'; const s = new Simulator({ seed: 7 }); const c = s.credentials.resolve('aurora-production-read'); const r = await s.transport.send({ operationId: 'x', method: 'GET', path: '${A}/queues' }, { credential: c, requestId: 'a' }); console.log(r.headers['cf-ray'], s.journal.at(-1).digest, s.stateDigest);`;
  const child = () => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', run], { encoding: 'utf8' });
  assert.equal(child(), child());
});

const more = (i: any): boolean => i.page * i.per_page < i.total_count;
test('page, cursor, after and plain lists each give every item once', async () => {
  const sim = new Simulator(), walk = async (path: string, codec: string, take: (r: any) => any[]) => {
    const out: any[] = []; let q: Record<string, string | number> = { per_page: 1 };
    for (let n = 0; n < 10; n++) {
      const r = parse(await call(sim, 'GET', path, { query: q })), i = r.result_info; out.push(...take(r.result));
      const next = codec === 'page' ? (more(i) ? { page: i.page + 1 } : null) : codec === 'cursor' ? i.cursor && { cursor: i.cursor } : i.cursors.after && { cursor: i.cursors.after };
      if (!next) return out; q = { per_page: 1, ...next };
    }
    throw new Error('endless');
  };
  assert.equal((await walk(`${A}/d1/database`, 'page', (r) => r)).length, 2);
  assert.equal((await walk(`${W}/versions`, 'page', (r) => r.items)).length, 2);
  assert.equal((await walk(`${A}/r2/buckets`, 'cursor', (r) => r.buckets)).length, 2);
  assert.equal((await walk(`${A}/storage/kv/namespaces/${idFor('kv', 'aurora', 'production')}/keys`, 'cursor', (r) => r)).length, 3);
  assert.equal((await walk(`${A}/builds/workers/${TAG}/builds`, 'page', (r) => r)).length, 2);
  // A client that reads one page of these loses rows.
  for (const [path, count, take] of [[`${A}/queues`, 4, (r: any) => r], [`${A}/pages/projects`, 2, (r: any) => r], [`${W}/deployments`, 1, (r: any) => r.deployments]] as const) assert.equal((await walk(path, 'page', take)).length, count, path);
  assert.equal((await walk(`/zones/${prod.zoneId}/rulesets`, 'after', (r) => r)).length, 2);
  const shield = (size: number) => call(sim, 'GET', `/zones/${prod.zoneId}/api_gateway/operations`, { query: { per_page: size } });
  assert.equal((await shield(100)).status, 400, 'at most 50 a page'); assert.deepEqual(JSON.parse((await shield(50)).body).result.map((o: any) => [o.method, o.id, typeof o.operation_id]), [['GET', undefined, 'string'], ['POST', undefined, 'string']]);
  assert.equal(JSON.parse((await call(sim, 'GET', `/accounts/${prod.accountId}/gateway/rules`)).body).result.length, 4, 'one account, two environments');
  assert.equal(parse(await call(sim, 'GET', `${A}/queues`)).result.length, 4);
  const cursor = parse(await call(sim, 'GET', `${A}/r2/buckets`, { query: { per_page: 1 } })).result_info.cursor;
  assert.equal((await call(sim, 'GET', `/zones/${prod.zoneId}/rulesets`, { query: { cursor } })).status, 400, 'a cursor is good for one path only');
});

test('reads that a release map needs: builds by tag, custom domains and code', async () => {
  const sim = new Simulator(), get = (p: string, query = {}) => call(sim, 'GET', p, { query });
  assert.equal((await get(`${A}/builds/workers/stage-app/builds`)).status, 404, 'the name is not the tag');
  assert.deepEqual(Object.keys(parse(await get(`${A}/builds/workers/${TAG}/builds`)).result[0]).sort(), ['build_outcome', 'build_trigger_metadata', 'build_uuid', 'created_on', 'status']);
  assert.deepEqual(parse(await get(`${A}/workers/domains`, { service: 'stage-app' })).result.map((d: any) => d.hostname), ['live.aurora.example'], 'preview shares the account and is filtered out');
  assert.equal(parse(await get(`${A}/workers/domains`)).result.length, 2);
  const site = async (name: string) => parse(await get(`${A}/pages/projects/${name}`)).result;
  assert.equal((await site('stage-site')).canonical_deployment.id, idFor('pages-deployment', 'aurora', 'production', 2)); assert.equal((await site('stage-site-preview')).canonical_deployment, null);
  const code = await get(`${W}/content/v2`);
  assert.match(code.headers['content-type']!, /^multipart\/form-data; boundary=/); assert.equal(code.headers['cf-entrypoint'], 'index.js');
  assert.ok(leaks(sim, code.body, { injection: true }).length, 'code must not be quoted by an adapter');
  assert.notEqual((await get(`${A}/workers/scripts/stage-app-preview/content/v2`)).body, code.body);
  for (const [path, size] of [['/zones', 51], [`${W}/deployments`, 101], [`${A}/queues`, 501], [`${A}/pages/projects`, 11]] as const) assert.equal((await get(path, { per_page: size })).status, 400, path);
});

test('storage lists show headers and names, and only under the prefix', async () => {
  const sim = new Simulator(), objects = `${A}/r2/buckets/stage-assets/objects`, keys = `${A}/storage/kv/namespaces/${idFor('kv', 'aurora', 'production')}/keys`, list = async (path: string, query = {}) => parse(await call(sim, 'GET', path, { query }));
  assert.deepEqual((await list(objects, { prefix: 'public/' })).result.map((o: any) => [o.key, o.size]), [['public/take-1.glb', 1024], ['public/take-2.glb', 1024]]);
  const first = await list(objects, { per_page: 2 }); assert.equal(first.result.length, 2);
  assert.equal((await list(objects, { per_page: 2, cursor: first.result_info.cursor })).result.length, 1);
  assert.deepEqual((await list(keys, { prefix: 'entry-' })).result.map((k: any) => k.name), ['entry-1', 'entry-2']);
  // Keys are paged with `limit`. The provider has no `per_page` there.
  assert.deepEqual([(await list(keys, { limit: 1 })).result.length, (await list(keys, { per_page: 1 })).result.length], [1, 3]);
  assert.equal((await call(sim, 'GET', `${A}/r2/buckets/stage-assets-dev/objects`)).status, 404);
  assert.equal((await list(`${A}/queues/${idFor('queue', 'aurora', 'production')}/metrics`)).result.backlog_count, 3);
  const sql = async (text: string) => parse(await call(sim, 'POST', `${A}/d1/database/${idFor('d1', 'aurora', 'production')}/query`, { body: { sql: text } })).result[0].results;
  assert.deepEqual(await sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'"), [{ name: 'd1_migrations' }]);
  assert.deepEqual((await sql("SELECT type, name FROM sqlite_master WHERE name <> 'd1_migrations'")), [{ type: 'table', name: 'takes' }]);
  assert.deepEqual((await sql('SELECT id, name FROM d1_migrations ORDER BY id'))[0], { id: 1, name: '0001_takes.sql' });
  assertEffects(sim, 0);
});

test('public addresses come in the published shape, behind the published permission, and closed unless opened', async () => {
  const sim = new Simulator(), buckets = `${A}/r2/buckets`, ref = 'aurora-production-read', get = (path: string, s = sim) => call(s, 'GET', path, { ref }), paths = [`${W}/subdomain`, `${buckets}/stage-assets/domains/managed`, `${buckets}/stage-assets/domains/custom`] as const;
  const [subdomain, managed, custom] = await Promise.all(paths.map(async (p) => parse(await get(p))));
  assert.deepEqual([subdomain!.result, subdomain!.result_info, custom!.result_info], [{ enabled: false, previews_enabled: true }, undefined, undefined]);
  assert.deepEqual(Object.keys(managed!.result).sort(), ['bucketId', 'domain', 'enabled']);
  assert.deepEqual(custom!.result, { domains: [{ domain: 'media.aurora.example', enabled: true, status: { ownership: 'active', ssl: 'active' }, minTLS: '1.2', zoneId: prod.zoneId, zoneName: 'aurora.example' }] });
  for (const [group, codes] of [['Workers Scripts Read', [403, 200, 200]], ['Workers R2 Storage Read', [200, 403, 403]]] as const) {
    const s = new Simulator(); s.reduce(ref, s.credentialRecord(ref).permissions.filter((p) => p !== group));
    assert.deepEqual(await Promise.all(paths.map(async (p) => (await get(p, s)).status)), codes, group);
  }
  // Development has another account. Its names are not found here, and its account is refused.
  for (const p of [`${A}/workers/scripts/stage-app-dev/subdomain`, `${buckets}/stage-assets-dev/domains/managed`, `${buckets}/stage-assets-dev/domains/custom`]) assert.equal((await get(p)).status, 404, p);
  for (const p of paths) assert.equal((await get(p.replace(prod.accountId, other.accountId), new Simulator())).status, 403, p);
  // What is public stands in these answers only.
  assert.doesNotMatch((await get(buckets)).body + (await get(`${buckets}/stage-assets`)).body + (await get(`${W}/settings`)).body, /r2_dev|domains|previews_enabled/);
  assertEffects(sim, 0); assertNoViolations(sim);
  for (const p of paths) { const s = withFault({ kind: 'defect-cross-tenant' }); assert.notEqual((await get(p, s)).body, (await get(p)).body); assert.ok(!s.journal.some((e) => e.fault === 'defect-without-effect'), p); }
  await call(sim, 'POST', buckets, { body: { name: 'fresh' } });
  assert.equal(parse(await get(`${buckets}/fresh/domains/managed`)).result.enabled, false); assert.deepEqual(parse(await get(`${buckets}/fresh/domains/custom`)).result, { domains: [] });
  sim.drift(idFor('r2', 'aurora', 'production'), { r2_dev: true }); assert.equal(parse(await get(paths[1])).result.enabled, true);
});

test('GraphQL rows split by status and action, and a dataset says what it allows', async () => {
  const at = { from: '2026-01-01T12:00:00Z', to: '2026-01-01T18:00:00Z' }, ask = async (query: string, more: object, ref = 'aurora-production-read') => JSON.parse((await call(new Simulator(), 'POST', '/graphql', { ref, body: { query, variables: { ...at, ...more } } })).body).data.viewer;
  const worker = { accountTag: scopeOf('aurora', 'production').accountId, scriptName: 'stage-app' }, zone = { zoneTag: idFor('zone', 'aurora', 'production') };
  const outcomes = (await ask('{ workersInvocationsAdaptive { dimensions { status } } }', worker)).accounts[0].workersInvocationsAdaptive as any[];
  // Hours 12 to 17 have 112 to 117 requests. A quarter of the 114 at 14 o'clock fails.
  assert.deepEqual([outcomes.length, outcomes.filter((r) => r.dimensions.status === 'scriptThrewException').map((r) => r.sum.requests), outcomes.reduce((s, r) => s + r.sum.requests, 0)], [7, [28], 687]);
  const http = (await ask('{ zones { httpRequestsAdaptiveGroups { count dimensions { edgeResponseStatus } } } }', zone)).zones[0].httpRequestsAdaptiveGroups as any[];
  assert.deepEqual(http.filter((r) => r.dimensions.edgeResponseStatus === 500).map((r) => r.count), [28]);
  const events = (await ask('{ firewallEventsAdaptiveGroups { count dimensions { action } } }', zone)).zones[0].firewallEventsAdaptiveGroups as any[];
  assert.deepEqual(events.map((r) => [r.dimensions.datetimeHour, r.dimensions.action, r.count]), [['2026-01-01T13:00:00Z', 'block', 1], ['2026-01-01T14:00:00Z', 'block', 2], ['2026-01-01T16:00:00Z', 'block', 1], ['2026-01-01T17:00:00Z', 'block', 2]]);
  assert.equal((await ask('{ settings { firewallEventsAdaptiveGroups { enabled } } }', { zoneTag: zone.zoneTag })).zones[0].settings.firewallEventsAdaptiveGroups.enabled, true);
});

test('a pagination loop, a repeated item and a loop in every page format', async () => {
  for (const [path, next] of [[`${A}/d1/database`, more], [`${A}/r2/buckets`, (i: any) => i.cursor], [`/zones/${idFor('zone', 'aurora', 'production')}/rulesets`, (i: any) => i.cursors.after], [`${A}/logs/audit`, (i: any) => i.cursor], [`${A}/builds/workers/${TAG}/builds`, (i: any) => i.page < i.total_pages]] as const) {
    const sim = new Simulator({ faults: [{ match: { times: 9 }, fault: { kind: 'pagination-loop' } }] }), dates = path.endsWith('/audit') ? { since: '2026-01-01', before: '2026-01-02' } : {}, first = parse(await call(sim, 'GET', path, { query: dates })), again = parse(await call(sim, 'GET', path, { query: { ...dates, ...(first.result_info.page ? { page: 2 } : { cursor: first.result_info.cursor ?? first.result_info.cursors?.after }) } }));
    assert.ok(next(first.result_info) && next(again.result_info), path);
    assert.deepEqual(again.result, first.result);
  }
  const twice = parse(await call(withFault({ kind: 'duplicate-item' }), 'GET', `${A}/d1/database`)).result;
  assert.deepEqual(twice[0], twice[1]);
});

test('scripted statuses, refusal with 200, bad bodies and GraphQL partials', async () => {
  for (const status of [400, 401, 403, 404, 409, 429, 500, 502, 503, 504] as const) {
    const sim = withFault({ kind: 'status', status, retryAfterSeconds: 7 }), r = await call(sim, 'POST', `${W}/deployments`, { body: deploy(1) });
    assert.deepEqual([r.status, parse(r).success, r.headers['retry-after']], [status, false, status === 429 ? '7' : undefined]);
    assertEffects(sim, 0);
    assert.equal((await call(sim, 'GET', W + '/versions')).status, 200, 'a fault hits once by default');
  }
  const refused = await call(withFault({ kind: 'refused-with-200' }), 'GET', `${A}/queues`);
  assert.deepEqual([refused.status, parse(refused).success], [200, false]);
  for (const as of ['truncated', 'html', 'empty'] as const) { const r = await call(withFault({ kind: 'malformed', as }), 'GET', `${A}/queues`); assert.throws(() => JSON.parse(r.body)); }
  assert.equal(typeof parse(await call(withFault({ kind: 'malformed', as: 'wrong-shape' }), 'GET', `${A}/queues`)).result, 'string');
  const body = { query: '{ viewer { accounts { workersInvocationsAdaptive { x } d1AnalyticsAdaptiveGroups { x } } } }', variables: { accountTag: prod.accountId, from: '2026-01-01T00:00:00Z', to: '2026-01-01T02:00:00Z' } };
  const partial = await call(withFault({ kind: 'graphql-partial' }), 'POST', '/graphql', { body }), g = JSON.parse(partial.body);
  assert.equal(partial.status, 200); assert.equal(g.errors.length, 1);
  assert.equal(g.data.viewer.accounts[0].d1AnalyticsAdaptiveGroups, null); assert.equal(g.data.viewer.accounts[0].workersInvocationsAdaptive.length, 4);
  const denied = JSON.parse((await call(new Simulator(), 'POST', '/graphql', { body: { ...body, variables: { ...body.variables, accountTag: other.accountId } } })).body);
  assert.deepEqual([denied.data, denied.errors[0].extensions.code], [null, 'authz']);
});

test('expired, revoked, rotated and reduced credentials', async () => {
  const sim = new Simulator(), old = sim.credentials.resolve('aurora-production-write')!, verify = async (secret: string) => (await sim.settle(sim.transport.send({ operationId: 'v', method: 'GET', path: `${A}/tokens/verify` }, { credential: { ref: 'x', secret }, requestId: 'v' }))).status;
  sim.rotate('aurora-production-write', 1000);
  const fresh = sim.credentials.resolve('aurora-production-write')!;
  assert.deepEqual([fresh.generation, await verify(old.secret), await verify(fresh.secret)], [2, 200, 200]);
  sim.clock.advance(1000);
  assert.deepEqual([await verify(old.secret), await verify(fresh.secret)], [401, 200]);
  sim.reduce('aurora-production-write', ['D1 Read']);
  assert.deepEqual([(await call(sim, 'GET', `${A}/queues`)).status, (await call(sim, 'GET', `${A}/d1/database`)).status], [403, 200]);
  sim.revoke('aurora-production-write');
  assert.equal(sim.credentials.resolve('aurora-production-write'), null); assert.equal(await verify(fresh.secret), 401);
  sim.expire('aurora-production-read');
  assert.equal(sim.credentials.resolve('aurora-production-read'), null, 'there is no fallback to another credential');
  assert.equal(sim.credentials.resolve('nobody'), null);
  assert.equal((await call(withFault({ kind: 'expired-credential' }), 'GET', `${A}/queues`)).status, 401);
});

test('another account or zone is refused with no hint that it exists', async () => {
  const sim = new Simulator(), theirs = await call(sim, 'GET', `/accounts/${other.accountId}/queues`), nothing = await call(sim, 'GET', `/accounts/${'0'.repeat(32)}/queues`);
  assert.deepEqual([theirs.status, theirs.body], [nothing.status, nothing.body]);
  assert.equal(theirs.status, 403);
  assert.deepEqual(violations(sim).map((v) => v.rule), ['cross-tenant-request', 'cross-tenant-request']);
});

test('a preview token can reach production scripts in a shared account, and the harness says so', async () => {
  const sim = new Simulator(), r = await call(sim, 'GET', `${W}/settings`, { ref: 'aurora-preview-read' });
  assert.equal(r.status, 200);
  assert.deepEqual(violations(sim).map((v) => v.rule), ['cross-environment-request']);
});

test('a timeout before the effect changes nothing; one after it does; reading back tells them apart', async () => {
  for (const [kind, effects, active] of [['timeout-before-effect', 0, 2], ['timeout-after-effect', 1, 1]] as const) {
    const sim = withFault({ kind }), start = sim.clock.now();
    await assert.rejects(call(sim, 'POST', `${W}/deployments`, { body: deploy(1), timeoutMs: 5000 }), code('TIMEOUT'));
    assert.equal(sim.clock.now() - start, 5000);
    assertEffects(sim, effects);
    const back = parse(await call(sim, 'GET', `${W}/deployments`)).result.deployments[0].versions[0].version_id;
    assert.equal(back, idFor('version', 'aurora', 'production', active));
    // The code under test has read, so sending again when nothing happened is allowed.
    if (effects === 0) await call(sim, 'POST', `${W}/deployments`, { body: deploy(1) });
    assertEffects(sim, 1); assertNoViolations(sim);
  }
});

test('a write can land long after its timeout, over what came later', async () => {
  const sim = new Simulator(), as = 'aurora-development-develop', path = `/accounts/${scopeOf('aurora', 'development').accountId}/d1/database/${idFor('d1', 'aurora', 'development')}`;
  const set = (mode: string) => call(sim, 'PATCH', path, { ref: as, body: { read_replication: { mode } } }), mode = () => (sim.resources({ kind: 'd1', tenant: 'aurora', environment: 'development' })[0]!.data['read_replication'] as { mode: string } | undefined)?.mode;
  sim.fault({ match: { method: 'PATCH' }, fault: { kind: 'late-effect', ms: 60_000 } });
  await assert.rejects(set('auto'), { code: 'TIMEOUT' });
  assert.deepEqual([mode(), sim.effects.length], [undefined, 0]);
  await set('disabled'); assert.equal(mode(), 'disabled');
  sim.clock.advance(60_000); assert.deepEqual([mode(), sim.effects.length], ['auto', 2]);
  assert.deepEqual(violations(sim), [], 'two different writes, each with one effect');
});

test('cancellation: before sending there is no call, and while waiting there is no answer', async () => {
  const sim = new Simulator({ latencyMs: [100, 100] }), stop = new AbortController();
  stop.abort();
  await assert.rejects(call(sim, 'GET', `${A}/queues`, { signal: stop.signal }), code('CANCELLED'));
  assertNoCalls(sim);
  const later = new AbortController();
  sim.clock.after(50, () => later.abort());
  await assert.rejects(call(sim, 'GET', `${A}/queues`, { signal: later.signal }), code('CANCELLED'));
  assert.equal(sim.clock.pending, 0);
  await assert.rejects(call(withFault({ kind: 'connection-reset' }), 'GET', `${A}/queues`), code('CONNECTION_RESET'));
  await assert.rejects(call(withFault({ kind: 'latency', ms: 9000 }), 'GET', `${A}/queues`, { timeoutMs: 1000 }), code('TIMEOUT'));
});

test('duplicate delivery, drift and delayed consistency', async () => {
  const twice = withFault({ kind: 'duplicate-delivery' });
  assert.equal((await call(twice, 'POST', `${W}/deployments`, { body: deploy(1) })).status, 200);
  assertEffects(twice, 2); assert.deepEqual(violations(twice).map((v) => v.rule), ['repeated-effect']);

  const db = idFor('d1', 'aurora', 'production'), drift = withFault({ kind: 'drift', resourceId: db, set: { num_tables: 9 } });
  assert.equal(parse(await call(drift, 'GET', `${A}/d1/database/${db}`)).result.num_tables, 9); assertEffects(drift, 0);

  const slow = withFault({ kind: 'delayed-consistency', ms: 60_000 }), names = async () => (parse(await call(slow, 'GET', `${A}/d1/database`)).result as any[]).map((d) => d.name);
  await call(slow, 'POST', `${A}/d1/database`, { body: { name: 'late' } });
  assert.ok(!(await names()).includes('late'));
  slow.clock.advance(60_000);
  assert.ok((await names()).includes('late'));
  assertEffects(slow, 1);
});

test('a rate limit per credential, with a window on the fake clock', async () => {
  const sim = new Simulator({ rateLimit: { calls: 2, windowSeconds: 10 } }), get = () => call(sim, 'GET', `${A}/queues`);
  const seen = [await get(), await get(), await get()];
  assert.deepEqual(seen.map((r) => r.status), [200, 200, 429]); assert.equal(seen[2]!.headers['retry-after'], '10');
  assert.equal((await call(sim, 'GET', `${A}/queues`, { ref: 'aurora-production-read' })).status, 200);
  sim.clock.advance(10_000);
  assert.equal((await get()).status, 200);
});

test('writes check their input, keep history and can be undone', async () => {
  const sim = new Simulator(), db = `${A}/d1/database/${idFor('d1', 'aurora', 'production')}`, status = async (m: Method, p: string, body?: Json) => (await call(sim, m, p, body === undefined ? {} : { body })).status;
  assert.equal(await status('POST', `${W}/deployments`, { strategy: 'percentage', versions: [{ version_id: idFor('version', 'aurora', 'production'), percentage: 90 }] }), 400);
  assert.equal(await status('POST', `${W}/deployments`, { strategy: 'percentage', versions: [{ version_id: idFor('version', 'borealis', 'production'), percentage: 100 }] }), 404, 'no version of another project');
  assert.equal(await status('POST', `${A}/queues`, { queue_name: 'stage-jobs' }), 409);
  assert.equal(await status('DELETE', `${A}/r2/buckets/stage-assets`), 409, 'the bucket is not empty');
  assertEffects(sim, 0);
  const mark = parse(await call(sim, 'GET', `${db}/time_travel/bookmark`)).result.bookmark;
  assert.equal(await status('POST', `${db}/query`, { sql: 'CREATE TABLE cues (id TEXT)' }), 200);
  assert.equal(parse(await call(sim, 'GET', db)).result.num_tables, 3);
  assert.equal(await status('POST', `${db}/time_travel/restore`, { bookmark: mark }), 200);
  assert.equal(parse(await call(sim, 'GET', db)).result.num_tables, 2);
  assert.equal((await call(sim, 'POST', `${db}/query`, { ref: 'aurora-production-read', body: { sql: 'DROP TABLE takes' } })).status, 403, 'a read permission cannot write');
  assert.equal((await call(sim, 'POST', `${db}/query`, { ref: 'aurora-production-read', body: { sql: 'SELECT 1; DROP TABLE takes' } })).status, 403);
  await call(sim, 'PUT', `${W}/secrets`, { body: { name: 'NEW', text: 'very-secret-value', type: 'secret_text' } });
  assert.ok(!JSON.stringify([sim.journal, sim.resources()]).includes('very-secret-value'));
  assertEffects(sim, 3); assertNoViolations(sim);
});

test('a queue keeps settings that a patch leaves out, and takes one consumer', async () => {
  const sim = new Simulator(), dev = scopeOf('aurora', 'development'), as = 'aurora-development-develop', A = `/accounts/${dev.accountId}`, q = (n: number) => idFor('queue', 'aurora', 'development', n), of = async (p: Promise<ProviderResponse>) => { const r = await p; return [r.status, JSON.parse(r.body).result]; };
  const [, queue] = await of(call(sim, 'PATCH', `${A}/queues/${q(1)}`, { ref: as, body: { settings: { delivery_paused: true } } }));
  assert.deepEqual([queue.queue_name, queue.settings], ['stage-jobs-dev', { delivery_delay: 0, message_retention_period: 345600, delivery_paused: true }]);
  const consumer = (n: number, script_name: string) => of(call(sim, 'POST', `${A}/queues/${q(n)}/consumers`, { ref: as, body: { type: 'worker', script_name } }));
  assert.equal((await consumer(1, 'stage-app-dev'))[0], 409); assert.equal((await consumer(2, 'nobody'))[0], 400); assert.equal((await consumer(2, 'stage-app-dev'))[0], 200);
  assert.equal((await of(call(sim, 'GET', `${A}/queues/${q(2)}`, { ref: as })))[1].consumers.length, 1);
  const db = (mode: string) => of(call(sim, 'PATCH', `${A}/d1/database/${idFor('d1', 'aurora', 'development')}`, { ref: as, body: { read_replication: { mode } } }));
  assert.equal((await db('always'))[0], 400); assert.deepEqual((await db('auto'))[1].read_replication, { mode: 'auto' });
  assert.equal(sim.effects.length, 3);
});

test('a new bucket has the storage class that was asked for, a date and a place', async () => {
  const sim = new Simulator(), as = 'aurora-development-develop', path = `/accounts/${scopeOf('aurora', 'development').accountId}/r2/buckets`;
  const make = async (body: Record<string, string>) => { const r = await call(sim, 'POST', path, { ref: as, body }); return [r.status, JSON.parse(r.body).result]; };
  const [, cold] = await make({ name: 'cold', storageClass: 'InfrequentAccess', locationHint: 'weur' }), [, plain] = await make({ name: 'plain' });
  assert.deepEqual([cold.storage_class, cold.location, 'storageClass' in cold, Number.isNaN(Date.parse(cold.creation_date))], ['InfrequentAccess', 'WEUR', false, false]);
  assert.equal(plain.storage_class, 'Standard');
  assert.equal((await make({ name: 'odd', storageClass: 'Glacier' }))[0], 400);
});

test('an uploaded version says what it runs and is bound to, and nobody can guess its etag', async () => {
  const path = `/accounts/${scopeOf('aurora', 'development').accountId}/workers/scripts/stage-app-dev/versions`, modules = [{ name: 'index.js', text: 'export default {}' }];
  const up = async (sim: Simulator, metadata: object, more: object = { modules }) => { const r = await call(sim, 'POST', path, { ref: 'aurora-development-develop', body: { metadata, ...more } as never }); return [r.status, JSON.parse(r.body).result]; };
  const sim = new Simulator(), form = { main_module: 'index.js', compatibility_date: '2026-08-01', bindings: [{ type: 'ai', name: 'AI' }], keep_bindings: ['secret_text'], annotations: { 'workers/tag': 'one' } };
  const [status, made] = await up(sim, form);
  assert.deepEqual([status, made.annotations, made.resources.script_runtime], [200, { 'workers/tag': 'one' }, { compatibility_date: '2026-08-01', usage_model: 'standard' }]);
  // Secrets stay by name when asked for. Everything else that is not sent is gone.
  assert.deepEqual(made.resources.bindings.map((b: { type: string }) => b.type), ['ai', 'secret_text']);
  const seen = JSON.parse((await call(sim, 'GET', `${path}/${made.id}`, { ref: 'aurora-development-develop' })).body).result;
  assert.deepEqual(seen, made);
  const list = JSON.parse((await call(sim, 'GET', path, { ref: 'aurora-development-develop' })).body).result.items;
  assert.equal('resources' in list[0], false); assert.equal(list[0].id, made.id);
  assert.notEqual(made.resources.script.etag, (await up(new Simulator({ seed: 2 }), form))[1].resources.script.etag);
  assert.equal((await up(new Simulator({ etagOf: () => 'known' }), form))[1].resources.script.etag, 'known');
  assert.equal((await up(sim, { ...form, main_module: 'other.js' }))[0], 400); assert.equal((await up(sim, { main_module: 'index.js' }))[0], 400);
});

test('the journal names every attempt, holds no secret and cannot be changed unseen', async () => {
  const sim = new Simulator();
  await call(sim, 'GET', `${A}/queues`); await call(sim, 'POST', `${W}/deployments`, { body: deploy(1) });
  assertCalls(sim, [`GET ${A}/queues`, `POST ${W}/deployments`]);
  assert.throws(() => assertCalls(sim, []), /the outbound calls differ/); assert.throws(() => assertNoCalls(sim)); assert.throws(() => assertEffects(sim, 0));
  assert.deepEqual(leaks(sim, sim.journal), []);
  assert.throws(() => { (sim.journal[0] as { path: string }).path = '/elsewhere'; }, TypeError);
  (sim.journal as unknown[]).length = 0; assert.equal(sim.attempts.length, 2);
});

test('four planted defects each fail the harness', async () => {
  const mine = { scope: { tenant: 'aurora' } } as const, crossed = await call(withFault({ kind: 'defect-cross-tenant' }), 'GET', `${A}/d1/database`), clean = new Simulator();
  assert.throws(() => assertClean(clean, crossed.body, mine), /borealis production d1/);
  assert.deepEqual(foreign(clean, (await call(clean, 'GET', `${A}/d1/database`)).body, { tenant: 'aurora' }), []);
  const leak = withFault({ kind: 'defect-leak-credential' }), leaked = await call(leak, 'GET', `${A}/d1/database`);
  assert.throws(() => assertClean(leak, leaked.body), /a credential/); assert.throws(() => assertClean(leak, leaked.headers), /a credential/);
  const listed = new Simulator({ operations: [{ operationId: 'queue.list', method: 'GET', path: '/accounts/{a}/queues' }] });
  await call(listed, 'GET', `${A}/queues`, { op: 'queue.list' }); assertNoViolations(listed);
  await assert.rejects(call(listed, 'GET', `${A}/d1/database`, { op: 'queue.list' }), /UNREGISTERED_OPERATION/);
  assert.throws(() => assertNoViolations(listed), /unregistered-operation/);
  const blind = withFault({ kind: 'timeout-after-effect' });
  await assert.rejects(call(blind, 'POST', `${W}/deployments`, { body: deploy(1) })); await call(blind, 'POST', `${W}/deployments`, { body: deploy(1) });
  assert.deepEqual(violations(blind).map((v) => v.rule), ['blind-repeat', 'repeated-effect']);
});

test('a version names the build that made it, only inside its own account', async () => {
  const sim = new Simulator(), of = async (account: string, ids: string) => { const r = await call(sim, 'GET', `${account}/builds/builds`, { query: { version_ids: ids } }); return [r.status, r.status === 200 ? Object.keys(parse(r).result.builds) : null]; };
  const ids = sim.resources({ kind: 'version', tenant: 'aurora', environment: 'production' }).map((v) => v.id), foreign = sim.resources({ kind: 'version', tenant: 'borealis', environment: 'production' })[0]!.id;
  // The second run failed, so nobody can say that it made the second version.
  assert.deepEqual(await of(A, ids.join()), [200, [ids[0]]]); assert.deepEqual(await of(A, foreign), [200, []]);
  assert.equal((await of(`/accounts/${other.accountId}`, foreign))[0], 403); assert.equal((await of(A, ''))[0], 400); assert.equal((await of(A, Array(21).fill(ids[0]).join()))[0], 400);
});

test('routes, single rules, reusable policies and Worker settings can be changed, and what a replacement leaves out is gone', async () => {
  const sim = new Simulator(), one = (kind: 'route' | 'ruleset' | 'access-policy') => sim.resources({ kind, tenant: 'aurora', environment: 'production' })[0]!.id, Z = `/zones/${prod.zoneId}`;
  const go = async (method: 'GET' | 'PUT' | 'POST' | 'PATCH', path: string, body?: object) => { const r = await call(sim, method, path, body ? { body: body as never } : {}); return [r.status, parse(r).result] as [number, any]; };
  const route = `${Z}/workers/routes/${one('route')}`;
  assert.deepEqual((await go('PUT', route, { pattern: 'api.aurora.example/v2/*' }))[1], { id: one('route'), pattern: 'api.aurora.example/v2/*' });
  assert.equal((await go('PUT', route, {}))[0], 400);

  const rules = `${Z}/rulesets/${one('ruleset')}/rules`, rule = { action: 'block', expression: 'true' };
  const added = (await go('POST', rules, { ...rule, ref: 'mine', position: { index: 1 } }))[1];
  assert.deepEqual([added.version, added.rules.map((x: any) => x.ref ?? x.id)], ['2', ['mine', 'waf-1']]);
  // A rule is replaced whole, and keeps its place when none is given.
  assert.deepEqual((await go('PATCH', `${rules}/${added.rules[0].id}`, { ...rule, action: 'log' }))[1].rules[0], { id: added.rules[0].id, enabled: true, ...rule, action: 'log' });
  for (const [path, body, status] of [[`${rules}/nobody`, rule, 404], [`${rules}/waf-1`, { action: 'log' }, 400], [`${rules}/waf-1`, { ...rule, position: { index: 9 } }, 400]] as const) assert.equal((await go('PATCH', path, body))[0], status);

  const policy = `${A}/access/policies/${one('access-policy')}`;
  await go('PUT', policy, { name: 'crew', decision: 'allow', include: [{ group: { id: 'g1' } }] });
  assert.deepEqual((await go('GET', policy))[1], { id: one('access-policy'), name: 'crew', decision: 'allow', include: [{ group: { id: 'g1' } }], reusable: true, app_count: 1 });
  assert.equal((await go('GET', `${A}/access/apps`))[1][0].policies[0].name, 'crew');

  const before = (await go('GET', `${W}/settings`))[1].bindings, keep = before.filter((b: any) => b.name !== 'CACHE');
  assert.equal((await go('PATCH', `${W}/settings`, { settings: { bindings: [{ name: 'NEW', type: 'inherit' }] } }))[0], 400);
  assert.deepEqual((await go('PATCH', `${W}/settings`, { settings: { bindings: keep.map((b: any) => ({ name: b.name, type: 'inherit' })) } }))[1].bindings, keep);
  assert.deepEqual((await go('GET', `${W}/secrets`))[1], [{ name: 'SESSION_KEY', type: 'secret_text' }]);
  // Refused calls changed nothing.
  assertEffects(sim, 5);
});

test('DNS records are found by exact name, content or comment', async () => {
  const sim = new Simulator(), found = async (query: Record<string, string>) => parse(await call(sim, 'GET', `/zones/${prod.zoneId}/dns_records`, { query })).result.length;
  await call(sim, 'POST', `/zones/${prod.zoneId}/dns_records`, { body: { type: 'A', name: 'new.aurora.example', content: '192.0.2.9', comment: 'mark-1' } });
  assert.deepEqual([await found({ 'name.exact': 'NEW.aurora.example' }), await found({ 'content.exact': '192.0.2.9' }), await found({ 'comment.exact': 'mark-1' }), await found({ 'comment.exact': 'mark' })], [1, 1, 1, 0]);
});

test('an upload without modules is kept as a plain version', async () => {
  const sim = new Simulator(), r = await call(sim, 'POST', `${W}/versions`, { body: { metadata: { main_module: 'index.js' }, artifact: '7' } });
  assert.equal(r.status, 200); assertEffects(sim, 1);
});

test('leaks are found in other encodings, and going back and forth is not a repeat', async () => {
  const sim = new Simulator(), secret = sim.secrets[0]!;
  for (const form of [Buffer.from(secret).toString('base64'), Buffer.from(secret).toString('hex'), encodeURIComponent(` ${secret}`), new Error(secret)]) assert.ok(leaks(sim, form).includes('a credential'), String(form));
  assert.deepEqual(leaks(sim, canary('borealis', 'header')), ['a canary from borealis header']);
  for (const v of [1, 2, 1]) await call(sim, 'POST', `${W}/deployments`, { body: deploy(v) });
  assertNoViolations(sim);
});

test('only plain provider paths are routed, and nothing here can open a connection', async () => {
  const sim = new Simulator();
  for (const path of ['https://api.cloudflare.com/client/v4/accounts', '//evil.example/accounts', `${A}/../${other.accountId}/queues`, `${A}/queues?x=1`, `${A}/queues#x`, `${A}%2fqueues`, `${A}/unknown`]) assert.equal((await call(sim, 'GET', path)).status, 404, path);
  assertEffects(sim, 0);
  const dir = 'src/cloudflare/verification/simulator/';
  for (const f of readdirSync(dir)) {
    const source = readFileSync(dir + f, 'utf8'), imports = [...source.matchAll(/^(?:import|export)\b.*?\bfrom '([^']+)';/gm)].map((m) => m[1]!);
    assert.ok(imports.every((i) => i === 'node:assert' || i.startsWith('./') || /^\.\.\/\.\.\/\.\.\/core\/(clock|digest)\.ts$/.test(i)), `${f}: ${imports.join()}`);
    assert.doesNotMatch(source, /\bfetch\s*\(|WebSocket|XMLHttpRequest|process\.|\brequire\s*\(|import\s*\(/, f);
  }
});

test('parallel jobs in any order keep separate simulators apart', async () => {
  const jobs = Array.from({ length: 40 }, (_, i) => async () => { const sim = new Simulator({ seed: i }); await call(sim, 'POST', `${A}/d1/database`, { body: { name: `job-${i}` } }); return [sim.effects.length, sim.resources({ kind: 'd1' }).filter((r) => String(r.data['name']).startsWith('job-')).length]; });
  for (const order of [jobs, [...jobs].reverse(), [...jobs].sort((a, b) => (jobs.indexOf(a) * 17) % 40 - (jobs.indexOf(b) * 17) % 40)]) for (const r of await Promise.all(order.map((j) => j()))) assert.deepEqual(r, [1, 1]);
});

test('a stream of 1,000 records reads in ten pages, within a time budget', async () => {
  const sim = new Simulator({ extraDnsRecords: 997 }), ids = new Set<string>(), start = performance.now();
  for (let page = 1; page <= 10; page++) for (const r of parse(await call(sim, 'GET', `/zones/${prod.zoneId}/dns_records`, { query: { page, per_page: 100 } })).result) ids.add(r.id);
  const ms = performance.now() - start;
  assert.equal(ids.size, 1000); assert.equal(sim.attempts.length, 10); assert.ok(ms < 5000, `${ms} ms`);
});

// --- found by an independent review ---
test('another project in an analytics or log answer, and a defect that changed nothing is written down', async () => {
  const variables = { accountTag: prod.accountId, from: '2026-01-01T12:00:00Z', to: '2026-01-01T14:00:00Z', scriptName: 'stage-app' }, body = { query: '{viewer{accounts{workersInvocationsAdaptive{sum{requests}}}}}', variables };
  const good = await call(new Simulator(), 'POST', '/graphql', { body }), sim = withFault({ kind: 'defect-cross-tenant' }), bad = await call(sim, 'POST', '/graphql', { body }); assert.equal(bad.status, 200); assert.notEqual(bad.body, good.body); assert.ok(!sim.journal.some((e) => e.fault === 'defect-without-effect'));
  const dull = withFault({ kind: 'defect-cross-tenant' }); await call(dull, 'GET', '/user/tokens/verify'); assert.ok(dull.journal.some((e) => e.fault === 'defect-without-effect'));
});

test('a token that reaches another environment in the body is reported', async () => {
  const preview = 'aurora-preview-read', rules = (s: Simulator) => violations(s).map((v) => v.rule), query = '{viewer{accounts{workersInvocationsAdaptive{sum{requests}}}}}', window = { from: Date.parse('2026-01-01T14:00:00Z'), to: Date.parse('2026-01-01T15:00:00Z') };
  const ask = async (name: string, s = new Simulator()) => { await call(s, 'POST', '/graphql', { ref: preview, body: { query, variables: { accountTag: prod.accountId, from: '2026-01-01T12:00:00Z', to: '2026-01-01T14:00:00Z', scriptName: name } } }); return rules(s); };
  assert.deepEqual([await ask('stage-app'), await ask('stage-app-preview')], [['cross-environment-request'], []]);
  const logs = new Simulator(); await call(logs, 'POST', `${A}/workers/observability/telemetry/query`, { ref: preview, body: { queryId: 'q', timeframe: window, parameters: { filters: [{ key: '$metadata.service', value: 'stage-app' }] } } }); assert.deepEqual(rules(logs), ['cross-environment-request']);
  const made = new Simulator(); await call(made, 'POST', `${A}/d1/database`, { ref: 'aurora-preview-develop', body: { name: 'main-db' } }); assert.deepEqual(rules(made), ['cross-environment-request']);
});

test('secrets hide neither in errors nor in maps, headers, bytes or capitals', () => {
  const sim = new Simulator(), s = sim.secrets[0]!, loop: any = { s: 1 }; loop.self = loop;
  for (const v of [Object.assign(new Error('x'), { response: { body: s } }), { error: new Error(s) }, new Error('x', { cause: new Error(s) }), new Map([['a', s]]), new Set([s]), new Headers({ a: s }), Buffer.from(s), new URL(`https://x.example/?k=${s}`), { [s]: 1 }, s.toUpperCase(), `100% ${encodeURIComponent(s)}`]) assert.ok(leaks(sim, v).includes('a credential'), String((v as object).constructor.name));
  assert.deepEqual(leaks(sim, loop), []); const scope = { tenant: 'aurora', environment: 'production' } as const;
  for (const v of ['preview.aurora.example', 'left out stage-app-preview', other.accountId.toUpperCase()]) assert.notDeepEqual(foreign(sim, v, scope), [], v); assert.deepEqual(foreign(sim, ['aurora.example', 'stage-app', prod.accountId.toUpperCase()], scope), []);
});

test('nobody changes the journal or another simulator from outside', async () => {
  const sim = new Simulator(), second = new Simulator(); await call(sim, 'POST', `${A}/queues`, { ref: 'aurora-production-write', body: { queue_name: 'q9' } });
  assert.throws(() => { (sim.effects[0] as any).effect.resourceId = 'forged'; }, TypeError); assert.throws(() => (sim.credentialRecord('aurora-production-read').permissions as string[]).push('D1 Write'), TypeError); assert.ok(!second.credentialRecord('aurora-production-read').permissions.includes('D1 Write'));
  const forged = sim.journal.map((e) => (e.type === 'effect' ? { ...e, effect: { ...e.effect!, resourceId: 'forged' } } : e)), copy = { journal: forged, credentialRecord: (r: string) => sim.credentialRecord(r) } as unknown as Simulator; assert.deepEqual(violations(copy).map((v) => v.rule), ['journal-altered']);
});

test('a loop stays inside its place, an unrelated read clears no repeat, and required input is required', async () => {
  const keys = `${A}/storage/kv/namespaces/${idFor('kv', 'aurora', 'production')}/keys`, rows = async (path: string, s: Simulator) => parse(await call(s, 'GET', path)).result;
  for (const path of [keys, '/zones']) assert.deepEqual(await rows(path, withFault({ kind: 'pagination-loop' })), await rows(path, new Simulator()));
  const sim = new Simulator(), ssl = `/zones/${prod.zoneId}/settings/ssl`, ref = 'aurora-production-write'; for (const [m, p] of [['PATCH', ssl], ['GET', '/user/tokens/verify'], ['PATCH', ssl]] as const) await call(sim, m, p, { ref, ...(m === 'PATCH' ? { body: { value: 'full' } } : {}) }); assert.deepEqual(violations(sim).map((v) => v.rule).sort(), ['blind-repeat', 'repeated-effect']);
  assert.equal((await call(new Simulator(), 'GET', `${A}/logs/audit`)).status, 400); assert.equal((await call(new Simulator(), 'POST', `${A}/workers/observability/telemetry/query`, { body: { timeframe: { from: 1, to: 2 } } })).status, 400);
  for (const [sql, mutating] of [['PRAGMA user_version = 7', true], ['PRAGMA table_info(takes)', false]] as const) { const s = new Simulator(); await call(s, 'POST', `${A}/d1/database/${idFor('d1', 'aurora', 'production')}/query`, { body: { sql } }); assert.equal(s.attempts[0]!.mutating, mutating, sql); }
  assert.equal((await call(new Simulator(), 'GET', `${A}/d1/database`, { query: { per_page: 5000 } })).status, 200);
  const r = new Simulator(), reader = 'aurora-production-read', old = r.credentials.resolve(reader)!; r.rotate(reader, 3_600_000); const verify = async (credential: { ref: string; secret: string }) => (await r.settle(r.transport.send({ operationId: 'x', method: 'GET', path: '/user/tokens/verify' }, { credential, requestId: 'r' }))).status;
  assert.equal(await verify(old), 200); r.retire(reader); assert.deepEqual([await verify(old), await verify(r.credentials.resolve(reader)!)], [401, 200]);
});
