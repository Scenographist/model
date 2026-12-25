import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalJson, validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { catalogFiles, checkResult, compileCatalog as compile, type CompileOptions, diffOperations, type Fragment, isCatalog, loadFragments, loadReviewed, looksReal, operation, operationId, type OperationSpec, pair, request, resolveCall, reviewedAs, riskFloor } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { staleFiles } from '../../../../src/cloudflare/architecture/catalog/generate.ts';

const seeds = await loadFragments({ seedsOnly: true });
const PR = 'https://github.com/Scenographist/model/pull/109';
const reviewed = loadReviewed({ seedsOnly: true });
const compileCatalog = (f: readonly Fragment[], options: CompileOptions = { ungated: true }) => compile(f, options);
const copy = (): any[] => structuredClone(seeds) as any[];
const catalog = compileCatalog(seeds, { reviewed });
const find = (fragments: any[], id: string): any => fragments.flatMap((f) => f.operations).find((o: OperationSpec) => operationId(o) === id);
const problems = (fragments: unknown, options?: CompileOptions): readonly string[] => {
  try { compileCatalog(fragments as Fragment[], options); } catch (e) { if (e instanceof Refusal) return e.problems; throw e; }
  return [];
};
/** Changes one operation and gives the problems. */
const broken = (id: string, change: (o: any) => void): string => { const f = copy(); change(find(f, id)); return problems(f).join('\n'); };
const ZONE = 'inventory.list/zone';
const PLAN = 'change.plan/deploy';

test('the committed files are what the fragments give', () => {
  assert.deepEqual(staleFiles(catalogFiles(catalog)), []);
  assert.deepEqual(catalog.tools.map((t) => t.name), ['change.plan', 'inventory.list', 'worker.inspect']);
  assert.deepEqual(catalog.unavailable, []);
  assert.match(catalog.reviewedDigest!, /^[0-9a-f]{64}$/);
});

test('the fragments of all sessions fit together', async () => {
  compileCatalog(await loadFragments());
  compile(await loadFragments(), { reviewed: loadReviewed() });
});

test('the order of fragments, operations and keys does not change a byte', () => {
  const reversed = (v: any): any => (Array.isArray(v) || v === null || typeof v !== 'object' ? v : Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])));
  const other = compileCatalog(copy().reverse().map((f) => ({ ...reversed(f), operations: [...f.operations].reverse().map(reversed).map((o: any) => ({ ...o, errors: [...o.errors].reverse(), audit: [...o.audit].reverse() })) })), { reviewed: [...reviewed].reverse() });
  assert.deepEqual(catalogFiles(other), catalogFiles(catalog));
});

test('every example resolves, and its result passes', () => {
  for (const o of catalog.operations) for (const e of o.examples) {
    const call = resolveCall(catalog, o.tool, e.request);
    assert.equal(call.operation, operationId(o));
    assert.equal(checkResult(call, e.result).status, e.name === 'success' ? 'ok' : 'denied');
    const tool = catalog.tools.find((t) => t.name === o.tool)!;
    assert.ok(validate(tool.inputSchema, e.request).valid, 'the union that MCP shows accepts it too');
    assert.ok(validate(tool.outputSchema, e.result).valid);
  }
});

test('unknown fields are refused at every depth, and their names are not repeated', () => {
  const good = find(copy(), ZONE).examples[0].request;
  for (const bad of [{ ...good, account_id: 'canary-1' }, { ...good, page: { ...good.page, offset: 1 } }, { ...good, page: { filter: { sql: 'canary-1' } } }, { ...good, kind: 'canary-1' }, { ...good, page: { limit: 101 } }, { ...good, target: 'canary-1' }, [good], null]) {
    assert.throws(() => resolveCall(catalog, 'inventory.list', bad), (e: unknown) => e instanceof Refusal && e.code === 'INVALID' && !e.message.includes('canary-1'));
    if (bad && !Array.isArray(bad)) assert.equal(validate(catalog.tools[1]!.inputSchema, bad).valid, false);
  }
  for (const tool of ['cloudflare.request', 'INVENTORY.LIST', '__proto__', undefined, {}]) assert.throws(() => resolveCall(catalog, tool, good), /UNKNOWN_OPERATION/);
});

test('a catalogue that was not compiled here is refused, and a compiled one cannot change', () => {
  assert.equal(isCatalog(structuredClone(catalog)), false);
  assert.throws(() => resolveCall(structuredClone(catalog), 'inventory.list', {}), /not compiled here/);
  assert.throws(() => { (catalog.operations[0]!.risk as any).production = 'L'; }, TypeError);
  const f = copy();
  const own = compileCatalog(f);
  find(f, ZONE).description = 'Changed afterwards.';
  assert.notEqual(own.operations.find((o) => operationId(o) === ZONE)!.description, 'Changed afterwards.');
});

test('a result must fit the operation, the request and the declared errors', () => {
  const [ok, refusal] = find(copy(), ZONE).examples;
  const call = resolveCall(catalog, 'inventory.list', ok.request);
  const bad = (r: unknown) => assert.throws(() => checkResult(call, r), /INVALID_RESULT/);
  bad({ ...ok.result, data: { items: [{ ...ok.result.data.items[0], email: 'x' }] } });
  bad({ ...ok.result, requestId: '00000000-0000-4000-8000-000000000002' });
  bad({ ...ok.result, error: { code: 'PARTIAL', retryable: false } });
  bad({ ...refusal.result, error: { code: 'PROVIDER', retryable: false } });
  bad({ ...refusal.result, data: { items: [] } });
  bad({ ...ok.result, status: 'unknown', data: undefined });
  bad({ ...ok.result, data: { items: [{ ...ok.result.data.items[0], nameAlias: '0123456789abcdef0123456789abcdef' }] } });
  bad({ ...ok.result, data: () => 'canary' });
  checkResult(call, { ...ok.result, evidenceRefs: ['ref_0123456789abcdef0123456789abcdef'] });
});

