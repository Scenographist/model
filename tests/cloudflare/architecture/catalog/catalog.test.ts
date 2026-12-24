import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { catalogFiles, checkResult, compileCatalog, diffOperations, type Fragment, isCatalog, loadFragments, operationId, type OperationSpec, resolveCall, unreviewed } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { staleFiles } from '../../../../src/cloudflare/architecture/catalog/generate.ts';

const seeds = await loadFragments();
const copy = (): any[] => structuredClone(seeds) as any[];
const catalog = compileCatalog(seeds);
const find = (fragments: any[], id: string): any => fragments.flatMap((f) => f.operations).find((o: OperationSpec) => operationId(o) === id);
const problems = (fragments: unknown, options = {}): readonly string[] => {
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
  assert.ok(catalog.operations.every((o) => Object.values(o).every((v) => v !== undefined)));
});

test('the order of fragments, operations and keys does not change a byte', () => {
  const reversed = (v: any): any => (Array.isArray(v) || v === null || typeof v !== 'object' ? v : Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])));
  const other = compileCatalog(copy().reverse().map((f) => ({ ...reversed(f), operations: [...f.operations].reverse().map(reversed) })));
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
  assert.match(broken(ZONE, (o) => { o.provider.query['account.id'] = { from: 'request.accountId' }; }), /QUERY_PARAMETERS/);
  assert.match(broken(ZONE, (o) => { o.provider.query.per_page = { fixed: '50' }; }), /QUERY_PARAMETERS/);
  assert.match(broken('worker.inspect/settings', (o) => { o.provider.params.account_id = 'target.id'; }), /account_id must come from account.id/);
  assert.match(broken('worker.inspect/settings', (o) => { delete o.provider.params.script_name; }), /PATH_PARAMETERS/);
  for (const name of ['url', 'path', 'sql', 'accountId', 'headers', 'apiToken', 'approved', 'args']) {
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
  assert.match(broken(PLAN, (o) => { o.inputSchema.properties.requestId = { type: 'string', maxLength: 9 }; }), /BASE_FIELDS: requestId/);
  assert.match(broken(PLAN, (o) => { o.inputSchema.required = ['action']; }), /BASE_FIELDS/);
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
  const write = (o: any) => { o.effect = 'write'; o.provider.method = 'POST'; };
  assert.match(broken('worker.inspect/settings', write), /development is R and cannot be below D[\s\S]*preview is R and cannot be below H/);
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.impacts = ['route']; }), /development is R and cannot be below H/);
  assert.match(broken('worker.inspect/settings', (o) => { write(o); o.provider.method = 'DELETE'; }), /development is R and cannot be below X/);
  assert.match(broken('worker.inspect/settings', (o) => { o.effect = 'write'; }), /a GET cannot be a write/);
  assert.match(broken(ZONE, (o) => { o.risk.production = 'H'; }), /APPROVAL: production needs human/);
});

test('a write has no retry, no pages and a declared unknown outcome', () => {
  const out = broken('worker.inspect/versions', (o) => { o.effect = 'write'; o.provider.method = 'POST'; });
  for (const code of ['RETRIES', 'PAGING', 'IDEMPOTENCY', 'ERRORS: also needs UNKNOWN']) assert.match(out, new RegExp(code));
});

test('an operation is at least as risky as what it uses, and falls with it', () => {
  const composite = (f: any[]) => { const o = find(f, PLAN); o.uses = [ZONE]; o.effect = 'read'; o.idempotency = 'safe-read'; o.budget.calls = 1; return o; };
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
  assert.match(broken(ZONE, (o) => { o.examples[0].result.data.items[0].nameAlias = '0123456789abcdef0123456789abcdef'; }), /looks real/);
});

test('a changed response blocks the operation until exactly that change is reviewed', () => {
  const f = copy();
  const o = find(f, 'worker.inspect/settings');
  o.outputSchema.oneOf[0].properties.data.properties.compatibilityDate = { type: 'integer', minimum: 0, maximum: 9 };
  o.outputSchema.oneOf[1].properties.data.properties.compatibilityDate = { type: 'integer', minimum: 0, maximum: 9 };
  delete o.examples[0].result.data.compatibilityDate;
  const baseline = catalog.operations;
  const blocked = compileCatalog(f, { baseline });
  assert.deepEqual(blocked.unavailable, [{ operation: 'worker.inspect/settings', reason: 'needs-review' }]);
  assert.throws(() => resolveCall(blocked, 'worker.inspect', o.examples[0].request), /INVALID/);

  const diff = diffOperations(baseline, blocked.operations);
  assert.equal(diff.compatible, false);
  const [change] = diff.changes;
  assert.deepEqual(change!.fields, ['examples', 'outputSchema']);
  const review = { operation: change!.operation, before: change!.before, after: change!.after, reviewedBy: 'reviewer-1' };
  assert.deepEqual(compileCatalog(f, { baseline, reviews: [review] }).unavailable, []);
  o.provider.path = '/accounts/{account_id}/workers/scripts/{script_name}/other';
  assert.equal(compileCatalog(f, { baseline, reviews: [review] }).unavailable.length, 1, 'the review was for something else');
});

test('the diff says what changed, and is the same for the same input', () => {
  const f = copy();
  find(f, ZONE).description = 'List the zones of this project.';
  const wording = diffOperations(catalog.operations, compileCatalog(f).operations);
  assert.equal(wording.compatible, true);
  assert.deepEqual(wording.changes[0]!.pointers, ['/description']);
  assert.equal(diffOperations(catalog.operations, catalog.operations).changes.length, 0);

  const fewer = copy(); fewer.forEach((x) => { x.operations = x.operations.filter((o: OperationSpec) => operationId(o) !== ZONE); });
  const now = compileCatalog(fewer.filter((x) => x.operations.length)).operations;
  assert.deepEqual(unreviewed(diffOperations(catalog.operations, now), []), [ZONE], 'removal');
  assert.deepEqual(unreviewed(diffOperations(now, catalog.operations), []), [ZONE], 'addition');
  assert.equal(canonicalJson(diffOperations([...now].reverse(), catalog.operations)), canonicalJson(diffOperations(now, [...catalog.operations].reverse())));
});

test('a risk below the reviewed one is refused, and a review does not help', () => {
  const raised = structuredClone(catalog.operations) as any[];
  const o = raised.find((x) => operationId(x) === ZONE);
  o.risk.production = 'S'; o.approval.production = 'sensitive-grant';
  const [change] = diffOperations(raised, catalog.operations).changes;
  assert.equal(change!.riskLowered, true);
  assert.throws(() => compileCatalog(seeds, { baseline: raised, reviews: [{ operation: ZONE, before: change!.before, after: change!.after, reviewedBy: 'x' }] }), /RISK_DOWNGRADE/);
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
