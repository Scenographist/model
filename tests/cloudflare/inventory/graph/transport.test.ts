import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { compileCatalog, type Fragment, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { INVENTORY_FRAGMENT, overTransport, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { internalRead, listOperations, readGroups } from '../../../../src/cloudflare/inventory/graph/operations.ts';
import { ACCOUNT, uuid } from './support/fakes.ts';
import { integrated, missing } from './support/integrated.ts';

const NAMED = internalRead({
  tool: 'inventory.read-named', description: 'For a test.', path: '/accounts/{account_id}/r2/buckets/{bucket_name}/objects', params: { account_id: 'account.id', bucket_name: 'parent.name' }, query: { prefix: { from: 'target.name' } },
  scope: { boundary: 'account', targets: ['r2'] }, permissions: readGroups('account', ['Workers R2 Storage Read']), codec: 'cursor', stableId: '/key', rateClass: 'r2-read',
});
const BUCKETS = listOperations({ kind: 'r2', plural: 'buckets', path: '/accounts/{account_id}/r2/buckets', permissions: readGroups('account', ['Workers R2 Storage Read']), rateClass: 'r2-read', codec: 'single', uses: [NAMED] });
const catalog = compileCatalog([{ ...INVENTORY_FRAGMENT, operations: [...INVENTORY_FRAGMENT.operations, NAMED, ...BUCKETS.all] } as Fragment], { ungated: true });
const SCOPE = { accountId: ACCOUNT, path: {} };
const PAGE = { success: true, result: [{ id: 'raw' }] };

/** A bounded transport that says what the test wants, after it has sent `bodies` through the wire. */
function setup(outcome: Partial<Result>, bodies: readonly (string | object)[] = [PAGE], status = 200, type = 'application/json') {
  const seen: string[] = [];
  const asked: { operation: string; scope: { values: Readonly<Record<string, string>> }; input: JsonObject }[] = [];
  let sent = 0;
  let n = 0;
  const port = overTransport<string, { readonly requestId: string }>({
    catalog, content: ['inventory.read-named/default'], newRequestId: () => uuid(++n), asker: () => ({ tenant: 'stage', subject: 'agent-1', environment: 'preview', credentialRef: 'read', credentialGeneration: 1, policyRevision: 'policy-1' }),
    wire: { send: async () => { const b = bodies[sent++]!; return { status, headers: { 'content-type': type }, body: typeof b === 'string' ? b : JSON.stringify(b) }; } },
    bounded: (wire) => ({
      request: async (operation, scope, input) => {
        asked.push({ operation, scope, input });
        for (const _ of bodies) seen.push((await wire.send('request', { requestId: input['requestId'] as string })).body);
        return { v: 1, requestId: input['requestId'], status: 'ok', evidenceRefs: [], observedAt: '', warnings: [], auditId: 'ref_a', ...outcome } as unknown as Result;
      },
    }),
  });
  const run = (operation = 'inventory.read-worker/default', params: Parameters<typeof port.request>[2] = {}, scope: Parameters<typeof port.request>[1] = SCOPE, next?: string) => port.request(operation, scope, params, new AbortController().signal, next);
  return { run, asked, seen };
}

test('a reader gets the last answer that the provider gave, not the projection', async () => {
  const { run } = setup({ data: { items: [] } }, [{ success: true, result: [] }, PAGE]);
  assert.deepEqual(await run(), { ok: true, result: [{ id: 'raw' }], requestId: uuid(1), next: null });
});

test('what the call needs comes from the assigned resource', async () => {
  const { run, asked } = setup({ data: { items: [] }, next: 'cur_more' });
  const r = await run('inventory.read-named/default', { prefix: 'media/', pageSize: 100 }, { accountId: ACCOUNT, zoneId: 'z', path: { bucket_name: 'app-media', other: 'ignored' } }, 'cur_now');
  assert.deepEqual(asked[0]!.scope.values, { 'account.id': ACCOUNT, 'zone.id': 'z', 'parent.name': 'app-media', 'target.name': 'media/' });
  assert.deepEqual(asked[0]!.input['page'], { limit: 100, cursor: 'cur_now' });
  assert.ok(r.ok && r.next === 'cur_more');
});

test('one answer that holds everything is not read again', async () => {
  const r = await setup({ data: { items: [] }, next: 'cur_more' }).run('inventory.read-worker/default');
  assert.ok(r.ok && r.next === null);
});

test('a list that ended early, and an answer with errors, do not look whole', async () => {
  for (const [warnings, want] of [[['page-limit'], { incomplete: true }], [['page-loop'], { incomplete: true }], [['more-not-shown'], { incomplete: true }], [['provider-partial'], { partialErrors: 1 }], [['duplicates-removed'], {}]] as const) {
    assert.deepEqual(await setup({ status: 'partial', data: { items: [] }, warnings }).run(), { ok: true, result: [{ id: 'raw' }], requestId: uuid(1), next: null, ...want }, warnings[0]);
  }
});

test('failures keep their code, and only a 404 means that nothing is there', async () => {
  const failed = (code: string) => ({ status: 'failed', data: undefined, error: { code, retryable: false } }) as unknown as Partial<Result>;
  for (const [code, status, want] of [['THROTTLED', 429, 'THROTTLED'], ['DENIED', 403, 'DENIED'], ['DENIED', 404, 'NOT_FOUND'], ['STALE', 404, 'STALE']] as const) assert.deepEqual(await setup(failed(code), ['{}'], status).run(), { ok: false, code: want, requestId: uuid(1) });
  // Refused before anything was sent: an old answer must not turn up here.
  assert.deepEqual(await setup(failed('DENIED'), []).run(), { ok: false, code: 'NOT_SENT', requestId: uuid(1) });
  assert.deepEqual(await setup({ data: { items: [] } }, []).run(), { ok: false, code: 'PROVIDER', requestId: uuid(1) });
});

test('content reaches its reader as bytes, and the bounded transport sees only its type', async () => {
  const of = (body: string, type = 'text/javascript') => setup({ data: {} }, [body], 200, type);
  const s = of('export default 1;');
  assert.deepEqual(await s.run('inventory.read-named/default'), { ok: true, result: { contentType: 'text/javascript', body: new Uint8Array(Buffer.from('export default 1;')) }, requestId: uuid(1), next: null });
  assert.deepEqual(s.seen, ['{"success":true,"result":{"contentType":"text/javascript"}}']);
  // A byte was lost on the way, or the answer is over the limit, or this operation does not give content.
  assert.deepEqual(await of('\ufffdasm').run('inventory.read-named/default'), { ok: false, code: 'PROVIDER', requestId: uuid(1) });
  const large = of('x'.repeat(2_000_000));
  await large.run('inventory.read-named/default').catch(() => {});
  assert.equal(large.seen[0]!.length, 2_000_000);
  const other = of('export default 1;');
  await other.run('inventory.read-worker/default').catch(() => {});
  assert.deepEqual(other.seen, ['export default 1;']);
});

test('what is not a read of the provider cannot pass', async () => {
  const { run, asked } = setup({ data: {} });
  for (const o of ['nothing.here/default', 'worker.delete/default']) assert.deepEqual(await run(o), { ok: false, code: 'INVALID', requestId: null });
  assert.equal(asked.length, 0);
});

test('on the real transport and the simulator, each list finds what is assigned and shows nothing else', { skip: missing }, async () => {
  const { inventory, ask, calls, ref } = await integrated({ fragments: [INVENTORY_FRAGMENT], readers: READERS });
  const items: JsonObject[] = [];
  for (const kind of ['account', 'zone', 'worker']) {
    const r = await ask(inventory, 'inventory.list', { target: inventory.projectRef(), kind });
    assert.deepEqual([r.status, r.warnings], ['ok', []], kind);
    items.push(...(r.data as unknown as { items: JsonObject[] }).items);
    assert.doesNotMatch(JSON.stringify(r), /CANARY|borealis|Studio/);
  }
  assert.deepEqual(items.map((i) => [i['ref'], i['state'], i['freshness']]), [[ref('main'), 'matched', 'current'], [ref('site'), 'matched', 'current'], [ref('api'), 'undeclared', 'current']]);
  assert.deepEqual(calls(), ['inventory.read-account/default', 'inventory.read-zone/default', 'inventory.read-worker/default']);
});
