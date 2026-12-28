import assert from 'node:assert/strict';
import test from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, type ResourceKind, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { createInventory, INVENTORY_FRAGMENT, READERS, type TransportResult, underIdentity } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { ACCOUNT, ALL_READS, counter, hex, page, REF_KEY, REQUEST_ID, ZONE } from './support/fakes.ts';
import { integrated, missingIdentity } from './support/integrated.ts';

const FRAGMENTS = [INVENTORY_FRAGMENT];
const catalog = compileCatalog([...FRAGMENTS, WORKER_FRAGMENT], { ungated: true });
type Outcome = 'deny' | 'read' | 'needsGrant' | 'approved';

/** Small stand-ins for the authority, the engine and the ledger. */
function setup() {
  const clock = new ManualClock();
  const identity = { subject: 'agent:one', project: 'stage', environment: 'preview' as const, policyRevision: 'policy-1', expiresAt: new Date(clock.now() + 3_600_000).toISOString() };
  const state = { epoch: 'one', live: true, outcome: 'read' as Outcome, recorded: true, ids: new Map([['account main', ACCOUNT], ['zone site', ZONE], ['worker api', 'app-preview'], ['worker jobs', 'jobs-preview']]) };
  const refuse = (): never => { throw new Refusal('NOT_ASSIGNED', 'no'); };
  const check = (): void => { if (!state.live) refuse(); };
  const handles = new Map<string, { kind: ResourceKind; alias: string }>();
  const resolve = (_: unknown, { kind, alias }: { kind: ResourceKind; alias: string }) => { check(); if (kind !== 'project' && !state.ids.has(`${kind} ${alias}`)) refuse(); const ref = `ref_handle-of-${kind}-${alias}`; handles.set(ref, { kind, alias }); return { ref }; };
  const leases: string[] = [];
  const records: string[] = [];
  const requests: string[] = [];
  let answer = (operation: string): TransportResult => page(operation.includes('worker') ? [{ id: 'app-preview' }, { id: 'jobs-preview' }, { id: 'app-production' }] : { id: ACCOUNT });
  const guard = underIdentity<typeof identity>({
    catalog, clock, identity, stated: { api: { declaredAs: 'app' } },
    authority: {
      assertSession: (s) => { assert.equal(s, identity, 'the very object'); check(); return { epoch: state.epoch, profileVersion: 1 }; },
      profile: () => ({
        expiresAt: identity.expiresAt, accountAliases: [{ alias: 'main' }], zoneAllowlist: [{ alias: 'site', accountAlias: 'main' }],
        resources: [{ kind: 'worker', alias: 'api', parentAlias: 'main' }, { kind: 'worker', alias: 'jobs', parentAlias: 'main' }],
        allowedOps: [{ operation: 'inventory.list', variant: 'worker', maxRisk: 'R' }, { operation: 'inventory.list', variant: 'account', maxRisk: 'L' }, { operation: 'inventory.get', variant: 'default', maxRisk: 'X' }],
      }),
      grants: () => ({ verified: ['main', 'site'].flatMap((scopeAlias) => ALL_READS.map((permissionGroup) => ({ slot: scopeAlias === 'main' ? 'read' : 'production', permissionGroup, scopeAlias }))) }),
      resolve, ownershipCheckScope: (_, q) => { check(); const id = state.ids.get(`${q.kind} ${q.alias}`) ?? refuse(); return { id, accountId: ACCOUNT }; },
    },
    engine: { authorize: () => ({ outcome: state.outcome }) },
    audited: {
      async run(_, action, effect) {
        const target = handles.get(action.target);
        const end = (status: string, code: string | null, value: any = null) => { records.push(`${action.operation} ${target?.alias ?? '-'} ${code ?? status}`); return { status, code, value, auditId: state.recorded ? `ref_record-${String(records.length).padStart(24, '0')}` : null }; };
        if (!target) return end('denied', 'TARGET_NOT_AVAILABLE');
        if (!state.live) return end('denied', 'SESSION_NOT_LIVE');
        if (state.outcome === 'deny') return end('denied', 'ROLE');
        if (state.outcome === 'needsGrant') return end('denied', 'APPROVAL_REQUIRED');
        try {
          const { value } = await effect({ target: { ref: action.target, ...target }, lease: async (group, ref) => { leases.push(`${group} ${ref}`); return { use: async (fn) => fn('material') }; } });
          return end('ok', null, value);
        } catch { return end('failed', 'READ_FAILED'); }
      },
    },
  });
  const inventory = createInventory({
    ...guard.ports, clock, catalog, declaration: null, readers: READERS, refKey: REF_KEY, random: counter(),
    transport: { request: async (operation) => { requests.push(operation); assert.ok(await guard.lease(operation)); return answer(operation); } },
  });
  const list = (kind = 'worker', more: object = {}): Promise<Result> => guard.call(inventory, inventory, 'inventory.list', { v: 1, requestId: REQUEST_ID, target: inventory.projectRef(), kind, ...more });
  return { state, guard, inventory, list, leases, records, requests, clock, answers: (f: typeof answer) => { answer = f; } };
}

