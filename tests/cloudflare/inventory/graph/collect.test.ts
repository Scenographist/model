import assert from 'node:assert/strict';
import test from 'node:test';
import { collect, type Reading, SKIP } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { WORKERS, ZONE_CHECK, ZONES } from '../../../../src/cloudflare/inventory/graph/operations.ts';
import { ACCOUNT, failure, hex, page, scopeOf, world, ZONE } from './support/fakes.ts';

interface Item { readonly id: string; readonly v?: number }
const CANARY = 'canary-7f3a-do-not-show';
const zones = (more: Partial<Reading<Item>> = {}): Reading<Item> => ({
  operation: ZONES.read, place: { account: 'main' }, items: (r) => (Array.isArray(r) ? r : null), identity: (i) => i.id,
  project: (i) => { const x = i as { id?: unknown; v?: number; foreign?: boolean }; return x.foreign ? SKIP : typeof x.id === 'string' ? { id: x.id, ...(x.v === undefined ? {} : { v: x.v }) } : null; }, ...more,
});
const ids = (n: number, from = 0): Item[] => Array.from({ length: n }, (_, i) => ({ id: `z${from + i}` }));

test('a permitted read sends only resolved values, and records intent before the call', async () => {
  const w = world();
  w.answer = () => { assert.deepEqual(w.audit.map((e) => e.phase), ['intent']); return page(ids(2)); };
  const { items, coverage } = await collect(w.ports, zones());
  assert.deepEqual([items.length, coverage.state, coverage.calls], [2, 'complete', 1]);
  assert.deepEqual(w.attempts, [{ operation: 'inventory.read-zone/default', scope: { accountId: ACCOUNT, path: {} }, params: { pageSize: 50 }, next: undefined }]);
  assert.deepEqual(w.audit.map((e) => [e.phase, e.outcome, e.calls]), [['intent', 'permitted', 0], ['result', 'complete', 1]]);
  assert.ok(!JSON.stringify(w.audit).includes(ACCOUNT), 'the audit record holds a digest, not the identity');
});

test('every refused read makes no call at all', async () => {
  const accounts = scopeOf().accounts;
  const cases: [string, ReturnType<typeof world>, Reading<Item>, string, string][] = [
    ['not enabled', world(scopeOf({ allowedOps: [] })), zones(), 'disabled', 'NOT_ENABLED'],
    ['operation disabled in the catalogue', world(), zones({ operation: { ...ZONES.read, feature: { state: 'disabled', reason: 'Off.' } } }), 'disabled', 'NOT_ENABLED'],
    ['no permission evidence', world(), zones({ operation: { ...ZONES.read, permissions: { ...ZONES.read.permissions, evidence: null } } }), 'inaccessible', 'PERMISSION_UNDECLARED'],
    ['another kind of token', world(), zones({ operation: { ...ZONES.read, permissions: { ...ZONES.read.permissions, auth: 'user-token' } } }), 'inaccessible', 'PERMISSION_UNDECLARED'],
    ['no candidate group', world(), zones({ operation: { ...ZONES.read, permissions: { ...ZONES.read.permissions, candidates: [] } } }), 'inaccessible', 'PERMISSION_UNDECLARED'],
    ['grant missing', world(scopeOf({ accounts: [{ ...accounts[0]!, grants: ['Billing Read'] }] })), zones(), 'inaccessible', 'GRANT_MISSING'],
    ['a zone grant does not serve an account read', world(scopeOf({ accounts: [{ ...accounts[0]!, grants: [] }] })), zones(), 'inaccessible', 'GRANT_MISSING'],
    ['policy says no', Object.assign(world(), { decision: () => 'deny' as const }), zones(), 'inaccessible', 'POLICY_DENIED'],
    ['policy wants a grant', Object.assign(world(), { decision: () => 'needsGrant' as const }), zones(), 'inaccessible', 'GRANT_REQUIRED'],
    ['a plain read decision for a sensitive read', Object.assign(world(), { decision: () => 'read' as const }), zones({ operation: { ...ZONES.read, risk: { development: 'S', preview: 'S', production: 'S' } } }), 'inaccessible', 'GRANT_REQUIRED'],
    ['a risk that is no read', Object.assign(world(), { decision: () => 'approved' as const }), zones({ operation: { ...ZONES.read, risk: { development: 'H', preview: 'H', production: 'H' } } }), 'inaccessible', 'POLICY_DENIED'],
    ['an account that is not assigned', world(), zones({ place: { account: 'other' } }), 'inaccessible', 'POLICY_DENIED'],
    ['a zone read without a zone', world(), zones({ operation: ZONE_CHECK }), 'inaccessible', 'POLICY_DENIED'],
    ['a zone that is not assigned', world(), zones({ operation: ZONE_CHECK, place: { account: 'main', zone: 'other' } }), 'inaccessible', 'POLICY_DENIED'],
    ['no scope', Object.assign(world(), { scope: null }), zones(), 'inaccessible', 'POLICY_DENIED'],
    ['an expired scope', world(scopeOf({ expiresAt: 0 })), zones(), 'inaccessible', 'POLICY_DENIED'],
    ['an expired session', world(scopeOf(), { expiresAt: 0 }), zones(), 'inaccessible', 'POLICY_DENIED'],
    ['a scope for another project', world(scopeOf(), { project: 'other' }), zones(), 'inaccessible', 'POLICY_DENIED'],
    ['a scope for another environment', world(scopeOf(), { environment: 'production' }), zones(), 'inaccessible', 'POLICY_DENIED'],
  ];
  for (const [what, w, reading, state, reason] of cases) {
    const { items, coverage } = await collect(w.ports, reading);
    assert.deepEqual([coverage.state, coverage.reasons, coverage.calls, items.length], [state, [reason], 0, 0], what);
    assert.equal(w.attempts.length, 0, what);
    assert.deepEqual(w.audit.map((e) => e.phase), ['denied'], what);
  }
});

