import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { compileCatalog, type Fragment, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { INVENTORY_FRAGMENT, overTransport, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { internalRead, listOperations, readGroups } from '../../../../src/cloudflare/inventory/graph/operations.ts';
import { ACCOUNT, uuid } from './support/fakes.ts';
import { STATE_FRAGMENT, STATE_READERS } from '../../../../src/cloudflare/inventory/state-map/index.ts';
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
  for (const [warnings, want] of [[['page-limit'], {}], [['more-not-shown', 'page-limit'], { incomplete: true }], [['page-loop'], { incomplete: true }], [['more-not-shown'], { incomplete: true }], [['provider-partial'], { partialErrors: 1 }], [['duplicates-removed'], {}]] as const) {
    assert.deepEqual(await setup({ status: 'partial', data: { items: [] }, warnings }).run(), { ok: true, result: [{ id: 'raw' }], requestId: uuid(1), next: null, ...want }, warnings[0]);
  }
  // The Worker list has no pages, so a page limit is about the agent's view of it. A list with pages did end early.
  assert.equal((await setup({ status: 'partial', data: { items: [] }, warnings: ['page-limit'] }).run('inventory.read-named/default', { prefix: 'a' }, { accountId: ACCOUNT, path: { bucket_name: 'b' } }) as { incomplete?: true }).incomplete, true);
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

/** Counts by state of the assigned resources that the provider was asked about on the real transport. */
async function counted(kind: 'worker' | 'd1', assigned: number, answer: (page: number) => { result: unknown; info?: object }) {
  const id = (n: number): string => (kind === 'd1' ? uuid(0x5000 + n) : `many-${n}`);
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, STATE_FRAGMENT], readers: { ...READERS, ...STATE_READERS }, resources: () => Array.from({ length: assigned }, (_, i) => ({ alias: `x${i}`, kind, account: 'main', providerId: id(i) })),
    intercept: (q: any) => {
      if (!q.operationId.startsWith(`inventory.read-${kind}/`)) return null;
      const { result, info = {} } = answer(Number(q.query?.page ?? 1));
      return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: true, errors: [], result, result_info: info }) };
    },
  } as Parameters<typeof integrated>[0]);
  const counts: Record<string, number> = {};
  let r: Result, cursor: string | undefined;
  do {
    r = await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    for (const i of (r.data as unknown as { items: { nameAlias: string; state: string }[] }).items) if (/^x\d/.test(i.nameAlias)) counts[i.state] = (counts[i.state] ?? 0) + 1;
    cursor = r.next;
  } while (cursor);
  return { counts, status: r.status, failed: w.failed, warnings: r.warnings };
}
const databases = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => ({ uuid: uuid(0x5000 + from + i), name: `n${from + i}` }));

test('a list whose totals do not fit what came proves no absence', { skip: missing }, async () => {
  const part = (page: number, all: number) => databases((page - 1) * 100, Math.min(all, page * 100));
  const honest = await counted('d1', 251, (page) => ({ result: part(page, 250), info: { page, per_page: 100, total_count: 250, total_pages: 3 } }));
  assert.deepEqual(honest.counts, { undeclared: 250, absent: 1 }, 'a whole list still shows what is missing');
  const cases: [string, number, Parameters<typeof counted>[2], number][] = [
    ['three of five', 5, () => ({ result: databases(0, 3), info: { page: 1, per_page: 100, total_count: 5, total_pages: 1 } }), 3],
    ['nothing of five', 5, () => ({ result: [], info: { page: 1, per_page: 100, total_count: 5, total_pages: 1 } }), 0],
    ['a last page that repeats the first', 200, (page) => ({ result: databases(0, 100), info: { page, per_page: 100, total_count: 200, total_pages: 2 } }), 100],
    ['a list that moved while it was read', 200, (page) => ({ result: page === 1 ? databases(0, 100) : databases(50, 150), info: { page, per_page: 100, total_count: 200, total_pages: 2 } }), 150],
    ['a total that is too small', 150, (page) => ({ result: part(page, 150), info: { page, per_page: 100, total_count: 1, total_pages: 1 } }), 100],
  ];
  for (const [what, assigned, answer, seen] of cases) {
    const { counts } = await counted('d1', assigned, answer);
    assert.deepEqual([counts['absent'] ?? 0, counts['undeclared'] ?? 0, counts['unknown'] ?? 0], [0, seen, assigned - seen], what);
  }
  const gap = await counted('d1', 300, (page) => ({ result: page === 2 ? [] : part(page, 300), info: { page, per_page: 100, total_count: 300, total_pages: 3 } }));
  assert.deepEqual(gap.counts, { undeclared: 200, unknown: 100 }, 'an empty page in the middle is no end');
});

test('a list without pages is whole, also with more than 100 and more than 1,000 items', { skip: missing }, async (t) => {
  const listed = (n: number) => () => ({ result: Array.from({ length: n }, (_, i) => ({ id: `many-${i}`, etag: `e${i}` })) });
  for (const [assigned, there] of [[101, 100], [102, 101], [1_000, 999], [1_002, 1_001]] as const) {
    const start = performance.now();
    const { counts, status, ...rest } = await counted('worker', assigned, listed(there));
    assert.deepEqual([status, counts], ['ok', { undeclared: there, absent: assigned - there }], JSON.stringify([there, rest]));
    t.diagnostic(`${there} Workers on the real transport: ${Math.round(performance.now() - start)} ms`);
  }
});