test('the scope is what the profile lists, under ids that the authority confirms', async () => {
  const s = setup();
  const scope = s.guard.ports.scopes.current(s.guard.ports.session)!;
  assert.deepEqual([scope.accounts, scope.zones], [[{ alias: 'main', accountId: ACCOUNT, grants: [...ALL_READS].sort() }], [{ alias: 'site', zoneId: ZONE, account: 'main', grants: [] }]], 'a grant for writing is not one for reading');
  assert.deepEqual(scope.resources, [{ alias: 'api', kind: 'worker', providerId: 'app-preview', account: 'main', declaredAs: 'app' }, { alias: 'jobs', kind: 'worker', providerId: 'jobs-preview', account: 'main' }]);
  assert.deepEqual(scope.allowedOps, ['inventory.get/default', 'inventory.list/worker', 'inventory.read-account/default', 'inventory.read-worker/default', 'inventory.read-zone/default', 'inventory.zone/default'], 'no list of accounts, which is above its ceiling');

  const r = await s.list();
  assert.deepEqual([r.status, (r.data as { items: { nameAlias: string }[] }).items.map((i) => i.nameAlias), r.auditId, s.records], ['ok', ['api', 'jobs'], 'ref_record-000000000000000000000001', ['inventory.list/worker stage ok']]);
  assert.deepEqual([...new Set(s.leases)], ['Workers Metadata Read-Only ref_handle-of-account-main']);
  // A name whose identity is not confirmed is left out, and the broker can tell.
  s.state.ids.delete('worker jobs');
  assert.deepEqual([(await s.list()).status, s.guard.ports.scopes.current(s.guard.ports.session)!.resources.map((x) => x.alias), s.guard.withheld()], ['ok', ['api'], ['jobs']]);
});

test('without a running action nothing is read, and an action covers only what it registered', async () => {
  const s = setup();
  const direct = s.inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.projectRef(), kind: 'worker' });
  await assert.rejects(direct, { code: 'AUDIT_UNAVAILABLE' });
  assert.deepEqual([await s.guard.lease('inventory.read-worker/default'), s.requests], [null, []]);
  let inside: unknown[] = [];
  s.answers(() => page([]));
  await s.guard.call(s.inventory, { call: async (...a) => { inside = [await s.guard.lease('inventory.read-zone/default'), s.guard.ports.policy.authorize(s.guard.ports.session, '', { operationId: 'inventory.read-zone/default', risk: 'R' }, s.clock)]; return s.inventory.call(...a); } },
    'inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.projectRef(), kind: 'worker' });
  assert.deepEqual(inside, [null, 'deny']);
});

test('the credential is asked for the target, or for the zone when the target is not in it', async () => {
  const s = setup();
  const inspect = async (zone?: string) => {
    s.leases.length = 0;
    const target = s.inventory.session.refOf([...s.inventory.graph().nodes.values()].find((n) => n.alias === 'api')!.key);
    await s.guard.call(s.inventory, { call: async () => { await s.guard.lease(zone === undefined ? 'worker.read-settings/default' : 'worker.read-routes/default', zone); throw new Error('seen enough'); } }, 'worker.inspect', { v: 1, requestId: REQUEST_ID, target, view: zone === undefined ? 'settings' : 'routes' }).catch(() => null);
    return s.leases.map((l) => l.split(' ').at(-1));
  };
  assert.deepEqual([await inspect(), await inspect(ZONE), await inspect(hex(0xbad))], [['ref_handle-of-worker-api'], ['ref_handle-of-zone-site'], []]);
});