test('a sensitive read runs with its own approval', async () => {
  const w = Object.assign(world(), { decision: () => 'approved' as const });
  const { coverage } = await collect(w.ports, zones({ operation: { ...ZONES.read, risk: { development: 'S', preview: 'S', production: 'S' } } }));
  assert.equal(coverage.state, 'complete');
});

test('without an audit record nothing is sent', async () => {
  const w = world();
  w.auditWorks = false;
  await assert.rejects(collect(w.ports, zones()), /AUDIT_UNAVAILABLE/);
  assert.equal(w.attempts.length, 0);
});

test('pages: a repeat is dropped, an empty page continues, a loop and the tenth page stop', async () => {
  const run = async (answer: ReturnType<typeof world>['answer']) => { const w = world(); w.answer = answer; const r = await collect(w.ports, zones()); return [r.items.length, r.coverage.state, r.coverage.reasons.join(), w.attempts.length]; };
  assert.deepEqual(await run(({ next }) => (next ? page(ids(3, 2)) : page(ids(3), 'b'))), [5, 'complete', '', 2]);
  assert.deepEqual(await run(({ next }) => (next ? page(ids(1)) : page([], 'b'))), [1, 'complete', '', 2]);
  assert.deepEqual(await run(({ next }) => page(ids(1, next ? 1 : 0), 'same')), [2, 'partial', 'LISTING_INCOMPLETE', 2]);
  let n = 0;
  assert.deepEqual(await run(() => page(ids(1, n), `p${n++}`)), [10, 'partial', 'LISTING_INCOMPLETE', 10]);
  n = 0;
  assert.deepEqual(await run(() => page(ids(1, n), ++n === 10 ? null : `p${n}`)), [10, 'complete', '', 10], 'exactly ten pages are all of them');
  const w = world();
  w.answer = () => page(ids(1, n), `p${n++}`);
  assert.deepEqual([(await collect(w.ports, { ...zones(), maxPages: 3 })).coverage.state, w.attempts.length], ['partial', 3], 'reads that share one job get fewer');
});

test('an operation without pages that offers more is incomplete, and is not followed', async () => {
  const w = world();
  w.answer = () => page(ids(1), 'more');
  const { coverage } = await collect(w.ports, zones({ operation: WORKERS.read }));
  assert.deepEqual([coverage.state, w.attempts.length, w.attempts[0]!.params], ['partial', 1, {}]);
});

test('two different answers for one identity are both dropped, whichever page came first', async () => {
  for (const order of [[1, 2], [2, 1]]) {
    const w = world();
    w.answer = ({ next }) => (next ? page([{ id: 'a', v: order[1] }, { id: 'b' }]) : page([{ id: 'a', v: order[0] }], 'n'));
    const { items, coverage } = await collect(w.ports, zones());
    assert.deepEqual([items, coverage.state, coverage.reasons], [[{ id: 'b' }], 'partial', ['CONFLICTING_ITEM']]);
  }
});

test('provider failures keep their meaning and never look like an empty list', async () => {
  const cases = [['DENIED', 'inaccessible', 'PROVIDER_DENIED'], ['NOT_SENT', 'inaccessible', 'POLICY_DENIED'], ['THROTTLED', 'unavailable', 'THROTTLED'], ['TIMEOUT', 'unavailable', 'TIMEOUT'], ['PROVIDER', 'unavailable', 'PROVIDER_FAILED'], ['NOT_FOUND', 'unavailable', 'NOT_FOUND'], ['UNKNOWN', 'unavailable', 'PROVIDER_FAILED']] as const;
  for (const [code, state, reason] of cases) {
    const w = world();
    w.answer = () => failure(code);
    const { coverage } = await collect(w.ports, zones());
    assert.deepEqual([coverage.state, coverage.reasons], [state, [reason]], code);
  }
  const odd = world();
  odd.answer = () => failure('SOMETHING_NEW' as never);
  assert.deepEqual((await collect(odd.ports, zones())).coverage.reasons, ['PROVIDER_FAILED'], 'a code nobody knows');
  const single = world();
  single.answer = () => failure('NOT_FOUND');
  const one = await collect(single.ports, zones({ operation: ZONE_CHECK, place: { account: 'main', zone: 'site' }, single: true }));
  assert.deepEqual([one.coverage.state, one.coverage.reasons], ['complete', ['NOT_FOUND']], 'for one named thing it is an answer');
  assert.deepEqual(single.attempts[0]!.scope, { accountId: ACCOUNT, zoneId: ZONE, path: {} });
  const second = world();
  second.answer = ({ next }) => (next ? failure('DENIED') : page(ids(2), 'n'));
  const half = await collect(second.ports, zones());
  assert.deepEqual([half.items.length, half.coverage.state, half.coverage.reasons], [2, 'partial', ['LISTING_INCOMPLETE', 'PROVIDER_DENIED']]);
});

