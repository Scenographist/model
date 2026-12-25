// What an independent review found missing: a package, a session or a host part
// that changes or hangs while a call is under way. Each test holds one place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { activate, activationOf, Deployment, describeRelease, type DeploymentPorts, fixedWire, type HttpRequest, NOWHERE, type SdkOptions, sdkWire, singleOrigin, verifyGraph, verifyRelease } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { scope } from '../transport/support.ts';
import { fakeSdk } from './fake-sdk.ts';
import { activation, configuration, deploy, FILES, gate, importsOf, meta, newSim, PIN, release, synthetic } from './support.ts';

const said = (r: any) => [r.status, r.error?.code ?? null, r.warnings];
const DENIED = ['denied', 'DENIED', []];
const cached = { config: { cacheMs: 60_000 } };
const agent = { ...scope(), subject: 'agent' };
/** Runs `then` once, when `f` is reached, and before it goes on. */
const at = <A extends unknown[], T>(f: (...a: A) => T, then: () => void | Promise<void>) => { let once = true; return async (...a: A): Promise<Awaited<T>> => { if (once) { once = false; await then(); } return await f(...a); }; };
/** Where the host does its part, with a hook. */
function holding(where: 'authorize' | 'begin' | 'lease' | 'claim' | 'end', slot: string, then: (d: ReturnType<typeof deploy>) => void | Promise<void>, config = {}) {
  const sim = newSim(), audits: any[] = [];
  let d: ReturnType<typeof deploy>;
  const go = () => then(d), begin = async (intent: any) => { audits.push({ intent, outcome: null }); }, end = async (id: string, outcome: any) => { audits.find((a) => a.intent.auditId === id).outcome = outcome; };
  const lease = async (s: any) => sim.credentials.resolve(s.credentialRef), claim = async () => true;
  const ports: Partial<DeploymentPorts> = {
    authorize: where === 'authorize' ? at(() => ({ ...agent, credentialRef: `aurora-production-${slot}` }), go) : () => ({ ...agent, credentialRef: `aurora-production-${slot}` }),
    audit: { begin: where === 'begin' ? at(begin, go) : begin, end: where === 'end' ? at(end, go) : end }, credentials: { lease: where === 'lease' ? at(lease, go) : lease }, writes: { claim: where === 'claim' ? at(claim, go) : claim },
  };
  d = deploy(sim, 'aurora', { slot, ports, config });
  return { sim, d, audits };
}
const upgrade = (d: ReturnType<typeof deploy>) => d.installation.upgrade(release({ version: '1.1.0' }), configuration('aurora', { revision: 2 }), d.installation.running!);

test('a write holds the package in place until it has ended', async () => {
  for (const where of ['begin', 'lease', 'claim', 'end'] as const) {
    let refused = 0;
    const { sim, d } = holding(where, 'write', (x) => { assert.throws(() => upgrade(x), /OPEN_WRITES/); refused++; });
    assert.deepEqual([(await d.call('worker.upload')).status, refused, sim.effects.length], ['ok', 1, 1], where);
    upgrade(d);
    assert.deepEqual(said(await d.call('worker.upload', d.input(2))), DENIED);
    assert.equal(sim.effects.length, 1);
  }
  // Whoever has no permission holds nothing: until the policy engine has said yes, another package can take over.
  for (const allowed of [true, false]) {
    const sim = newSim();
    const d: ReturnType<typeof deploy> = deploy(sim, 'aurora', { slot: 'write', ports: { authorize: () => { upgrade(d); return allowed ? { ...agent, credentialRef: 'aurora-production-write' } : null; } } });
    assert.deepEqual([said(await d.call('worker.upload')), sim.effects.length, d.installation.active!.epoch], [DENIED, 0, 2]);
  }
  // Also after a write that was refused.
  const { d } = holding('claim', 'write', () => { throw new Error('ledger'); });
  assert.notEqual((await d.call('worker.upload')).status, 'ok');
  upgrade(d);
});