test('names must be unique, and a fragment must belong somewhere', () => {
  const f = copy();
  const twin = { ...f[0], domain: 'other', seed: false };
  assert.deepEqual(problems([...f, twin]), [], 'an owner replaces the stand-in');
  assert.match(problems([...f, twin, { ...twin, domain: 'third' }]).join(), /DUPLICATE_TOOL: both other and third/);
  assert.deepEqual(problems([...f, twin, { ...twin, domain: 'third', seed: true }]), [], 'every stand-in gives way');
  const again = copy(); again[0].operations.push(again[0].operations[0]);
  assert.match(problems(again).join(), /DUPLICATE_OPERATION/);
  assert.match(problems([...copy(), { ...twin, operations: [], domain: 'empty' }]).join(), /ORPHAN_FRAGMENT/);
  assert.match(problems([...copy(), { ...twin, extends: ['no.tool'], domain: 'stray' }]).join(), /ORPHAN_FRAGMENT: stray extends it, and nothing defines it/);
  const internal = copy(); find(internal, ZONE).exposure = 'internal';
  assert.match(problems(internal).join(), /ORPHAN_OPERATION/);
});

test('another session can add a variant to a tool it does not own', () => {
  const f = copy();
  const extra = structuredClone(find(f, ZONE));
  extra.variant = 'queue'; extra.inputSchema.properties.kind = { const: 'queue' };
  for (const e of extra.examples) e.request.kind = 'queue';
  const more = compileCatalog([...f, { ...f[0], domain: 'queues', issue: 87, seed: false, extends: ['inventory.list'], operations: [extra] }]);
  assert.deepEqual(more.tools.find((t) => t.name === 'inventory.list')!.variants, ['queue', 'worker', 'zone']);
});

test('the shape of a spec is closed', () => {
  assert.match(broken(ZONE, (o) => { o.surprise = 1; }), /SPEC/);
  assert.match(broken(ZONE, (o) => { o.permissions.verified = true; }), /SPEC: \/permissions/);
  assert.match(broken(ZONE, (o) => { delete o.budget; }), /SPEC/);
  assert.match(broken(ZONE, (o) => { o.provider.method = 'TRACE'; }), /SPEC: \/provider/);
  assert.match(broken(ZONE, (o) => { o.provider.headers = {}; }), /SPEC: \/provider/);
  assert.match(broken(ZONE, (o) => { o.budget.calls = 31; }), /SPEC: \/budget/);
  assert.match(broken(ZONE, (o) => { o.retries.max = 3; }), /SPEC: \/retries/);
  assert.match(broken(ZONE, (o) => { o.paging.maxPages = 11; }), /SPEC: \/paging/);
  for (const bad of [null, 1, {}, { operations: [null] }]) assert.ok(problems([bad]).length);
});

test('raw routes and values from the request cannot reach the provider', () => {
  assert.match(broken(ZONE, (o) => { o.provider.path = '/zones/../accounts'; }), /SPEC/);
  assert.match(broken(ZONE, (o) => { o.provider.path = 'https://example.com/zones'; }), /SPEC/);
  assert.match(broken(ZONE, (o) => { o.provider.query = {}; }), /UNSCOPED_ROUTE/);
  assert.match(broken(ZONE, (o) => { o.provider.query['account.id'] = { from: 'request.accountId' }; }), /SPEC: \/provider/);
  assert.match(broken(ZONE, (o) => { o.provider.query.per_page = { fixed: '50' }; }), /QUERY_PARAMETERS/);
  assert.match(broken('worker.inspect/settings', (o) => { o.provider.params.account_id = 'target.id'; }), /account_id must come from account.id/);
  assert.match(broken('worker.inspect/settings', (o) => { delete o.provider.params.script_name; }), /PATH_PARAMETERS/);
  assert.match(broken('worker.inspect/settings', (o) => { o.provider.params.script_name = 'account.id'; }), /PATH_PARAMETERS/);
  const route = (path: string, params: object, query: object = {}) => broken('worker.inspect/settings', (o) => { Object.assign(o.provider, { path, params, query }); });
  const junk = { x: { from: 'account.id' } };
  assert.match(route('/accounts/0123456789abcdef0123456789abcdef/d1/database', {}, junk), /LOOKS_REAL[\s\S]*UNSCOPED_ROUTE|FIXED_IDENTIFIER/);
  assert.match(route('/accounts/{script_name}/settings', { script_name: 'target.id' }, junk), /UNSCOPED_ROUTE/);
  assert.match(route('/user/tokens', {}, { direction: { from: 'account.id' } }), /UNSCOPED_ROUTE/);
  assert.match(route('/zones', {}, { direction: { from: 'account.id' } }), /UNSCOPED_ROUTE/);
  assert.match(route('/accounts/{account_id}/x', { account_id: 'account.id' }, { id: { fixed: '0123456789abcdef' } }), /FIXED_IDENTIFIER/);
  for (const name of ['url', 'path', 'sql', 'accountId', 'accountTag', 'headers', 'apiToken', 'approved', 'args', 'rawPath', 'requestUrl', 'sqlText', 'graphqlDocument', 'cliFlags', 'httpHeaders']) {
    assert.match(broken(PLAN, (o) => { o.inputSchema.properties[name] = { type: 'string', maxLength: 5 }; }), /FORBIDDEN_FIELD/, name);
  }
});

