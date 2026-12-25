import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deniedTargets } from '../../../../src/net/guard.ts';
import { digestJson } from '../../../../src/core/digest.ts';
import { FIXTURE_EPOCH } from '../../../../src/core/clock.ts';
import { compileCatalog, operationId } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { activate, buildGraph, CHECKLIST_DIGEST, checkUrl, Deployment, describeRelease, fixedWire, type HttpRequest, Installation, sdkWire, singleOrigin, verifyGraph, verifyRelease } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { compileRequest } from '../../../../src/cloudflare/architecture/transport/index.ts';
import { assertNoViolations, leaks } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { fragment, QUERY, scope, UPLOAD } from '../transport/support.ts';
import { fakeSdk } from './fake-sdk.ts';
import { ADAPTER, activation as activated, catalog, configuration, deploy, FILES, gate, importsOf, type Kind, meta, newSim, PIN, release } from './support.ts';

const DIR = 'contracts/cloudflare/architecture/broker-release/';
const read = (f: string) => JSON.parse(readFileSync(DIR + f, 'utf8'));
const said = (r: any) => [r.status, r.error?.code ?? null, r.warnings];
const window = { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T04:00:00.000Z' } };
const context = (more: object = {}) => ({ credential: { ref: 'r', secret: 'lease-canary' }, requestId: 'x', maxBytes: 1000, timeoutMs: 1000, ...more });
const listZones = { operationId: 'x', method: 'GET' as const, path: '/zones', query: { 'account.id': 'abc', page: 1 } };

test('one package serves two projects that share nothing', async () => {
  const sim = newSim({ extraDnsRecords: 5 }), one = release();
  const a = deploy(sim, 'aurora', { installed: one, config: { cacheMs: 60_000 } }), b = deploy(sim, 'borealis', { installed: one, config: { cacheMs: 60_000 } });
  assert.equal(a.installation.active!.release.digest, b.installation.active!.release.digest);
  const page = { page: { limit: 2 } };
  const [ra, rb] = await sim.settle(Promise.all([a.deployment.call({ tool: 'dns.records', input: a.input(1, page) as any }, a.mine, new AbortController().signal), b.deployment.call({ tool: 'dns.records', input: b.input(1, page) as any }, b.mine, new AbortController().signal)]));
  assert.deepEqual([ra!.status, rb!.status], ['ok', 'ok']);
  assert.deepEqual([a.audits.length, b.audits.length], [1, 1]);
  assert.deepEqual([a.audits[0]!.intent.tenant, b.audits[0]!.intent.tenant], ['aurora', 'borealis']);
  assert.ok([...a.refs.keys()].every((r) => !b.refs.has(r)));
  // Nothing of one works in the other: a session, a target, a continuation, a cached answer.
  const calls = sim.attempts.length;
  assert.deepEqual(said(await b.call('dns.records', b.input(2), a.mine)), ['denied', 'DENIED', []]);
  assert.deepEqual(said(await b.call('dns.records', a.input(2))), ['denied', 'DENIED', []]);
  assert.deepEqual(said(await b.call('dns.records', b.input(2, { page: { limit: 2, cursor: ra!.next } }))), ['denied', 'STALE', []]);
  assert.equal(sim.attempts.length, calls);
  assert.deepEqual(said(await a.call('dns.records', a.input(3, page))), ['ok', null, ['cached']]);
  assert.equal(sim.attempts.length, calls);
  const [credentials] = [new Set(sim.attempts.map((x: any) => `${x.credentialRef} ${x.path}`))];
  assert.equal(credentials.size, 2);
  assert.deepEqual(leaks(sim, [ra, rb, a.audits, b.audits]), []);
  assertNoViolations(sim);
  assert.deepEqual(deniedTargets(), []);
});

test('a cached answer keeps its time, is recorded, and dies with the grant', async () => {
  const sim = newSim(), a = deploy(sim, 'aurora', { config: { cacheMs: 60_000 } });
  const first = await a.call('dns.records');
  sim.clock.advance(1000);
  const again = await a.call('dns.records', a.input(2));
  assert.deepEqual([again.observedAt, again.warnings, again.requestId, again.auditId === first.auditId], [first.observedAt, ['cached'], a.input(2).requestId, false]);
  assert.deepEqual([sim.attempts.length, a.audits.length, a.audits[1]!.outcome!.attempts.length], [1, 2, 0]);
  sim.clock.advance(60_000);
  assert.deepEqual((await a.call('dns.records', a.input(3))).warnings, []);
  let granted = true;
  const s = newSim(), g = deploy(s, 'aurora', { config: { cacheMs: 60_000 }, ports: { authorize: () => (granted ? { ...scope(), subject: 'agent' } : null) } });
  await g.call('dns.records');
  granted = false;
  assert.deepEqual(said(await g.call('dns.records', g.input(2))), ['denied', 'DENIED', []]);
});

test('the official client and fixed REST give the same requests, answers and attempts', async () => {
  const cases: [string, object, object | null][] = [
    ['dns.records', {}, null], ['dns.records', { page: { limit: 2 } }, null], ['state.buckets', {}, null], ['metrics.usage', window, null], ['worker.upload', {}, null], ['worker.names', {}, null],
    ...['status:429', 'status:500', 'status:403', 'status:404'].map((s): [string, object, object] => ['dns.records', {}, { kind: 'status', status: Number(s.slice(7)) }]),
    ...['refused-with-200', 'timeout-before-effect', 'connection-reset', 'expired-credential', 'duplicate-item', 'pagination-loop'].map((kind): [string, object, object] => ['dns.records', {}, { kind }]),
    ...['truncated', 'html', 'empty', 'wrong-shape'].map((as): [string, object, object] => ['dns.records', {}, { kind: 'malformed', as }]),
    ...['timeout-after-effect', 'connection-reset'].map((kind): [string, object, object] => ['worker.upload', {}, { kind }]), ['worker.upload', {}, { kind: 'status', status: 503 }], ['worker.upload', {}, { kind: 'status', status: 409 }],
  ];
  for (const [tool, more, fault] of cases) {
    const outcome = async (kind: Kind) => {
      const sim = newSim({ extraDnsRecords: 3 }), d = deploy(sim, 'aurora', { kind, slot: 'write' });
      if (fault) sim.fault({ match: { times: 2 }, fault } as any);
      const { auditId: _a, next, ...r } = await d.call(tool, d.input(1, more));
      const shape = JSON.stringify(r).replace(/ref_[0-9a-f]{40}/g, 'ref');
      assert.deepEqual(leaks(sim, [r, d.audits]), [], `${kind} ${tool}`);
      return { shape, next: next !== undefined, sent: sim.attempts.map((x: any) => [x.method, x.path, x.queryFields, x.inputDigest, x.at]), effects: sim.effects.length, attempts: d.audits[0]!.outcome!.attempts.map((x) => [x.outcome, x.at]) };
    };
    const fixed = await outcome('fixed');
    assert.deepEqual(await outcome('sdk'), fixed, `${tool} ${JSON.stringify(fault)}`);
    if (tool === 'worker.upload') assert.equal(fixed.sent.length, 1, 'a write is sent once by either client');
  }
});

const on = activated();
test('what the real client was seen to send is what the fixed adapter sends', async () => {
  const seen = read('sdk-observed.v1.json');
  assert.equal(seen.package.version, '5.2.0');
  const requests: HttpRequest[] = [], http = { send: async (r: HttpRequest) => { requests.push(r); return { status: 200, headers: {}, body: '{}' }; } };
  const shape = (r: HttpRequest) => ({ method: r.method, url: r.url, headers: Object.keys(r.headers).sort(), body: r.body === null ? null : JSON.parse(r.body) });
  for (const c of seen.requests) {
    const spec = catalog.operations.find((o) => operationId(o) === c.operation)!;
    const compiled = compileRequest(spec, scope('aurora', 'production', 'read', { 'target.id': 'target-id' }), window, spec.paging ? { number: 2, cursor: 'a b&c=/é+\'~*!()', size: 50 } : null, { requests: QUERY, upload: UPLOAD });
    await fixedWire(http, on).send(compiled, context());
    await sdkWire(fakeSdk() as any, http, on).send(compiled, context());
    assert.deepEqual(requests.splice(0).map(shape), [c.sent, c.sent], c.operation);
  }
  assert.equal(seen.facts['an ambient key and e-mail win over an explicit token'], true, 'why every option is given');
  assert.equal(seen.requests.length, catalog.operations.length);
});

test('a client that takes its settings from the environment, retries or goes elsewhere is stopped', async () => {
  const sent: HttpRequest[] = [], http = (status = 200, headers = {}) => ({ send: async (r: HttpRequest) => { sent.push(r); return { status, headers, body: 'provider-canary' }; } });
  const ambient = { CLOUDFLARE_API_TOKEN: 'ambient', CLOUDFLARE_API_KEY: 'ambient', CLOUDFLARE_EMAIL: 'ambient', CLOUDFLARE_BASE_URL: 'https://elsewhere.example/client/v4' };
  await sdkWire(fakeSdk(ambient) as any, http(), on).send(listZones, context());
  assert.deepEqual([sent.length, sent[0]!.url, sent[0]!.headers], [1, 'https://api.cloudflare.com/client/v4/zones?account.id=abc&page=1', { accept: 'application/json', authorization: 'Bearer lease-canary' }]);
  // Had an option been left out, the ambient one would have been used. That is refused too.
  const forgetful = (drop: string) => (o: any) => { const { [drop]: _, ...rest } = o; return fakeSdk(ambient)(rest); };
  for (const drop of ['apiToken', 'baseURL']) await assert.rejects(sdkWire(forgetful(drop) as any, http(), on).send(listZones, context()), /WRONG_/, drop);
  await assert.rejects(sdkWire(((o: any) => fakeSdk(ambient)({ fetch: o.fetch, baseURL: o.baseURL })) as any, http(), on).send(listZones, context()), /WRONG_CREDENTIAL/);
  assert.equal(sent.length, 1);

  for (const status of [429, 503]) { sent.length = 0; assert.equal((await sdkWire(fakeSdk({}, { retries: 2 }) as any, http(status), on).send(listZones, context())).status, status); assert.equal(sent.length, 1); }
  sent.length = 0;
  await assert.rejects(sdkWire(fakeSdk({}, { twice: true }) as any, http(), on).send(listZones, context()), /NESTED_RETRY/);
  assert.equal(sent.length, 1);

  const moved = await sdkWire(fakeSdk() as any, http(302, { location: 'https://elsewhere.example' }), on).send(listZones, context());
  assert.deepEqual([moved.status, sent.at(-1)!.redirect], [302, 'manual']);
  // An error of the client repeats the answer and the request. Neither gets out.
  const leaky = { send: async () => { throw Object.assign(new Error('reset'), { code: 'CONNECTION_RESET' }); } };
  await assert.rejects(sdkWire(fakeSdk() as any, leaky, on).send(listZones, context()), (e: any) => e.code === 'CONNECTION_RESET' && !/canary/.test(`${e.stack} ${JSON.stringify(e)}`));
  await assert.rejects(sdkWire((() => ({ get: async () => ({}) })) as any, http(), on).send(listZones, context()), /sent nothing/);
});

test('only the reviewed address can be called', async () => {
  assert.equal(checkUrl('https://api.cloudflare.com/client/v4/zones?a=1'), 'https://api.cloudflare.com/client/v4/zones?a=1');
  for (const bad of ['http://api.cloudflare.com/client/v4/zones', 'https://api.cloudflare.com.elsewhere.example/client/v4/zones', 'https://elsewhere.example/client/v4/zones', 'https://user:x@api.cloudflare.com/client/v4/zones', 'https://api.cloudflare.com:8443/client/v4/zones', 'https://api.cloudflare.com/client/v5/zones', 'https://api.cloudflare.com/client/v4/../../x', 'https://api.cloudflare.com/client/v4/%2e%2e/x', 'https://api.cloudflare.com/client/v4//x', 'https://API.cloudflare.com/client/v4/zones', 'https://api.cloudflare.com/client/v4/zones#x', 'https://127.0.0.1/client/v4/zones', 'zones', '']) assert.throws(() => checkUrl(bad), /WRONG_ORIGIN/, bad);
  const base = { method: 'GET', url: 'https://api.cloudflare.com/client/v4/zones', headers: { Authorization: 'Bearer t' }, body: null, redirect: 'manual' as const, signal: undefined, maxBytes: 1 };
  const never = { send: async () => { throw new Error('sent'); } };
  for (const bad of [{ headers: {} }, { headers: { authorization: 'Bearer other' } }, { headers: { authorization: 'Bearer t', 'X-Auth-Key': 'k' } }, { method: 'CONNECT' }]) await assert.rejects(singleOrigin(never, 't', { method: 'GET', url: base.url, body: null }, 'https://api.cloudflare.com/client/v4').send({ ...base, ...bad } as any), /WRONG_/);
});

test('a package is what its published digest says, or it is nothing', () => {
  const r = describeRelease(FILES, meta());
  assert.deepEqual(describeRelease(Object.fromEntries(Object.entries(FILES).reverse()), meta({ operations: [...meta().operations].reverse() })), r, 'the order does not matter');
  assert.equal(verifyRelease(r.manifest, FILES, r.digest).digest, r.digest);
  for (const none of [null, undefined, '', 'latest']) assert.throws(() => verifyRelease(r.manifest, FILES, none), /NO_INTEGRITY_PROOF/);
  assert.throws(() => verifyRelease({ ...r.manifest, version: '1.0.1' }, FILES, r.digest), /INTEGRITY/);
  assert.throws(() => verifyRelease(r.manifest, { ...FILES, 'src/core/refusal.ts': 'changed' }, r.digest), /INTEGRITY/);
  assert.throws(() => verifyRelease(r.manifest, { 'src/core/refusal.ts': 'export {};' }, r.digest), /INTEGRITY/);
  assert.throws(() => verifyRelease(r.manifest, { ...FILES, 'src/extra.ts': '' }, r.digest), /INTEGRITY/);
  const pin = (more: object) => ({ pins: [{ ...PIN, ...more }] });
  for (const bad of [pin({ version: '^5.2.0' }), pin({ version: 'latest' }), pin({ integrity: 'sha1-x' }), pin({ name: 'wrangler' }), pin({ source: 'https://elsewhere.example/x.tgz' }), { pins: [PIN, PIN] }, { commit: 'main' }, { version: '1.0' }, { state: { reads: [1], writes: 2 } }, { host: 'model-repository' }, { extra: 1 }]) assert.throws(() => describeRelease(FILES, meta(bad as any)), /INVALID_RELEASE/, JSON.stringify(bad));
  for (const path of ['../x', '/x', 'a//b', '.env', 'a b']) assert.throws(() => describeRelease({ [path]: '' }, meta()), /INVALID_RELEASE/, path);
});

test('the package holds only what the broker needs, and no way to the network', () => {
  const { files, modules } = buildGraph('src/cloudflare/architecture/broker-release/index.ts', (f) => readFileSync(f, 'utf8'), importsOf);
  assert.deepEqual(modules, ['node:async_hooks', 'node:crypto', 'node:util']);
  assert.ok(files.every((f) => /^src\/(core|cloudflare\/architecture)\//.test(f)), files.join('\n'));
  assert.ok(!files.some((f) => /simulator|scan\.ts|fake\.ts|generate\.ts|load\.ts/.test(f)));
  assert.throws(() => buildGraph('src/cloudflare/x.ts', () => "import '../product/pin.ts';", importsOf), /BUILD_GRAPH/);
  // The whole package can be described and checked as it is now.
  const texts = Object.fromEntries(files.map((f) => [f, readFileSync(f, 'utf8')])), r = describeRelease(texts, meta({ entry: 'src/cloudflare/architecture/broker-release/index.ts' })), v = verifyRelease(r.manifest, texts, r.digest);
  assert.equal(v.manifest.files.length, files.length);
  assert.doesNotThrow(() => verifyGraph(v, texts, importsOf));
  assert.throws(() => verifyGraph(v, { ...texts, [files[0]!]: '' }, importsOf), /INTEGRITY/, 'other text than was verified');
});

test('nothing reaches a provider without the host, the proof and every confirmation', () => {
  const built = release({ host: 'separate-package' }), all = gate(built), { host, policy, checklist, confirmations } = all;
  assert.equal(digestJson(checklist), CHECKLIST_DIGEST, 'a changed list needs a changed digest in the code, and so a review');
  const activation = activate(all);
  const other = describeRelease(FILES, meta({ host: 'separate-package' }));
  for (const [what, change, code] of [
    ['no host', { host: null }, /HOST_UNDECIDED/], ['this repository', { host: { ...host, host: 'model-repository' } }, /HOST_NOT_ALLOWED/], ['no proof', { release: other }, /NO_INTEGRITY_PROOF/], ['a copy', { release: { ...built } }, /NO_INTEGRITY_PROOF/],
    ['another host', { release: release() }, /built for another host/], ['no such operation', { release: release({ host: 'separate-package', operations: [] }) }, /not the one of the package/], ['a short list', { checklist: { ...checklist, items: checklist.items.slice(0, 1) } }, /not the reviewed one/], ['unreviewed', { catalog: compileCatalog([fragment], { ungated: true }) }, /review records/],
    ['another configuration', { configuration: configuration('aurora', { cacheMs: 1 }) }, /another configuration/], ['own review in capitals', { policy: { ...policy, author: 'Reviewer' } }, /cannot review/], ['own review', { policy: { ...policy, reviewers: ['author'] } }, /cannot review/],
    ['one missing', { confirmations: confirmations.slice(1) }, new RegExp(`${checklist.items[0].id} is not confirmed`)], ['an old one', { confirmations: confirmations.map((c: any) => ({ ...c, releaseDigest: '0'.repeat(64) })) }, /not confirmed for this package/],
    ['by somebody else', { confirmations: confirmations.map((c: any) => ({ ...c, confirmedBy: 'passer-by' })) }, /not confirmed/], ['an empty list', { checklist: { ...checklist, items: [] }, confirmations: [] }, /NOT_READY/], ['no policy', { policy: null }, /NOT_READY/],
  ] as [string, any, RegExp][]) assert.throws(() => activate({ ...all, ...change }), code, what);

  const sim = newSim(), http = { send: async () => { throw new Error('sent'); } }, wire = fixedWire(http, activation), own = { send: async () => { throw new Error('sent'); } };
  const start = (source: any, more: object = {}) => () => deploy(sim, 'aurora', { installed: built, ports: { source, ...more } });
  assert.doesNotThrow(start({ kind: 'provider', wire, activation }));
  for (const bad of [{ kind: 'provider', wire: own, activation }, { kind: 'provider', wire: fixedWire(http), activation }, { kind: 'provider', wire }, { kind: 'provider', wire, activation: { ...activation } }, { kind: 'live', wire }]) assert.throws(start(bad), /NOT_ACTIVATED/);
  assert.throws(() => deploy(sim, 'borealis', { installed: built, ports: { source: { kind: 'provider', wire, activation } } }), /NOT_ACTIVATED/, 'another project');
  assert.throws(start({ kind: 'simulated', wire: own }, { catalog: compileCatalog([fragment], { ungated: true }) }), /NOT_READY/);
  assert.throws(() => new Deployment(new Installation('x', sim.clock, ADAPTER, () => 0), {} as any), /NOT_INSTALLED/);
  assert.equal(sim.attempts.length, 0);
});

test('install, upgrade and roll back, and a refused step changes nothing', async () => {
  const file = read('upgrade.v1.json');
  const make = (m: any) => release(m);
  const sim = newSim(), releases = Object.fromEntries(Object.entries(file.releases).map(([k, m]) => [k, make(m)]));
  const d = deploy(sim, 'aurora', { installed: releases[file.start]! });
  for (const step of file.steps) {
    const before = d.installation.active;
    d.setOpen(step.openWrites ?? 0);
    const expected = { releaseDigest: releases[step.expected]!.digest, configurationDigest: step.configurationDigest ?? d.installation.running!.configurationDigest };
    const run = () => (step.action === 'rollback' ? d.installation.rollback(expected) : d.installation.upgrade(releases[step.to]!, configuration('aurora', step.configuration), expected));
    if (step.refused) { assert.throws(run, new RegExp(`Refusal: ${step.refused}`), step.name); assert.equal(d.installation.active, before, step.name); continue; }
    const receipt = run();
    assert.deepEqual([receipt.version, receipt.configurationRevision, d.installation.active!.epoch], [releases[step.to]!.manifest.version, step.configuration.revision, before!.epoch + 1], step.name);
  }
  assert.deepEqual(d.installation.receipts.map((r) => r.action), ['install', ...file.steps.filter((s: any) => !s.refused).map((s: any) => s.action)]);
});

test('an upgrade ends the sessions and continuations of the old package, and a rollback does not revive them', async () => {
  const sim = newSim({ extraDnsRecords: 5 }), v1 = release(), v2 = release({ version: '1.1.0' });
  const d = deploy(sim, 'aurora', { installed: v1 });
  const first = await d.call('dns.records', d.input(1, { page: { limit: 2 } }));
  d.installation.upgrade(v2, configuration('aurora', { revision: 2 }), d.installation.running!);
  const calls = sim.attempts.length;
  assert.deepEqual(said(await d.call('dns.records', d.input(2))), ['denied', 'DENIED', []]);
  const next = d.start(), session = d.session(next);
  assert.deepEqual(said(await d.call('dns.records', d.input(3), d.mine, next)), ['denied', 'DENIED', []]);
  assert.deepEqual(said(await d.call('dns.records', d.input(3, { page: { limit: 2, cursor: first.next } }), session, next)), ['denied', 'STALE', []]);
  assert.equal(sim.attempts.length, calls);
  assert.equal((await d.call('dns.records', d.input(4), session, next)).status, 'ok');
  d.installation.rollback(d.installation.running!);
  assert.deepEqual([d.installation.active!.release.digest, d.installation.active!.configuration.revision], [v1.digest, 1]);
  assert.deepEqual(said(await d.call('dns.records', d.input(5))), ['denied', 'DENIED', []], 'the first deployment stays closed');
  assert.deepEqual(said(await d.call('dns.records', d.input(5), session, next)), ['denied', 'DENIED', []]);
});

test('every refusal is recorded and sends nothing', async () => {
  const sim = newSim(), a = deploy(sim, 'aurora');
  const other = a.deployment.sessions.issue({ subject: 'agent', project: 'aurora', environment: 'preview', policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: FIXTURE_EPOCH + 1000 });
  const cases: [string, any, any, string][] = [['api.execute', a.input(), a.mine, 'DENIED'], ['dns.records', { ...a.input(), accountId: 'x' }, a.mine, 'INVALID'], ['dns.records', a.input(), { ...a.mine }, 'DENIED'], ['dns.records', a.input(), other, 'DENIED'], ['dns.records', { ...a.input(), target: 'ref_somebody-elses-0' }, a.mine, 'DENIED']];
  for (const [tool, input, who, code] of cases) assert.deepEqual(said(await a.call(tool, input, who)), ['denied', code, []], tool);
  assert.deepEqual([sim.attempts.length, a.audits.length, a.audits.every((x) => x.outcome!.attempts.length === 0)], [0, cases.length, true]);
  // A policy engine that answers for another session is not believed.
  const mixed = deploy(sim, 'aurora', { ports: { authorize: () => ({ ...scope('borealis'), subject: 'agent' }) } });
  assert.deepEqual(said(await mixed.call('dns.records')), ['denied', 'DENIED', []]);
  const broken = deploy(sim, 'aurora', { ports: { authorize: () => { throw new Error('secret-canary'); } } });
  assert.deepEqual(said(await broken.call('dns.records')), ['denied', 'DENIED', []]);
  const missing = deploy(sim, 'aurora', { values: { 'zone.id': '' } });
  assert.deepEqual(said(await missing.call('dns.records')), ['denied', 'DENIED', []]);
  const mute = deploy(sim, 'aurora', { ports: { audit: { begin: async () => { throw new Error('disk'); }, end: () => {} } } });
  assert.deepEqual(said(await mute.call('api.execute')), ['unavailable', 'UNAVAILABLE', ['audit-unavailable']]);
  assert.equal(sim.attempts.length, 0);
  assert.ok(!JSON.stringify([a.audits, broken.audits]).includes('canary'));
});

test('the proposal and the checklist can be read, and the proposal activates nothing', () => {
  const proposal = read('package.v1.json');
  assert.deepEqual([proposal.status, proposal.host], ['proposal', null]);
  const r = describeRelease(FILES, meta({ ...proposal.compatibility, node: proposal.node, pins: proposal.pins }));
  assert.equal(r.manifest.pins[0]!.integrity, read('sdk-observed.v1.json').package.integrity);
  assert.throws(() => activate({ host: proposal.host, release: r } as any), /HOST_UNDECIDED/);
  assert.ok(read('activation-checklist.v1.json').items.every((i: any) => i.proof.length > 10));
});

test('starting a deployment and passing a call through it cost little', async () => {
  const sim = newSim(), config = { cacheMs: 60_000 };
  const from = performance.now();
  for (let n = 0; n < 50; n++) deploy(sim, 'aurora', { config });
  const start = (performance.now() - from) / 50, d = deploy(sim, 'aurora', { config }), began = performance.now();
  for (let n = 1; n <= 200; n++) assert.equal((await d.call('dns.records', d.input(n))).status, 'ok');
  const each = (performance.now() - began) / 200;
  assert.equal(sim.attempts.length, 1);
  // Generous, so that a busy machine does not fail it. The document has the numbers seen.
  assert.ok(start < 50 && each < 25, `${start.toFixed(2)} ms to start, ${each.toFixed(2)} ms a call`);
  if (process.env['SHOW_COST']) console.log(`cost: ${start.toFixed(2)} ms to start, ${each.toFixed(2)} ms a cached call`);
});