test('a read that waits while the package is replaced sends nothing more, and its record says so', async () => {
  for (const [where, sent] of [['authorize', 0], ['begin', 0], ['lease', 0]] as const) {
    const { sim, d, audits } = holding(where, 'read', (x) => { upgrade(x); });
    const r = await d.call('dns.records');
    assert.deepEqual([said(r), sim.attempts.length], [DENIED, sent], where);
    assert.deepEqual([audits.length, audits[0].intent.auditId, audits[0].outcome.status, audits[0].outcome.resultDigest], [1, r.auditId, 'denied', null], where);
  }
  // Replaced while the answer is on its way, and while a retry waits.
  for (const status of [200, 503] as const) {
    const sim = newSim();
    const d: ReturnType<typeof deploy> = deploy(sim, 'aurora', { ports: { source: { kind: 'simulated', wire: { send: async (r, c) => { const got = await sim.transport.send(r as any, c as any); upgrade(d); return got; } } } } });
    if (status !== 200) sim.fault({ match: { times: 1 }, fault: { kind: 'status', status } });
    const r = await d.call('dns.records');
    assert.deepEqual([said(r), sim.attempts.length], [DENIED, 1]);
    assert.deepEqual([d.audits.length, d.audits[0]!.outcome!.status, d.audits[0]!.outcome!.attempts.length], [1, 'denied', 1]);
  }
});

test('a cached answer ends with the package, the session, the credential, and never crosses a scope', async () => {
  const sim = newSim();
  let then: (() => void) | null = null, lease = true, broken = false;
  const d: ReturnType<typeof deploy> = deploy(sim, 'aurora', { ...cached, ports: {
    authorize: async () => { then?.(); return agent; }, credentials: { lease: async (s) => (lease ? sim.credentials.resolve(s.credentialRef) : null) },
    audit: { begin: async () => { if (broken) throw new Error('disk'); }, end: () => {} },
  } });
  await d.call('dns.records');
  assert.deepEqual((await d.call('dns.records', d.input(2))).warnings, ['cached']);
  lease = false;
  assert.deepEqual(said(await d.call('dns.records', d.input(3))), DENIED, 'a credential that was taken back');
  lease = true; broken = true;
  assert.deepEqual(said(await d.call('dns.records', d.input(4))), ['unavailable', 'UNAVAILABLE', ['audit-unavailable']]);
  broken = false; then = () => { upgrade(d); };
  assert.deepEqual(said(await d.call('dns.records', d.input(5))), DENIED, 'replaced while it waited');
  assert.equal(sim.attempts.length, 1);

  // Another subject, zone or page is another entry. One that is not `ok`, sensitive or a write is never kept.
  const s = newSim({ extraDnsRecords: 3 }), values = { ...agent.values };
  let subject = 'agent';
  const e = deploy(s, 'aurora', { ...cached, slot: 'write', ports: { authorize: () => ({ ...agent, credentialRef: 'aurora-production-write', subject, values }) } });
  const count = async (tool: string, input: object, who = e.mine) => { const n = s.attempts.length, r = await e.call(tool, input, who); return [r.status, s.attempts.length - n]; };
  assert.deepEqual(await count('dns.records', e.input(1)), ['ok', 1]);
  assert.deepEqual(await count('dns.records', e.input(2)), ['ok', 0]);
  assert.deepEqual(await count('dns.records', e.input(3, { page: { limit: 2 } })), ['ok', 1]);
  subject = 'second';
  const second = e.deployment.sessions.issue({ subject, project: 'aurora', environment: 'production', policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: s.clock.now() + 1e6 });
  assert.deepEqual(await count('dns.records', e.input(4), second), ['ok', 1]);
  subject = 'agent';
  s.fault({ match: { times: 1 }, fault: { kind: 'status', status: 403 } });
  assert.deepEqual(await count('worker.names', e.input(5)), ['denied', 1]);
  assert.deepEqual(await count('worker.names', e.input(6)), ['ok', 1]);
  assert.deepEqual([await count('worker.upload', e.input(7)), await count('worker.upload', e.input(8))], [['ok', 1], ['ok', 1]]);
});