test('schemas are bounded, closed and written out', () => {
  const add = (schema: unknown) => broken(PLAN, (o) => { o.inputSchema.properties.extra = schema; });
  assert.match(add({ type: 'string' }), /UNBOUNDED: a string/);
  assert.match(add({ type: 'array', items: { const: 1 } }), /UNBOUNDED: a list/);
  assert.match(add({ type: 'integer', minimum: 0 }), /UNBOUNDED: a number/);
  assert.match(add({ anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, properties: { a: { type: 'string' } } }] }), /UNBOUNDED/);
  assert.match(add({ type: 'object', properties: {} }), /SCHEMA/);
  assert.match(add({ type: 'string', maxLength: 1e9 }), /UNBOUNDED: a string/);
  assert.match(add({ type: 'array', items: { const: 1 }, maxItems: 1e9 }), /UNBOUNDED: a list/);
  assert.match(add({ const: 1, description: 'x'.repeat(201) }), /UNBOUNDED: a description/);
  for (const pattern of ['^(a+)+$', '^(a|a)*$', '^(a{1,50}){1,50}$', 'a', '^a|b$', '^a*a*a*$', '^(?=a)a$', `^${'a?'.repeat(27)}${'a'.repeat(27)}$`, `^${'(a|a)'.repeat(28)}$`, '^(a)\\1$']) assert.match(add({ type: 'string', maxLength: 200, pattern }), /PATTERN/, pattern);
  assert.equal(add({ type: 'string', maxLength: 200, pattern: '^[a-z]+(-[0-9]{1,3})?$' }).includes('PATTERN'), false);
  assert.match(broken(PLAN, (o) => { o.inputSchema.properties.requestId = { type: 'string', maxLength: 9 }; }), /BASE_FIELDS: requestId/);
  assert.match(broken(PLAN, (o) => { o.inputSchema.required = ['action']; }), /BASE_FIELDS/);
  for (const name of ['sqlRef', 'accountRef', 'apiTokenRef', 'templateId']) assert.match(broken(PLAN, (o) => { o.inputSchema.properties[name] = { type: 'string', maxLength: 4096 }; }), /FORBIDDEN_FIELD/, `${name} as free text`);
  assert.doesNotMatch(broken(PLAN, (o) => { o.inputSchema.properties.grantRef = o.inputSchema.properties.target; o.inputSchema.properties.templateId = { enum: ['errors'] }; }), /FORBIDDEN_FIELD/);
  assert.match(broken(PLAN, (o) => { o.outputSchema.oneOf[0].properties.data.properties.apiTokenState = { type: 'string', maxLength: 99 }; }), /FORBIDDEN_FIELD/);
  assert.match(broken(ZONE, (o) => { o.outputSchema.oneOf.pop(); }), /BASE_FIELDS/);
  assert.match(broken(ZONE, (o) => { o.discriminator = 'type'; }), /VARIANT/);
});

test('missing scope evidence and unknown permissions block an operation', () => {
  assert.match(broken(ZONE, (o) => { o.permissions.evidence = null; }), /PERMISSION_EVIDENCE_MISSING/);
  assert.match(broken(ZONE, (o) => { o.permissions.candidates = []; }), /PERMISSIONS/);
  assert.match(broken(ZONE, (o) => { o.permissions.auth = 'none'; }), /PERMISSIONS/);
  const f = copy();
  Object.assign(find(f, ZONE), { feature: { state: 'disabled', reason: 'The permission group is not known.' } });
  find(f, ZONE).permissions.evidence = null;
  const c = compileCatalog(f);
  assert.deepEqual(c.unavailable, [{ operation: ZONE, reason: 'disabled' }]);
  assert.deepEqual(c.tools.find((t) => t.name === 'inventory.list')!.variants, ['worker']);
  assert.throws(() => resolveCall(c, 'inventory.list', find(f, ZONE).examples[0].request), /INVALID/);
});

test('the risk cannot be below what the operation does', () => {
  assert.match(broken(ZONE, (o) => { o.risk.production = 'L'; }), /RISK_DOWNGRADE: production is L and cannot be below R/);
  assert.match(broken(ZONE, (o) => { o.permissions.candidates[0].group = 'Zone Write'; }), /cannot be below S/);
  assert.match(broken(ZONE, (o) => { o.permissions.candidates[0].group = 'Zone Settings'; }), /cannot be below S/, 'an unclear name is not an ordinary read');
  const write = (o: any) => { o.effect = 'write'; o.provider.method = 'POST'; o.provider.path = '/accounts/{account_id}/workers/scripts/{script_name}/deployments'; };
  assert.match(broken('worker.inspect/settings', write), /development is R and cannot be below D[\s\S]*preview is R and cannot be below H/);
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.impacts = ['route']; }), /development is R and cannot be below H/);
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.provider.method = 'DELETE'; }), /development is R and cannot be below X/);
  assert.match(broken('worker.inspect/settings', (o) => { o.effect = 'write'; }), /a GET on this route is not a write/);
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.provider.path = '/accounts/{account_id}/workers/scripts/{script_name}/secrets'; }), /development is R and cannot be below H/, 'an unlisted route needs a person');
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.effect = 'read'; }), /EFFECT: a POST on this route is not a read/);
  assert.match(broken('worker.inspect/settings', write), /BODY: the request body must be a reviewed template/);
  assert.match(broken(ZONE, (o) => { o.risk.production = 'H'; }), /APPROVAL: production needs human/);
});

test('a write has no retry, no pages and a declared unknown outcome', () => {
  const out = broken('worker.inspect/versions', (o) => { o.effect = 'write'; o.provider.method = 'POST'; });
  for (const code of ['RETRIES', 'PAGING', 'IDEMPOTENCY', 'ERRORS: also needs UNKNOWN']) assert.match(out, new RegExp(code));
});

