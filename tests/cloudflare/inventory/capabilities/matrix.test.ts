// The matrix in contracts/ is what the catalogue says, and the catalogue says what the provider's description says.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { loadFragments, operationId, type OperationSpec } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { capabilityMatrix, differences, type Matrix, NOT_COVERED, type Official, OFFICIAL_SCHEMA, officialCalls, type Proven, SERVICES } from '../../../../src/cloudflare/inventory/capabilities/index.ts';
import { verifyRequest } from '../../../../src/cloudflare/identity/profile/index.ts';
import { matchRoute, type Method } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { OPENAPI } from '../../../../src/cloudflare/inventory/graph/sources.ts';

const ROOT = new URL('../../../../contracts/cloudflare/inventory/capabilities/', import.meta.url);
const ISSUES = [85, 86, 87, 88, 90, 91, 92, 93, 95];
const catalogued = (await loadFragments()).filter((f) => !f.seed).flatMap((f) => f.operations.map((spec) => ({ issue: f.issue, spec })));
/** The matrix shows discovery and telemetry. The comparison takes every operation, whoever owns it, so a new fragment cannot be missed. */
const owned = catalogued.filter((o) => ISSUES.includes(o.issue)), specs = owned.map((o) => o.spec), every = catalogued.map((o) => o.spec);
/** The two token checks are made by the identity module, outside the catalogue. */
const ID = 'a'.repeat(32), checks = (['user', 'account'] as const).map((t) => { const { method, path } = verifyRequest(t, ID); return { method, path: path.replace(ID, '{account_id}') }; });
const callsOf = (list: readonly OperationSpec[]): string[] => list.flatMap((o) => (o.provider.kind === 'rest' ? [`${o.provider.method} ${o.provider.path}`] : []));
const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, ROOT), 'utf8')) as T;
const lines = (o: object, key: string): string => { const { [key]: rows, ...rest } = o as Record<string, unknown[]>; return `${JSON.stringify(rest).slice(0, -1)},"${key}":[\n${rows!.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`; };

// CLOUDFLARE_OPENAPI=<openapi.json> reads the description again. Its digest must be the pinned one.
const description = process.env['CLOUDFLARE_OPENAPI'];
if (description !== undefined) {
  const text = readFileSync(description, 'utf8');
  assert.equal(sha256(text), OPENAPI.sha256, 'another edition of the description');
  writeFileSync(new URL('official.v1.json', ROOT), lines({ schema: OFFICIAL_SCHEMA, source: OPENAPI.source, sha256: OPENAPI.sha256, calls: officialCalls(JSON.parse(text) as Record<string, unknown>, [...every, ...checks.map((c) => ({ provider: { kind: 'rest', ...c } }) as unknown as OperationSpec)]) }, 'calls'));
}
const official = read<Official>('official.v1.json');
/** Nobody has tried a call on a real account. A person who did adds the operation here, with a link to the record. */
const VERIFIED: readonly string[] = [];
const PROVEN: Proven = { verified: VERIFIED, simulated: (method, path) => matchRoute(method as Method, path.replace(/\{\w+\}/g, 'x')) !== null };

/** Each of these is known, and why it is acceptable stands beside it. */
const EXPLAINED: Readonly<Record<string, string>> = {
  'inventory.read-zone/default: group not named: Zone Read': 'The description spells it "Zone Zone Read", which is a candidate too. The page of permissions calls it Zone Read.',
  'state.read-bucket-development-url/default: no permission group named': 'The page about R2 tokens names it. See R2_TOKENS.',
  'state.read-bucket-domains/default: no permission group named': 'The page about R2 tokens names it. See R2_TOKENS.',
};

/** Calls that no simulated provider answers. Their tests use answers written by hand. */
const NOT_SIMULATED: readonly string[] = ['container', 'gateways', 'models', 'vectorize', 'workflow-versions', 'workflows'].map((x) => `capability.read-${x}/default`);

test('every call is in the provider\'s own description, with its parameters and permissions', () => {
  assert.deepEqual([official.source, official.sha256], [OPENAPI.source, OPENAPI.sha256]);
  assert.deepEqual(differences(every, official.calls).sort(), Object.keys(EXPLAINED).sort());
  // No stale rows.
  assert.deepEqual(official.calls.map((c) => c.call), [...new Set([...callsOf(every), ...checks.map((c) => `${c.method} ${c.path}`)])].sort());
  for (const { method, path } of checks) { const c = official.calls.find((x) => x.call === `${method} ${path}`)!; assert.deepEqual([c.path, c.deprecated], [path, false]); }
  // The executors are among them. So the list of issues above narrows the matrix only.
  assert.ok(catalogued.some((o) => !ISSUES.includes(o.issue) && o.spec.provider.kind === 'rest'));
});

test('the committed matrix is what the catalogue says', () => {
  const made = capabilityMatrix(owned, official.calls, PROVEN, catalogued);
  if (process.env['UPDATE_EXAMPLES'] === '1') writeFileSync(new URL('matrix.v1.json', ROOT), lines({ schema: made.schema, notCovered: made.notCovered, services: made.services, proposals: made.proposals, calls: made.calls }, 'calls'));
  assert.deepEqual(read<Matrix>('matrix.v1.json'), JSON.parse(JSON.stringify(made)));
});