test('a policy engine that changes its scope afterwards changes nothing', async () => {
  const mine = scope().values, other = scope('borealis').values, one = { ...agent, values: { ...mine } as any };
  const sim = newSim(), paths: string[] = [];
  const d = deploy(sim, 'aurora', { ...cached, ports: {
    authorize: () => { one.values['zone.id'] = mine['zone.id']; return one; },
    audit: { begin: () => { one.values['zone.id'] = other['zone.id']; }, end: () => {} },
    source: { kind: 'simulated', wire: { send: async (r, c) => { paths.push(r.path); return sim.transport.send(r as any, c as any); } } },
  } });
  await d.call('dns.records');
  assert.deepEqual(paths, [`/zones/${mine['zone.id']}/dns_records`]);
});

test('a scope that is not exactly about the session is refused, however it is wrong', async () => {
  const sim = newSim();
  for (const wrong of [
    { tenant: 'borealis' }, { subject: 'other' }, { environment: 'preview' }, { policyRevision: 'policy-0' }, { credentialGeneration: 2 }, { credentialRef: undefined }, { values: undefined }, { values: null }, { values: { ...agent.values, 'zone.id': 7n } }, { values: { ...agent.values, 'zone.id': {} } },
  ]) {
    const d = deploy(sim, 'aurora', { ports: { authorize: () => ({ ...agent, ...wrong }) as any } });
    assert.deepEqual([said(await d.call('dns.records')), d.audits.length], [DENIED, 1], Object.entries(wrong).map(([k, v]) => `${k} ${String(v)}`).join());
  }
  for (const wrong of [undefined, 'x', { get tenant() { throw new Error('canary'); } }]) assert.deepEqual(said(await deploy(sim, 'aurora', { ports: { authorize: () => wrong as any } }).call('dns.records')), DENIED);
  assert.equal(sim.attempts.length, 0);
  assert.equal((await deploy(sim, 'aurora', { ports: { authorize: () => ({ ...agent, extra: undefined }) as any } }).call('dns.records')).status, 'ok');
});

test('a session that ends while a call waits ends the call', async () => {
  for (const [where, tool, slot] of [['authorize', 'worker.upload', 'write'], ['lease', 'worker.upload', 'write'], ['claim', 'worker.upload', 'write'], ['authorize', 'dns.records', 'read'], ['lease', 'dns.records', 'read']] as const) {
    const { sim, d } = holding(where, slot, () => { sim.clock.advance(1000); });
    const short = d.deployment.sessions.issue({ subject: 'agent', project: 'aurora', environment: 'production', policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: sim.clock.now() + 500 });
    assert.deepEqual([said(await d.call(tool, d.input(), short)), sim.attempts.length], [DENIED, 0], `${where} ${tool}`);
  }
});

test('a part of the host that never answers does not hold a call', async () => {
  const sim = newSim(), never = () => new Promise<never>(() => {});
  assert.deepEqual(said(await deploy(sim, 'aurora', { ports: { authorize: never } }).call('dns.records')), ['unavailable', 'TIMEOUT', []]);
  const stop = new AbortController(), d = deploy(sim, 'aurora', { ports: { authorize: never } });
  const pending = d.deployment.call({ tool: 'dns.records', input: d.input() as any }, d.mine, stop.signal);
  stop.abort();
  assert.deepEqual(said(await pending), ['unavailable', 'UNAVAILABLE', ['cancelled']]);
  assert.deepEqual(said(await d.deployment.call({ tool: 'dns.records', input: d.input() as any }, d.mine, undefined as any)), ['denied', 'INVALID', []]);
  for (const audit of [{ begin: never, end: () => {} }, { begin: () => {}, end: never }]) assert.deepEqual(said(await deploy(sim, 'aurora', { ports: { audit } }).call('api.execute')), ['unavailable', 'UNAVAILABLE', ['audit-unavailable']]);
  assert.equal(sim.attempts.length, 0);
  assert.equal(sim.clock.pending, 0, 'no timer is left');
});