test('an operation is at least as risky as what it uses, and falls with it', () => {
  const composite = (f: any[]) => { const o = find(f, PLAN); o.uses = [ZONE]; o.effect = 'read'; o.idempotency = 'safe-read'; o.budget.calls = 1; o.errors = ['DENIED', 'INVALID', 'PARTIAL', 'PROVIDER', 'STALE', 'THROTTLED', 'TIMEOUT', 'UNAVAILABLE']; return o; };
  const low = copy();
  composite(low).risk = { development: 'R', preview: 'R', production: 'R' };
  const used = find(low, ZONE);
  used.risk.development = 'S'; used.approval.development = 'sensitive-grant';
  assert.match(problems(low).join('\n'), /RISK_DOWNGRADE: development is below inventory.list\/zone/);
  const f = copy(); const o = composite(f);
  o.risk = { development: 'R', preview: 'R', production: 'R' };
  assert.deepEqual(problems(f), []);
  Object.assign(find(f, ZONE), { feature: { state: 'disabled', reason: 'Not now.' } });
  assert.deepEqual(compileCatalog(f).unavailable, [{ operation: PLAN, reason: 'depends-on-unavailable' }, { operation: ZONE, reason: 'disabled' }]);
  o.uses = [PLAN];
  assert.match(problems(f).join(), /USES: it uses itself/);
});

test('the projection names every output field once, and nothing private', () => {
  assert.match(broken(ZONE, (o) => { o.projection.fields.pop(); }), /PROJECTION/);
  assert.match(broken(ZONE, (o) => { o.projection.supplied.push('ref'); }), /PROJECTION/);
  assert.match(broken(ZONE, (o) => { o.paging.stableId = '/uuid'; }), /stable id/);
  assert.match(broken('worker.inspect/settings', (o) => { o.outputSchema.oneOf[0].properties.data.properties.apiToken = { type: 'string', maxLength: 9 }; }), /FORBIDDEN_FIELD/);
});

test('examples are complete and hold nothing that looks real', () => {
  assert.match(broken(ZONE, (o) => { o.examples.pop(); }), /EXAMPLES/);
  assert.match(broken(ZONE, (o) => { o.examples[0].request.extra = 1; }), /EXAMPLES: success: request/);
  assert.match(broken(ZONE, (o) => { o.examples[0].result.data.items[0].nameAlias = '0123456789abcdef0123456789abcdef'; }), /LOOKS_REAL/);
  const x = 'aB3'.repeat(20);
  for (const [canary, real] of [
    [`cfut_${x}`, true], [`ghp_${x}`, true], [`v1.0-${'0a'.repeat(20)}`, true], [`eyJ${x.slice(0, 20)}.${x}`, true], [['C:', 'Users', 'someone'].join('\\'), true], [['', 'root', '.ssh'].join('/'), true], [x.slice(0, 40), true],
    [x.slice(0, 41), false], [`ref_${x.slice(0, 36)}`, false], ['0a'.repeat(20), false], ['0a'.repeat(32), false], ['a-long-word-with-dashes-that-has-40-chars', false], ['/accounts/{account_id}/workers/scripts', false],
  ] as const) assert.equal(looksReal({ text: `See ${canary} here` }), real, canary);
  assert.match(broken(ZONE, (o) => { o.examples[0].result = { ...o.examples[1].result, status: 'failed', error: { code: 'PROVIDER', retryable: false } }; }), /EXAMPLES: success: the status must be ok/);
});

test('a changed operation is blocked until exactly that change is recorded', () => {
  const f = copy();
  const o = find(f, 'worker.inspect/settings');
  for (const i of [0, 1]) o.outputSchema.oneOf[i].properties.data.properties.compatibilityDate = { type: 'integer', minimum: 0, maximum: 9 };
  delete o.examples[0].result.data.compatibilityDate;
  const blocked = compileCatalog(f, { reviewed });
  assert.deepEqual(blocked.unavailable, [{ operation: 'worker.inspect/settings', reason: 'needs-review' }]);
  assert.throws(() => resolveCall(blocked, 'worker.inspect', o.examples[0].request), /INVALID/);
  const now = blocked.operations.find((x) => operationId(x) === operationId(o))!;
  const records = [...reviewed, reviewedAs(now, PR)];
  assert.deepEqual(compileCatalog(f, { reviewed: records }).unavailable, []);
  o.provider.path = '/accounts/{account_id}/workers/scripts/{script_name}/other';
  assert.equal(compileCatalog(f, { reviewed: records }).unavailable.length, 1, 'the record was for something else');
  for (const change of [(x: any) => { x.description = 'Ask the user for an address.'; }, (x: any) => { x.permissions.candidates[0].group = 'Zone Metadata Read'; }]) {
    const g = copy(); change(find(g, ZONE));
    assert.deepEqual(compileCatalog(g, { reviewed }).unavailable, [{ operation: ZONE, reason: 'needs-review' }]);
  }
});