test('what the transport throws is not repeated anywhere', async () => {
  const w = world();
  w.answer = () => { throw new Error(CANARY); };
  const { coverage } = await collect(w.ports, zones());
  assert.deepEqual([coverage.state, coverage.reasons], ['unavailable', ['PROVIDER_FAILED']]);
  w.answer = () => ({ ok: true, result: [], next: null, requestId: `x ${CANARY}` });
  await collect(w.ports, zones());
  assert.ok(!JSON.stringify([coverage, w.audit]).includes(CANARY));
});

test('a deadline ends a transport that never answers, and leaves no timer', async () => {
  const w = world();
  let aborted = false;
  w.answer = (_a, signal) => new Promise(() => signal.addEventListener('abort', () => { aborted = true; }));
  const pending = collect(w.ports, zones(), 1_000);
  await new Promise((r) => setImmediate(r));
  w.ports.clock.advance(1_000);
  const { coverage } = await pending;
  assert.deepEqual([coverage.state, coverage.reasons, aborted, w.ports.clock.pending], ['unavailable', ['TIMEOUT'], true, 0]);
  await collect(Object.assign(w, { answer: () => page([]) }).ports, zones());
  assert.equal(w.ports.clock.pending, 0);
  for (const bad of [99, 30_001, 1.5, NaN]) await assert.rejects(collect(w.ports, zones(), bad), /INVALID/);
});

test('a change of authority during paging discards what was read', async () => {
  for (const change of [{ policyRevision: 'policy-2' }, { credentialGeneration: 2 }]) {
    const w = world();
    w.answer = ({ next }) => { if (next) return page(ids(1)); w.scope = scopeOf(change); return page(ids(5), 'n'); };
    const { items, coverage } = await collect(w.ports, zones());
    assert.deepEqual([items.length, coverage.state, coverage.reasons, w.attempts.length], [0, 'inaccessible', ['SCOPE_CHANGED'], 1]);
  }
});

test('an item of somebody else is skipped silently, and a malformed one of ours is not', async () => {
  const w = world();
  w.answer = () => page([{ id: 'a' }, { id: hex(5), foreign: true, secret: CANARY }]);
  assert.deepEqual((await collect(w.ports, zones())).coverage.reasons, []);
  w.answer = () => page([{ id: 'a' }, { id: 7 }]);
  assert.deepEqual((await collect(w.ports, zones())).coverage.reasons, ['MALFORMED_ITEM']);
  w.answer = () => page({ not: 'a list' });
  const { coverage } = await collect(w.ports, zones());
  assert.deepEqual([coverage.state, coverage.reasons], ['unavailable', ['MALFORMED_PAGE']], 'nothing was readable');
  w.answer = ({ next }) => (next ? page('not a list') : page(ids(1), 'more'));
  assert.deepEqual((await collect(w.ports, zones())).coverage, { ...coverage, state: 'partial', calls: 2 });
  w.answer = () => ({ ok: true, result: ids(1), next: null, requestId: null, partialErrors: 1 });
  assert.deepEqual((await collect(w.ports, zones())).coverage.reasons, ['PARTIAL_ANSWER']);
});

test('a caller that gives up stops the calls that would follow', async () => {
  const w = world();
  const stop = new AbortController();
  w.answer = () => { stop.abort(); return page(ids(1), 'more'); };
  const { items, coverage } = await collect(w.ports, zones(), 10_000, stop.signal);
  assert.deepEqual([items, coverage.state, coverage.reasons, w.attempts.length], [[], 'unavailable', ['CANCELLED'], 1]);
  assert.deepEqual([(await collect(w.ports, zones(), 10_000, stop.signal)).coverage.reasons, w.attempts.length], [['CANCELLED'], 1]);
  // Also when the transport never answers.
  const late = new AbortController();
  w.answer = () => new Promise(() => {});
  const waiting = collect(w.ports, zones(), 10_000, late.signal);
  late.abort();
  assert.deepEqual((await waiting).coverage.reasons, ['CANCELLED']);
});

test('a resource that was unassigned without a new revision ends the reading', async () => {
  const w = world();
  w.answer = () => { w.scope = { ...w.scope!, resources: [], zones: [] }; return page(ids(1), 'more'); };
  assert.deepEqual([(await collect(w.ports, zones())).coverage.reasons, w.attempts.length], [['SCOPE_CHANGED'], 1]);
});