test('no fault of the host gets out, and without an id nothing is sent', async () => {
  const sim = newSim();
  for (const newId of [() => { throw new Error('entropy-canary'); }, () => 'short', () => 5 as any]) {
    const d = deploy(sim, 'aurora', { ports: { newId } });
    for (const tool of ['dns.records', 'api.execute']) assert.deepEqual(said(await d.call(tool)), ['unavailable', 'UNAVAILABLE', ['audit-unavailable']]);
  }
  assert.equal(sim.attempts.length, 0);
});

test('every record has the digest of its own input, and a cached one that of its answer', async () => {
  const sim = newSim(), d = deploy(sim, 'aurora', cached);
  const inputs = [d.input(1), d.input(2), { ...d.input(3), target: 'ref_somebody-elses-0' }, { ...d.input(3), accountId: 'x' }, { ...d.input(3), page: { limit: 3 } }];
  for (const [i, input] of inputs.entries()) await d.call(i === 4 ? 'api.execute' : 'dns.records', input);
  await d.call('dns.records', d.input(6), { ...d.mine });
  assert.deepEqual(d.audits.map((a) => a.intent.inputDigest), [...inputs, d.input(6)].map((i) => digestJson(i)));
  assert.ok(d.audits[0]!.outcome!.resultDigest);
  assert.equal(d.audits[1]!.outcome!.resultDigest, d.audits[0]!.outcome!.resultDigest);
});

test('without an activation a client sends to a name that cannot exist', async () => {
  const sent: HttpRequest[] = [], http = { send: async (r: HttpRequest) => { sent.push(r); return { status: 200, headers: {}, body: '{}' }; } };
  const one = { operationId: 'x', method: 'GET' as const, path: '/zones' }, context = { credential: { ref: 'r', secret: 's' }, requestId: 'x', maxBytes: 1000, timeoutMs: 1000 };
  for (const gate of [null, undefined, { ...activation() }] as any[]) for (const wire of [fixedWire(http, gate), sdkWire(fakeSdk() as any, http, gate)]) await wire.send(one, context);
  assert.deepEqual([...new Set(sent.map((r) => r.url))], [`${NOWHERE}/client/v4/zones`]);
  await fixedWire(http, activation()).send(one, context);
  assert.equal(sent.at(-1)!.url, 'https://api.cloudflare.com/client/v4/zones');
  const signal = new AbortController().signal;
  await sdkWire(fakeSdk() as any, http).send(one, { ...context, signal });
  assert.equal(sent.at(-1)!.signal, signal);
  const plain = activation(release({ host: 'separate-package', pins: [] }));
  assert.throws(() => sdkWire(fakeSdk() as any, http, plain), /does not pin the official client/);
});

test('a client can send nothing else than the operation', async () => {
  const sent: HttpRequest[] = [], http = { send: async (r: HttpRequest) => { sent.push(r); return { status: 200, headers: {}, body: '{}' }; } };
  const base = 'https://api.cloudflare.com/client/v4', put = { operationId: 'x', method: 'POST' as const, path: '/zones', query: { a: 1 }, body: { b: 1, c: 'd' } };
  const context = { credential: { ref: 'r', secret: 's' }, requestId: 'x', maxBytes: 1000, timeoutMs: 1000 }, headers = { authorization: 'Bearer s', 'content-type': 'application/json' };
  const writes = (url: string, init: any) => sdkWire(((o: SdkOptions) => ({ post: () => o.fetch(url, { headers, ...init }) })) as any, http, activation()).send(put, context);
  for (const [url, init] of [
    [`${base}/accounts/other/workers/scripts/prod`, { method: 'DELETE' }], [`${base}/zones?a=1`, { method: 'PUT', body: '{"b":1,"c":"d"}' }], [`${base}/zones?a=2`, { method: 'POST', body: '{"b":1,"c":"d"}' }], [`${base}/zones?a=1`, { method: 'POST', body: '{"b":2,"c":"d"}' }],
    [`${base}/zones?a=1`, { method: 'POST' }], [`${base}/zones?a=1`, { method: 'POST', body: 'not json' }], [`${base}/zones?a=1`, { method: 'POST', body: new TextEncoder().encode('{"b":1,"c":"d"}') }],
  ] as const) await assert.rejects(writes(url, init), /WRONG_REQUEST/, `${JSON.stringify(init)} ${url}`);
  await assert.rejects(writes(`${base}/zones?a=1`, { method: 'POST', body: '{"b":1,"c":"d"}', headers: { ...headers, 'content-type': 'text/plain' } }), /WRONG_REQUEST: the body is JSON/);
  assert.equal(sent.length, 0);
  await writes(`${base}/zones?a=1`, { method: 'POST', body: '{ "c": "d", "b": 1 }' });
  assert.deepEqual([sent.length, sent[0]!.body], [1, '{"b":1,"c":"d"}'], 'another layout is fine, and the compiled text is sent');
  const passed: HttpRequest[] = [], signal = new AbortController().signal;
  await singleOrigin({ send: async (r) => { passed.push(r); return { status: 200, headers: {}, body: '' }; } }, 's', { method: 'GET', url: `${base}/x`, body: null }, base).send({ method: 'GET', url: `${base}/x`, headers, body: null, redirect: 'manual', signal, maxBytes: 77 });
  assert.deepEqual([passed[0]!.maxBytes, passed[0]!.signal === signal], [77, true]);
});