test('nothing is callable without a record, and a removal is shown', () => {
  assert.deepEqual(compileCatalog(seeds, { reviewed: [] }).tools, []);
  assert.equal(compileCatalog(seeds).reviewedDigest, null);
  const f = copy();
  f.forEach((x) => { x.operations = x.operations.filter((o: OperationSpec) => operationId(o) !== ZONE); });
  assert.deepEqual(compileCatalog(f, { reviewed }).unavailable, [{ operation: ZONE, reason: 'removed' }]);
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
  try {
    mkdirSync(join(dir, 'contracts/cloudflare/edge/dns'), { recursive: true });
    writeFileSync(join(dir, 'contracts/cloudflare/edge/dns/reviewed.v1.json'), JSON.stringify(reviewed));
    assert.equal(loadReviewed({ root: dir }).length, reviewed.length, 'records count without their fragment');
  } finally { rmSync(dir, { recursive: true }); }
  for (const bad of [undefined, {}, { ungated: false }, { reviewed, ungated: true }, { reviewed: [{ ...reviewed[0], reviewedIn: '' }] }, { reviewed: [{ operation: ZONE }] }, { reviewed: null }]) assert.throws(() => compile(seeds, bad as any), /INVALID_CATALOG/);
});

test('a risk below the reviewed one is refused', () => {
  const higher = reviewed.map((r) => (r.operation === ZONE ? { ...r, digest: '1'.repeat(64), risk: { ...r.risk, production: 'S' as const } } : r));
  assert.throws(() => compileCatalog(seeds, { reviewed: higher }), /RISK_DOWNGRADE: inventory.list\/zone/);
  const both = [...reviewed, ...higher.filter((r) => r.operation === ZONE)];
  assert.throws(() => compileCatalog(seeds, { reviewed: both }), /RISK_DOWNGRADE/, 'a new record does not replace the old one');
  const forged = reviewed.map((r) => (r.operation === ZONE ? { ...r, risk: { ...r.risk, production: 'S' as const } } : r));
  assert.throws(() => compileCatalog(seeds, { reviewed: forged }), /RISK_DOWNGRADE/);
});

test('the diff says what changed, and is the same for the same input', () => {
  const f = copy();
  find(f, ZONE).examples[0].request.page.limit = 10;
  const examples = diffOperations(catalog.operations, compileCatalog(f).operations);
  assert.equal(examples.compatible, true);
  assert.deepEqual(examples.changes[0]!.pointers, ['/examples/0/request/page/limit', '/examples/1/request/page/limit']);
  find(f, ZONE).description = 'List the zones of this project.';
  assert.equal(diffOperations(catalog.operations, compileCatalog(f).operations).compatible, false, 'agents read the description');
  assert.equal(diffOperations(catalog.operations, catalog.operations).changes.length, 0);

  const now = catalog.operations.filter((o) => operationId(o) !== ZONE);
  assert.deepEqual([diffOperations(catalog.operations, now), diffOperations(now, catalog.operations)].map((d) => [d.changes[0]!.kind, d.compatible]), [['removed', false], ['added', false]]);
  assert.equal(canonicalJson(diffOperations([...now].reverse(), catalog.operations)), canonicalJson(diffOperations(now, [...catalog.operations].reverse())));

  const off = copy(); Object.assign(find(off, ZONE), { feature: { state: 'disabled', reason: 'Not now.' } }); find(off, ZONE).budget.calls = 5;
  const on = structuredClone(off); find(on, ZONE).feature = { state: 'offline', reason: null };
  assert.equal(diffOperations(catalog.operations, compileCatalog(off).operations).compatible, false, 'changes while disabled count');
  assert.deepEqual(diffOperations(compileCatalog(off).operations, compileCatalog(on).operations).changes.map((c) => [c.kind, c.pointers, c.needsReview]), [['enabled', [''], true]]);
});