test('no operation is left out, and nothing claims what it does not do', () => {
  const { services, calls } = capabilityMatrix(owned, official.calls, PROVEN, catalogued), named = new Set(SERVICES.flatMap((s) => s.tools));
  // Search and get answer from the same reads as list. The two posture tools compare, and send nothing.
  const unnamed = specs.filter((o) => o.exposure === 'tool' && !named.has(operationId(o))).map((o) => o.tool);
  assert.deepEqual([...new Set(unnamed)].sort(), ['inventory.get', 'inventory.search', 'posture.assess', 'posture.compare']);
  const reached = new Set(services.flatMap((s) => s.calls));
  assert.deepEqual(calls.filter((c) => !reached.has(c.operation)).map((c) => c.operation), []);
  assert.ok(calls.every((c) => c.permissions.length && c.gives.length && c.calls > 0), 'each call says what it needs and what it gives');
  assert.ok(calls.every((c) => c.official !== 'not-found'));
  assert.deepEqual(services.filter((s) => s.state !== 'offline').map((s) => [s.service, s.state]), [['logs', 'disabled']]);
  // Services that only calculate say so.
  assert.deepEqual(services.filter((s) => !s.calls.length).map((s) => s.service), ['health', 'usage-and-cost']);
  assert.ok(services.filter((s) => !s.calls.length).every((s) => s.gaps.length));
  assert.ok(!services.some((s) => NOT_COVERED.includes(s.service)));
});

test('documented, simulated, verified and proposed are different things', () => {
  const { calls, proposals } = capabilityMatrix(owned, official.calls, PROVEN, catalogued);
  assert.ok(![...calls, ...proposals].some((c) => c.evidence.includes('provider-verified')), 'no real account was used');
  // A query is no documented call, and what is not simulated is named, so that nobody takes it for tested.
  assert.deepEqual(calls.filter((c) => !c.evidence.includes('documented') && c.official !== 'graphql-not-checked'), []);
  assert.deepEqual(calls.filter((c) => !c.evidence.includes('simulated')).map((c) => c.operation), NOT_SIMULATED);
  // Discovery and telemetry change nothing. What changes something is a proposal, and never in the list of calls.
  assert.ok(owned.every((o) => o.spec.effect !== 'write') && proposals.length > 0);
  assert.deepEqual(proposals.map((p) => p.operation), catalogued.filter((o) => o.spec.effect === 'write' && o.spec.provider.kind === 'rest').map((o) => operationId(o.spec)).sort());
  assert.ok(proposals.every((p) => p.level === 'proposal-only' && p.state !== 'enabled'));
  // Each call can say that it was refused, is not whole, or is not understood.
  for (const c of calls) for (const code of ['DENIED', 'PROVIDER', 'THROTTLED', 'TIMEOUT', 'UNAVAILABLE', ...(c.paging === 'one object' ? [] : ['PARTIAL'])]) assert.ok(c.errors.includes(code), `${c.operation} ${code}`);
  const verified = capabilityMatrix(owned, official.calls, { ...PROVEN, verified: ['inventory.read-worker/default'] }).calls.filter((c) => c.evidence.includes('provider-verified'));
  assert.deepEqual(verified.map((c) => c.operation), ['inventory.read-worker/default']);
});

test('the comparison sees each kind of difference', () => {
  const zone = specs.find((o) => operationId(o) === 'controls.read-dns/default')!, call = official.calls.find((c) => c.call === 'GET /zones/{zone_id}/dns_records')!;
  const say = (o: OperationSpec, c: Partial<typeof call> = {}): string[] => differences([o], [{ ...call, ...c }]).map((d) => d.replace('controls.read-dns/default: ', ''));
  assert.deepEqual(say(zone), []);
  assert.deepEqual(say(zone, { path: null }), ['no such call']);
  assert.deepEqual(differences([zone], []).length, 1);
  assert.deepEqual(say(zone, { deprecated: true }), ['deprecated']);
  assert.deepEqual(say(zone, { groups: null }), ['no permission group named']);
  assert.deepEqual(say(zone, { groups: ['DNS Write'] }), ['group not named: DNS Read']);
  assert.deepEqual(say(zone, { query: ['per_page'] }), ['no parameter page']);
  assert.deepEqual(say(zone, { query: ['page'] }), ['no parameter per_page']);
  assert.deepEqual(say({ ...zone, paging: null }, { query: ['page', 'per_page', 'type'] }), ['offers paging by page, which is not followed', 'offers paging by per_page, which is not followed']);
  assert.deepEqual(say({ ...zone, provider: { ...zone.provider, query: { made_up: { const: '1' } } } } as unknown as OperationSpec), ['unknown parameter: made_up']);
});

test('a path of ours meets a parameter of theirs, never the other way round, and the exact path comes first', () => {
  const rest = (path: string) => ({ provider: { kind: 'rest', method: 'GET', path } }) as unknown as OperationSpec, op = (group: string) => ({ get: { 'x-api-token-group': [group], responses: { 200: {} } } });
  const api = { paths: { '/zones/{id}/settings/{setting}': op('loose'), '/zones/{id}/settings/ssl': op('exact'), '/zones/{id}/only': { post: {} } } };
  const found = (path: string) => officialCalls(api, [rest(path)])[0]!;
  assert.deepEqual([found('/zones/{zone_id}/settings/ssl').groups, found('/zones/{zone_id}/settings/tls').groups], [['exact'], ['loose']]);
  assert.deepEqual([found('/zones/{zone_id}/only').path, found('/zones/abc/other').path, found('/accounts/{x}/settings/ssl').path], [null, null, null]);
});