test('a deployment takes only the catalogue of its package, and an adapter cannot make a session', () => {
  const sim = newSim();
  assert.throws(() => deploy(sim, 'aurora', { installed: release({ operations: ['dns.records/default'] }) }), /NOT_READY/);
  assert.throws(() => deploy(sim, 'aurora', { installed: release({ catalogDigest: '0'.repeat(64) }) }), /NOT_READY/);
  const built = release({ host: 'separate-package' }), all = gate(built);
  assert.throws(() => activate({ ...all, policy: { ...all.policy, releaseDigest: '0'.repeat(64) } }), /names another package/);
  const other = activate(gate(release({ host: 'separate-package', version: '1.0.9' })));
  assert.throws(() => deploy(sim, 'aurora', { installed: built, ports: { source: { kind: 'provider', wire: { send: async () => { throw new Error('sent'); } }, activation: other } } }), /NOT_ACTIVATED/);
  assert.throws(() => deploy(sim, 'aurora', { installed: { ...release() } }), /NO_INTEGRITY_PROOF/);
  const d = deploy(sim, 'aurora');
  assert.deepEqual(Object.keys(d.deployment.port), ['call']);
  assert.ok(Object.isFrozen(d.deployment.port) && !(d.deployment.port instanceof Deployment));
});

test('a client that can reach the provider works only with its own activation, whatever it is called', async () => {
  const sim = newSim(), http = { send: async () => { throw new Error('sent'); } }, built = release({ host: 'separate-package' }), mine = activation(built);
  for (const wire of [fixedWire(http, mine), sdkWire(fakeSdk() as any, http, mine)]) {
    assert.equal(activationOf(wire), mine);
    assert.ok(Object.isFrozen(wire));
    assert.throws(() => deploy(sim, 'borealis', { ports: { source: { kind: 'simulated', wire } } }), /NOT_ACTIVATED/);
    assert.throws(() => deploy(sim, 'aurora', { installed: built, ports: { source: { kind: 'simulated', wire } } }), /NOT_ACTIVATED/);
    const again = activation(built);
    assert.throws(() => deploy(sim, 'aurora', { installed: built, ports: { source: { kind: 'provider', wire, activation: again } } }), /made for another/);
    assert.doesNotThrow(() => deploy(sim, 'aurora', { installed: built, ports: { source: { kind: 'provider', wire, activation: mine } } }));
  }
  assert.equal(activationOf(fixedWire(http)), null);
});

test('a write with an unknown outcome holds the package until it is reconciled', async () => {
  const sim = newSim(), d = deploy(sim, 'aurora', { slot: 'write' });
  sim.fault({ match: { times: 1 }, fault: { kind: 'timeout-after-effect' } });
  const r = await d.call('worker.upload');
  assert.deepEqual([r.status, d.installation.unresolved], ['unknown', [r.auditId]]);
  assert.throws(() => upgrade(d), /OPEN_WRITES/);
  assert.throws(() => d.installation.reconciled('ref_another-record-0'), /NOT_FOUND/);
  d.installation.reconciled(r.auditId);
  upgrade(d);
  assert.deepEqual(d.installation.unresolved, []);
});