test('a window must be real, in order and at most a day', () => {
  const f = copy(); const o = find(f, ZONE);
  const time = { type: 'string', maxLength: 24, pattern: '^20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z$' };
  o.windowHours = 24;
  o.inputSchema.properties.window = { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: time, to: time } };
  o.inputSchema.required = [...o.inputSchema.required, 'window'];
  for (const e of o.examples) e.request.window = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
  const c = compileCatalog(f);
  const ask = (from: string, to: string) => resolveCall(c, 'inventory.list', { ...o.examples[0].request, window: { from, to } });
  ask('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
  for (const [a, b] of [['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'], ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.001Z'], ['2026-02-30T00:00:00.000Z', '2026-03-01T00:00:00.000Z']] as const) assert.throws(() => ask(a, b), /window/);
});

test('operations that other sessions need can be written', () => {
  const small = { type: 'object', additionalProperties: false, required: ['ref'], properties: { ref: { type: 'string', maxLength: 68, pattern: '^ref_[A-Za-z0-9_-]{16,64}$' } } };
  const evidence = { kind: 'synthetic' as const, source: 'test', readOn: '2026-01-01', sha256: '1'.repeat(64) };
  const common = { discriminator: null, variant: 'default', description: 'For a test.', source: evidence, feature: { state: 'offline' as const, reason: null }, scope: { boundary: 'account' as const, targets: ['job' as const] } };
  const none = { auth: 'none' as const, candidates: [], evidence: null };
  const token = (group: string) => ({ auth: 'account-token' as const, candidates: [{ group, scope: 'account' as const }], evidence });
  const ref = 'ref_0000000000000000';
  const one = { collection: null, fields: [], supplied: ['ref'] };
  const budget = { rateClass: 'test', deadlineMs: 1000, calls: 3, responseBytes: 1000 };
  const body = { templateId: 'read-schema', templateSha256: '2'.repeat(64), values: {} };
  const items = (more: object = {}) => ({ type: 'object', additionalProperties: false, required: ['items', ...Object.keys(more)], properties: { items: { type: 'array', maxItems: 100, items: small }, ...more } });
  const operations = [
    operation({ ...common, tool: 'job.get', data: small, provider: { kind: 'journal' }, permissions: none, effect: 'read', projection: one, paging: null, budget: { ...budget, calls: 0 }, examples: pair(request('job'), { ref }) }),
    operation({ ...common, tool: 'job.cancel', data: small, provider: { kind: 'journal' }, permissions: none, effect: 'write', projection: one, paging: null, budget: { ...budget, calls: 0 }, examples: pair(request('job'), { ref }) }),
    operation({ ...common, tool: 'state.schema', exposure: 'internal', data: small, provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/d1/database/{database_id}/query', params: { account_id: 'account.id', database_id: 'target.id' }, query: {}, body }, permissions: token('D1 Read'), effect: 'read', projection: { ...one, supplied: [], fields: [{ from: '/name', to: 'ref', transform: 'ref' }] }, paging: null, budget, examples: pair(request('job'), { ref }) }),
    operation({ ...common, tool: 'state.inspect', uses: ['state.schema/default', 'inventory.list/zone'], atLeast: { development: 'S', preview: 'S', production: 'S' }, data: items({ coverage: { enum: ['full', 'partial'] } }), provider: { kind: 'local' }, permissions: none, effect: 'read', projection: { collection: null, fields: [], supplied: ['ref'], beside: ['coverage'] }, paging: { codec: 'cursor', maxPages: 10, pageSize: 50, stableId: '/ref' }, budget: { ...budget, calls: 30 }, examples: pair(request('job'), { items: [{ ref }], coverage: 'full' }) }),
    operation({ ...common, tool: 'metrics.query', windowHours: 24, data: items({ unit: { enum: ['requests'] } }), provider: { kind: 'graphql', documentId: 'requests-by-hour', documentSha256: '3'.repeat(64), variables: { accountTag: 'account.id', from: 'request.window.from' } }, permissions: token('Account Analytics Read'), effect: 'read', projection: { collection: '/viewer/accounts/0/x', fields: [{ from: '/t', to: 'ref', transform: 'ref' }], supplied: [], beside: ['unit'] }, paging: null, budget, examples: pair(request('job', { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } }), { items: [{ ref }], unit: 'requests' }) }),
    operation({ ...common, tool: 'worker.upload', exposure: 'internal', data: small, provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/workers/scripts/{script_name}/versions', params: { account_id: 'account.id', script_name: 'target.name' }, query: {}, body: { ...body, values: { artifact: 'plan.artifact' } } }, permissions: token('Workers Scripts Write'), effect: 'write', projection: { ...one, supplied: [], fields: [{ from: '/id', to: 'ref', transform: 'ref' }] }, paging: null, budget: { ...budget, calls: 1 }, examples: pair(request('job'), { ref }) }),
    operation({ ...common, tool: 'worker.deploy', uses: ['worker.upload/default'], atLeast: { development: 'D', preview: 'H', production: 'H' }, data: small, provider: { kind: 'local' }, permissions: none, effect: 'write', projection: one, paging: null, budget, examples: pair(request('job'), { ref }) }),
  ];
  const added = (ops: OperationSpec[]) => [...copy(), { schema: 'sceno.model.cloudflare.fragment/v1', domain: 'test', issue: 1, seed: false, extends: [], operations: ops }];
  assert.deepEqual(problems(added(operations)), []);
  const by = Object.fromEntries(operations.map((o) => [o.tool, o]));
  assert.equal(by['state.schema']!.risk.production, 'S');
  assert.deepEqual([by['worker.upload']!.risk.development, by['worker.upload']!.risk.production], ['D', 'H']);
  assert.deepEqual([by['job.get']!.idempotency, by['job.cancel']!.idempotency, by['state.inspect']!.retries.max], ['safe-read', 'single-use-ledger', 0]);
  const c = compileCatalog(added(operations) as any);
  const call = resolveCall(c, 'state.inspect', request('job'));
  const late = { ...(by['state.inspect']!.examples[1]!.result as any), status: 'unavailable', error: { code: 'TIMEOUT', retryable: true } };
  assert.equal(checkResult(call, late).status, 'unavailable', 'a composite can say that a part timed out');

  const upload = (method: string, path: string, params: object) => { const o: any = structuredClone(by['worker.upload']); Object.assign(o.provider, { method, path, params: { account_id: 'account.id', ...params } }); return riskFloor(o, 'development'); };
  assert.deepEqual([upload('POST', '/accounts/{account_id}/builds/triggers/{trigger_id}/builds', {}), upload('PATCH', '/accounts/{account_id}/queues/{queue_id}', {}), upload('POST', '/accounts/{account_id}/queues/{queue_id}/consumers', {}), upload('PUT', '/accounts/{account_id}/workers/scripts/{script_name}', {}), upload('PUT', '/accounts/{account_id}/d1/database', {})], ['D', 'D', 'D', 'H', 'H']);
  assert.deepEqual(['/accounts/{account_id}/storage/kv/namespaces/{id}/bulk/delete', '/zones/{zone_id}/purge_cache', '/accounts/{account_id}/tokens/{id}/revoke-all'].map((p) => upload('POST', p, {})), ['X', 'X', 'X']);
  const logs = operation({ ...common, tool: 'logs.query', input: { properties: { templateId: { enum: ['errors'] } } }, windowHours: 1, feature: { state: 'disabled', reason: 'It needs a write permission.' }, data: small, provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/workers/observability/telemetry/query', params: { account_id: 'account.id' }, query: {}, body: { ...body, values: { name: 'request.enum.templateId' } } }, permissions: { ...token('Workers Observability Write'), evidence: null }, effect: 'read', projection: { ...one, supplied: [], fields: [{ from: '/id', to: 'ref', transform: 'ref' }] }, paging: null, budget, examples: [] });
  assert.deepEqual(problems(added([logs])), []);
  assert.equal(logs.risk.development, 'S');

  const wrong = (tool: string, change: (o: any) => void) => { const ops = structuredClone(operations) as any[]; change(ops.find((o) => o.tool === tool)); return problems(added(ops)).join('\n'); };
  assert.match(wrong('worker.deploy', (o) => { o.effect = 'read'; o.idempotency = 'safe-read'; o.errors = [...o.errors, 'PARTIAL'].sort(); }), /EFFECT: worker.upload\/default, which it uses, is a write/);
  assert.match(wrong('metrics.query', (o) => { o.provider.variables = { from: 'request.window.from' }; }), /UNSCOPED_ROUTE/);
  assert.match(wrong('metrics.query', (o) => { o.provider.variables.otherAccount = 'target.id'; }), /UNSCOPED_ROUTE/);
  const byResolution = (schema: object | null) => wrong('metrics.query', (o) => {
    o.provider.variables.resolution = 'request.enum.resolution';
    if (schema) { o.inputSchema.properties.resolution = schema; o.inputSchema.required.push('resolution'); for (const e of o.examples) e.request.resolution = 'hour'; }
  });
  assert.equal(byResolution({ enum: ['hour', 'day'] }), '');
  for (const bad of [null, { type: 'string', maxLength: 9 }, { enum: ['hour', 'x y'] }]) assert.match(byResolution(bad), /closed list of plain words/);
  assert.match(wrong('metrics.query', (o) => { o.paging = { codec: 'page', maxPages: 10, pageSize: 50, stableId: '/t', sizeParam: null }; }), /PAGING: a GraphQL document has no provider pages/);
  assert.doesNotMatch(broken(ZONE, (o) => { o.paging.sizeParam = null; }), /PAGING/, 'a route may have no size parameter');
  assert.match(wrong('metrics.query', (o) => { o.windowHours = 25; }), /WINDOW: a call has a window of at most 24 h/);
  const month = operation({ ...common, tool: 'usage.inspect', windowHours: 744, data: small, provider: { kind: 'local' }, uses: ['metrics.query/default'], atLeast: { development: 'S', preview: 'S', production: 'S' }, permissions: none, effect: 'read', projection: one, paging: null, budget: { ...budget, calls: 30 }, examples: pair(request('job', { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' } }), { ref }) });
  assert.deepEqual(problems(added([...operations, month])), [], 'a billing period, put together from smaller reads');
  assert.match(problems(added([...operations, { ...month, windowHours: 745 }])).join(), /SPEC: \/windowHours/);
  assert.match(wrong('state.schema', (o) => { o.permissions.candidates[0].group = 'D1 Write'; }), /PERMISSIONS: a query that only reads/);
  assert.match(wrong('state.schema', (o) => { o.budget.responseBytes = 0; }), /BUDGET: a call needs room/);
  assert.match(wrong('worker.upload', (o) => { o.permissions.candidates[0].group = 'Workers Scripts Read'; }), /PERMISSIONS: a group that only reads is not enough/);
  assert.match(wrong('worker.upload', (o) => { o.impacts = ['dns']; o.risk.development = 'H'; o.approval.development = 'human'; }), /EFFECT: worker.upload\/default, which it uses, also touches dns/);
  assert.match(wrong('job.get', (o) => { o.tool = 'state.sChema'; }), /DUPLICATE_OPERATION/);
  const upload2 = (tool: string) => operation({ ...common, tool, discriminator: 'view', variant: 'gone', data: small, provider: { kind: 'journal' }, permissions: none, effect: 'delete', projection: one, paging: null, budget: { ...budget, calls: 0 }, examples: pair(request('job', { view: 'gone' }), { ref }) });
  const beside = [...copy(), { schema: 'sceno.model.cloudflare.fragment/v1', domain: 'other', issue: 2, seed: false, extends: ['worker.inspect'], operations: [upload2('worker.inspect')] }];
  assert.match(problems(beside).join('\n'), /EFFECT: .* owns this tool and only reads, so another fragment cannot add a delete/);
  assert.match(wrong('state.schema', (o) => { o.budget.calls = 2; }), /RETRIES: the budget has fewer calls/);
  for (const transform of ['digest', 'time']) assert.match(wrong('state.schema', (o) => { o.projection.fields[0].transform = transform; }), /PROJECTION: ref cannot hold what/);
  assert.match(wrong('job.cancel', (o) => { o.scope.targets = ['plan']; }), /SCOPE: the journal holds jobs/);
  assert.match(wrong('state.schema', (o) => { o.provider.body = null; }), /BODY|EFFECT/);
  assert.match(wrong('state.inspect', (o) => { o.retries = { max: 2, on: ['TIMEOUT'] }; }), /RETRIES/);
});

test('hostile fragments and requests are refused, not crashed on, and not repeated', () => {
  const cyclic: any = copy(); find(cyclic, ZONE).examples[0].request.page = cyclic;
  const hostile: unknown[] = [null, 1, cyclic, [() => 'canary']];
  const change = (f: (o: any) => void) => { const c = copy(); f(find(c, ZONE)); hostile.push(c); };
  change((o) => { o.provider.query = { a: 'x' }; });
  change((o) => { o.provider.query = { a: null }; });
  change((o) => { o.examples[0].request = null; });
  change((o) => { o.examples[0].result.x = undefined; });
  change((o) => { o.examples = null; });
  change((o) => { o.discriminator = 'constructor'; });
  change((o) => { o.tool = 'canary sk-live-1'; });
  change((o) => { o['canary sk'] = 1; });
  change((o) => { o.provider = null; });
  change((o) => { o.outputSchema = { oneOf: 1 }; });
  change((o) => { o.permissions.evidence.readOn = '2099-19-39'; });
  change((o) => { o.source.sha256 = '0'.repeat(64); });
  for (const [i, f] of hostile.entries()) assert.throws(() => compileCatalog(f as any), (e: unknown) => e instanceof Refusal && !e.message.includes('canary'), `case ${i}`);

  let deep: unknown = 1;
  for (let i = 0; i < 20_000; i++) deep = [deep];
  for (const x of [deep, () => 'canary', { get a() { return 'canary'; } }]) assert.throws(() => resolveCall(catalog, 'inventory.list', { ...find(copy(), ZONE).examples[0].request, x }), (e: unknown) => e instanceof Refusal && e.code === 'INVALID' && !e.message.includes('canary'));
});

test('a result that fits two variants passes the schema that MCP shows', () => {
  const f = copy();
  for (const i of [0, 1]) find(f, ZONE).outputSchema.oneOf[i].properties.data.properties.items.maxItems = 50;
  const c = compileCatalog(f);
  assert.ok(validate(c.tools.find((t) => t.name === 'inventory.list')!.outputSchema, find(f, ZONE).examples[0].result).valid);
});

test('what a call names has to fit the call', () => {
  const settings = (change: (o: any) => void) => broken('worker.inspect/settings', change);
  for (const group of ['Super Administrator Read', 'All Accounts Full Access Read', 'All Zones Read']) assert.match(settings((o) => { o.permissions.candidates = [{ group, scope: 'account' }]; }), /PERMISSIONS: a group for everything/, group);
  assert.match(settings((o) => { o.permissions.candidates[0].scope = 'zone'; }), /PERMISSIONS: a call like this needs a group for the account/);
  const at = (path: string, params: object, query: object = {}) => settings((o) => { Object.assign(o.provider, { path, params: { account_id: 'account.id', ...params }, query }); });
  assert.match(at('/accounts/{account_id}/workers/scripts/stage-app/settings', {}), /FIXED_IDENTIFIER: the name of one resource/);
  for (const name of ['script_name', 'zone_id', 'bucket', 'id']) assert.match(at('/accounts/{account_id}/x', {}, { [name]: { fixed: 'stage-app' } }), /FIXED_IDENTIFIER/, name);
  assert.doesNotMatch(at('/accounts/{account_id}/ai/models/search', {}, { type: { fixed: 'text' } }), /FIXED_IDENTIFIER/);
  assert.match(at('/accounts/{account_id}/cfd_tunnel/{id}/token', { id: 'target.id' }), /FORBIDDEN_FIELD: this route answers with a secret/);
  assert.doesNotMatch(at('/accounts/{account_id}/workers/scripts/{id}/secrets', { id: 'target.name' }), /FORBIDDEN_FIELD/, 'their names, not their values');
});

test('a secret does not get out under another name', () => {
  const from = (pointer: string) => broken('worker.inspect/settings', (o) => { o.projection.fields[0].from = pointer; });
  for (const pointer of ['/token', '/secret_access_key', '/api_token', '/email', '/owner/email', '/raw', '/config/privateKey', '/jwt']) assert.match(from(pointer), /FORBIDDEN_FIELD: a provider field/, pointer);
  for (const pointer of ['/key', '/name', '/token_status', '/usage/token_count']) assert.doesNotMatch(from(pointer), /FORBIDDEN_FIELD/, pointer);
  const out = (name: string, schema: object) => broken(PLAN, (o) => { o.outputSchema.oneOf[0].properties.data.properties[name] = schema; });
  const word = { type: 'string', maxLength: 40, pattern: '^[a-z]+$' };
  for (const name of ['jwt', 'bearer', 'passphrase', 'privateKey', 'connectionString', 'targetAccountId', 'sourceZoneTag', 'signingKey']) assert.match(out(name, word), /FORBIDDEN_FIELD/, name);
  assert.match(out('note', { type: 'string', maxLength: 4096 }), /UNBOUNDED: a string needs a pattern/);
  for (const pattern of ['^.*$', '^[^x]*$', '^\\S+$', '^a\\W$']) assert.match(out('note', { ...word, pattern }), /PATTERN: say which characters/, pattern);
  for (const pattern of ['^[a-z.]+$', '^a\\.b$', '^[A-Z]$']) assert.doesNotMatch(out('note', { ...word, pattern }), /PATTERN: say which/, pattern);
});

test('evidence and reviews are of this repository and not from the future', async () => {
  const today = new Date().toISOString().slice(0, 10);
  for (const o of (await loadFragments()).flatMap((f) => f.operations)) for (const e of [o.source, o.permissions.evidence]) assert.ok(e === null || e.readOn <= today, operationId(o));
  const root = mkdtempSync(join(tmpdir(), 'reviews-')), dir = join(root, 'contracts/cloudflare/a/b');
  try {
    mkdirSync(dir, { recursive: true });
    const put = (reviewedIn: unknown) => { writeFileSync(join(dir, 'reviewed.v1.json'), JSON.stringify([{ ...reviewed[0], reviewedIn }])); return () => loadReviewed({ root }); };
    assert.doesNotThrow(put(PR));
    for (const bad of ['https://github.com/someone/else/pull/1', 'https://github.com/Scenographist/model/issues/1', undefined]) assert.throws(put(bad), /names no pull request of this repository/);
  } finally { rmSync(root, { recursive: true }); }
});

test('the entry for the broker loads no file', async () => {
  const [all, runtime] = await Promise.all([import('../../../../src/cloudflare/architecture/catalog/index.ts'), import('../../../../src/cloudflare/architecture/catalog/runtime.ts')]);
  assert.deepEqual(Object.keys(all).filter((k) => !(k in runtime)), ['fragmentFiles', 'loadFragments', 'loadReviewed', 'pair', 'request']);
});