test('a refusal says no more than it must, and leaves a record', async () => {
  const s = setup();
  const say = async (r: Promise<Result>) => { const x = await r; return [x.status, x.error?.code, x.warnings, x.data]; };
  assert.deepEqual(await say(s.list('worker', { target: `ref_${'f'.repeat(40)}` })), ['denied', 'DENIED', [], undefined]);
  s.state.outcome = 'deny';
  assert.deepEqual(await say(s.list()), ['denied', 'DENIED', [], undefined]);
  s.state.outcome = 'needsGrant';
  assert.deepEqual(await say(s.list()), ['denied', 'DENIED', ['approval-required'], undefined]);
  s.state.outcome = 'read';
  await assert.rejects(s.list('worker', { accountId: hex(1) }), { code: 'INVALID' });
  assert.deepEqual([s.records, s.requests], [['inventory.list/worker - TARGET_NOT_AVAILABLE', 'inventory.list/worker stage ROLE', 'inventory.list/worker stage APPROVAL_REQUIRED', 'unresolved - TARGET_NOT_AVAILABLE'], []]);
  // No answer is no success in the record either.
  const input = { v: 1, requestId: REQUEST_ID, target: s.inventory.projectRef(), kind: 'worker' };
  assert.deepEqual([await say(s.guard.call(s.inventory, s.inventory, 'inventory.list', input, AbortSignal.abort())), s.records.at(-1)], [['unavailable', 'UNAVAILABLE', ['cancelled'], undefined], 'inventory.list/worker stage READ_FAILED']);
  s.state.recorded = false;
  await assert.rejects(s.list(), { code: 'AUDIT_UNAVAILABLE' });
});

test('what ends during a call ends the call', async () => {
  // The session goes, the thing behind a name changes, or policy says stop.
  for (const [end, want] of [
    [(s: ReturnType<typeof setup>) => { s.state.live = false; }, ['denied', 'DENIED']],
    [(s: ReturnType<typeof setup>) => { s.state.epoch = 'two'; s.state.ids.set('worker api', 'app-other'); }, ['denied', 'DENIED']],
  ] as const) {
    const s = setup();
    s.answers(() => { end(s); return page([{ id: 'app-preview' }]); });
    const r = await s.list();
    assert.deepEqual([[r.status, r.error?.code], r.data], [want, undefined]);
  }
  const s = setup();
  const ports = s.guard.ports;
  const seen: string[] = [];
  const ask = () => seen.push(ports.policy.authorize(ports.session, '', { operationId: 'inventory.read-worker/default', risk: 'R' }, s.clock));
  await s.guard.call(s.inventory, { call: async (...a) => { ask(); s.state.outcome = 'deny'; ask(); return s.inventory.call(...a); } }, 'inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.projectRef(), kind: 'worker' });
  assert.deepEqual([seen, s.requests], [['read', 'deny'], []], 'a stop counts between two reads');
});

test('on the real profile, policy and ledger, a list is one action and one record', { skip: missingIdentity }, async () => {
  const w = await integrated({ fragments: FRAGMENTS, readers: READERS, identity: {} });
  for (const kind of ['account', 'zone', 'worker']) {
    const r = await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind });
    assert.deepEqual([r.status, r.warnings, (r.data as { items: { state: string }[] }).items.length], ['ok', [], 1], kind);
    assert.equal(r.auditId, w.ledger.records.at(-1).auditId);
  }
  assert.deepEqual([...new Set(w.ledger.records.map((r: { operation: string }) => r.operation))], ['inventory.list/account', 'inventory.list/zone', 'inventory.list/worker']);
  const before = w.calls().length;
  w.policy.stop = true;
  w.clock.advance(10 * 60_000);
  const stopped = await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind: 'worker' });
  assert.deepEqual([stopped.status, stopped.error?.code, stopped.data, w.calls().length], ['denied', 'DENIED', undefined, before]);
});