test('a step that fails in the middle changes nothing, and no epoch comes twice', () => {
  const sim = newSim(), d = deploy(sim, 'aurora'), { now } = sim.clock, before = [d.installation.active, d.installation.receipts, d.installation.running];
  sim.clock.now = () => { throw new Error('clock'); };
  assert.throws(() => upgrade(d), /clock/);
  sim.clock.now = now;
  assert.deepEqual([d.installation.active, d.installation.receipts, d.installation.running], before);
  assert.throws(() => d.installation.rollback(d.installation.running!), /NO_ROLLBACK/);
  upgrade(d);
  d.installation.rollback(d.installation.running!);
  const epochs = d.installation.receipts.map((r) => r.epoch);
  assert.equal(new Set(epochs).size, epochs.length);
  assert.deepEqual([...epochs].sort((a, b) => a - b), epochs);
});

test('only the reviewed client, and code that was followed from its entry, is activated', () => {
  const start = (files: Record<string, string>, more = {}) => { const r = describeRelease(files, meta({ host: 'separate-package', ...more })); return verifyRelease(r.manifest, files, r.digest); };
  const unchecked = start(FILES);
  assert.throws(() => activate(gate(unchecked)), /imports of the package were not checked/);
  verifyGraph(unchecked, FILES, importsOf);
  assert.doesNotThrow(() => activate(gate(unchecked)));
  const entry = 'src/cloudflare/index.ts';
  for (const [why, files] of [
    ['the network', { [entry]: "import 'node:https';" }], ['a missing file', { [entry]: "import './gone.ts';" }], ['a package', { [entry]: "import 'cloudflare';" }], ['a late import', { [entry]: "const x = import('node:net');" }],
    ['code beside it', { [entry]: '', 'src/core/extra.ts': '' }], ['no entry', { 'src/core/extra.ts': '' }], ['outside', { [entry]: "import '../product/pin.ts';", 'src/product/pin.ts': '' }],
  ] as [string, Record<string, string>][]) assert.throws(() => verifyGraph(start(files), files, importsOf), /BUILD_GRAPH/, why);
  assert.throws(() => verifyGraph({ ...unchecked }, FILES, importsOf), /NO_INTEGRITY_PROOF/);
  const source = (v: string) => `https://registry.npmjs.org/cloudflare/-/cloudflare-${v}.tgz`;
  assert.throws(() => release({ pins: [{ ...PIN, source: source('6.6.6') }] }), /INVALID_RELEASE/);
  for (const pin of [{ version: '0.0.1', source: source('0.0.1') }, { integrity: `sha512-${'A'.repeat(86)}==` }]) assert.throws(() => activate(gate(release({ host: 'separate-package', pins: [{ ...PIN, ...pin }] }))), /not the reviewed one/);
});

test('the quiet time of a credential outlives the package', async () => {
  const sim = newSim(), d = deploy(sim, 'aurora');
  sim.fault({ match: { times: 1 }, fault: { kind: 'status', status: 429, retryAfterSeconds: 3000 } } as any);
  assert.equal((await d.call('dns.records')).error?.code, 'THROTTLED');
  upgrade(d);
  const next = d.start(), sent = sim.attempts.length;
  assert.equal((await d.call('dns.records', d.input(2), d.session(next), next)).error?.code, 'THROTTLED');
  assert.equal(sim.attempts.length, sent);
});

test('no import leads out of the package, and none can hide', () => {
  const entry = 'src/cloudflare/index.ts', core = { 'src/core/refusal.ts': '' };
  const checks = (files: Record<string, string>, parser: any = importsOf) => () => { const r = describeRelease(files, meta()); verifyGraph(verifyRelease(r.manifest, files, r.digest), files, parser); };
  assert.doesNotThrow(checks({ [entry]: "import '../../src/core/refusal.ts';", ...core }));
  for (const text of ["import '../../../src/core/refusal.ts';", "import '../../../../../src/core/refusal.ts';"]) assert.throws(checks({ [entry]: text, ...core }), /BUILD_GRAPH: an import leads out/, text);
  for (const text of ["import '../%2e%2e/src/core/refusal.ts';", "import '../core/refusal.ts?x';", "import '..\\\\core/refusal.ts';"]) assert.throws(checks({ [entry]: text, ...core }), /BUILD_GRAPH/, text);
  for (const text of ['await import(name);', 'import(`node:${n}`);', "process.getBuiltinModule('net');", "require('net');", "fetch('x');", 'process.env.X;']) assert.throws(checks({ [entry]: text }), /name cannot be read/, text);
  const blind = (text: string) => importsOf(text).filter((n) => n !== null);
  for (const parser of [blind, () => [], () => [null]]) assert.throws(checks({ [entry]: '' }, parser), /the parser does not see/);
  for (const file of ['src/core/addon.node', 'src/core/x.wasm', 'src/core/install.sh', 'src/core/tool']) assert.throws(checks({ [entry]: '', [file]: '' }), /code that nothing in it needs/, file);
  for (const content of ['{"scripts":{"postinstall":"node x"}}', '{', '[]']) assert.throws(checks({ [entry]: '', 'package.json': content }), /package.json has scripts/, content);
  assert.doesNotThrow(checks({ [entry]: '', 'package.json': '{"type":"module"}', LICENSE: 'x', 'docs/README.md': 'x' }));
  for (const text of ['x\uFFFD', 'x\uD800']) assert.throws(() => describeRelease({ [entry]: text }, meta()), /INVALID_RELEASE: a file is not text/);
});

test('operations with any name of the catalogue can be released', () => {
  const operations = ['identity.inspect/tokenHealth', 'worker.inspect/version-build', 'state-map.read/default'];
  assert.deepEqual(describeRelease(FILES, meta({ operations })).manifest.operations, [...operations].sort());
  for (const bad of ['x', 'a.b', 'A.b/c', 'a.b/c d']) assert.throws(() => describeRelease(FILES, meta({ operations: [bad] })), /INVALID_RELEASE/, bad);
});

test('made-up evidence and a decision from the future activate nothing', () => {
  const built = release({ host: 'separate-package', catalogDigest: synthetic.digest }), all = gate(built);
  assert.throws(() => activate({ ...all, catalog: synthetic }), /NOT_READY: \d+ operations have no evidence from the provider/);
  const good = gate();
  assert.doesNotThrow(() => activate(good));
  assert.throws(() => activate({ ...good, host: { ...good.host, decidedOn: '2099-01-01' } }), /decision about the host is from the future/);
  assert.throws(() => activate({ ...good, clock: { now: () => Date.parse('2025-01-01T00:00:00Z') } as any }), /have no evidence/, 'read before it could be');
});

test('a write ends every answer that was kept before it', async () => {
  const sim = newSim();
  let slot = 'aurora-production-read';
  const d = deploy(sim, 'aurora', { config: { cacheMs: 300_000 }, ports: { authorize: () => ({ ...agent, credentialRef: slot }) } });
  const read = async (n: number) => { slot = 'aurora-production-read'; const r = await d.call('dns.records', d.input(n)); assert.equal(r.status, 'ok'); return r.warnings.includes('cached'); };
  const write = (n: number) => { slot = 'aurora-production-write'; return d.call('worker.upload', d.input(n)); };
  assert.deepEqual([await read(1), await read(2)], [false, true]);
  assert.equal((await write(3)).status, 'ok');
  assert.deepEqual([await read(4), await read(5)], [false, true], 'read again after the write');
  sim.fault({ match: { times: 1 }, fault: { kind: 'timeout-after-effect' } });
  const lost = await write(6);
  assert.equal(lost.status, 'unknown');
  assert.deepEqual([await read(7), await read(8)], [false, false], 'nothing is kept while a write may still land');
  d.installation.reconciled(lost.auditId);
  assert.deepEqual([await read(9), await read(10)], [false, true]);
});
