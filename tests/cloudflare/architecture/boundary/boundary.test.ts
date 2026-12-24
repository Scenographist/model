import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ManualClock } from '../../../../src/core/clock.ts';
import { deniedTargets, networkPolicy } from '../../../../src/net/guard.ts';
import { type AdapterManifest, ADAPTERS, type BrokerPort, checkCompatible, CORE, FakeBroker, type ProfileManifest, requireHost, type SessionFacts, SessionIssuer, type TraceEntry, type TrustedSession } from '../../../../src/cloudflare/architecture/boundary/index.ts';
import { type Exception, scanBoundary, scanManifest, scanSource } from '../../../../src/cloudflare/architecture/boundary/scan.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(`${root}${p}`, 'utf8'));
const contract = (name: string) => json(`contracts/cloudflare/architecture/boundary/${name}`);
const fixture = contract('trace.v1.json');
const [read, write] = fixture.calls;

const facts: SessionFacts = { subject: 'agent-1', project: 'scenographist', environment: 'development', policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Date.parse('2026-01-01T01:00:00Z') };
function setup(audit?: (e: TraceEntry) => void | Promise<void>) {
  const clock = new ManualClock();
  const issuer = new SessionIssuer(clock);
  const trace: TraceEntry[] = [];
  const broker = new FakeBroker({
    clock, holds: issuer.holds, audit: audit ?? ((e) => { trace.push(e); }),
    operations: { 'worker.inspect': { effect: 'read', fields: ['view'], answers: { scenographist: { 'ref_example-worker000000': { nameAlias: 'stage-api' } } } }, 'worker.deploy': { effect: 'write', fields: ['planRef', 'view'] } },
  });
  return { clock, issuer, trace, broker, session: issuer.issue(facts), signal: new AbortController().signal };
}

test('the fake completes one read and refuses one write, as the committed trace says', async () => {
  const s = setup();
  const port: BrokerPort = s.broker;
  for (const [i, c] of [read, write].entries()) {
    assert.deepEqual(await port.call(c.envelope, s.session, s.signal), c.result);
    assert.deepEqual(s.trace[i], c.trace);
  }
  assert.deepEqual(s.broker.outbound, []);
  assert.equal(networkPolicy(), 'deny-all');
  assert.deepEqual(deniedTargets(), [], 'nothing even tried');
});

test('a denial looks the same whatever the reason', async () => {
  const s = setup();
  const other = s.issuer.issue({ ...facts, project: 'other' });
  const ask = (tool: string, session: unknown, target = 'ref_example-worker000000') => s.broker.call({ tool, input: { ...read.envelope.input, target } }, session as TrustedSession, s.signal);
  const results = [await ask('worker.inspect', s.session, 'ref_someone-elses-0000000'), await ask('worker.inspect', other), await ask('worker.inspect', s.session, '__proto__'), await ask('worker.inspect', s.issuer.issue({ ...facts, project: 'constructor' }), 'name'), await ask('cloudflare.request', s.session), await ask('worker.deploy', s.session),
    await ask('worker.inspect', { ...facts }), await ask('worker.inspect', null), await ask('worker.inspect', setup().session)];
  assert.equal(new Set(results.map(({ auditId, ...r }) => JSON.stringify(r))).size, 1);
  assert.deepEqual(s.trace.map((t) => t.reason), ['target-not-granted', 'target-not-granted', 'target-not-granted', 'target-not-granted', 'unknown-operation', 'write-without-provider', 'no-session', 'no-session', 'no-session']);
});

test('a session ends, cannot be changed and needs valid facts', async () => {
  const s = setup();
  assert.throws(() => { (s.session as any).project = 'other'; }, TypeError);
  s.clock.advance(3_600_000);
  assert.equal((await s.broker.call(read.envelope, s.session, s.signal)).status, 'denied');
  for (const bad of [{ subject: '' }, { project: 'a b' }, { environment: 'staging' }, { credentialGeneration: -1 }, { expiresAt: NaN }]) assert.throws(() => s.issuer.issue({ ...facts, ...bad } as SessionFacts), /INVALID_SESSION/);
  assert.throws(() => s.issuer.issue(null as any), /INVALID_SESSION/);
});

test('a malformed envelope is refused without repeating it', async () => {
  const s = setup();
  for (const bad of [null, {}, { tool: 'worker.inspect', input: { requestId: 'canary' } }, { tool: 1, input: {} }, { tool: 'worker.inspect', input: Object.defineProperty({}, 'requestId', { enumerable: true, get: () => 'canary' }) }]) {
    await assert.rejects(s.broker.call(bad as any, s.session, s.signal), (e: Error) => /^INVALID/.test(e.message) && !e.message.includes('canary'));
  }
  assert.equal(s.trace.length, 0);
  const { input, tool } = read.envelope;
  for (const bad of [{ tool, input, approved: true }, { tool: 1, input }, { tool, input: { ...input, accountId: 'canary' } }, { tool, input: { ...input, v: 2 } }, { tool, input: { ...input, view: () => 'canary' } }]) {
    const r = await s.broker.call(bad as any, s.session, s.signal);
    assert.deepEqual([r.status, r.error?.code, r.requestId, s.trace.at(-1)?.reason], ['denied', 'INVALID', input.requestId, 'invalid-input']);
  }
  assert.equal((await s.broker.call(read.envelope, s.session, undefined as any)).error?.code, 'INVALID');
});

test('without an audit record there is no answer, and a cancelled call has none', async () => {
  for (const audit of [() => { throw new Error('disk full'); }, async () => { throw new Error('disk full'); }]) {
    const down = setup(audit);
    const r = await down.broker.call(read.envelope, down.session, down.signal);
    assert.deepEqual([r.status, r.warnings, r.data], ['unavailable', ['audit-unavailable'], undefined]);
  }
  const s = setup();
  const cancelled = await s.broker.call(read.envelope, s.session, AbortSignal.abort());
  assert.deepEqual([cancelled.status, cancelled.warnings, cancelled.data], ['unavailable', ['cancelled'], undefined]);
  assert.equal(s.trace.at(-1)!.decision, 'cancelled');
});

test('the port cannot be called without a trusted session', () => {
  // Checked by the compiler: an unused expectation is an error.
  const compile = (port: BrokerPort, signal: AbortSignal) => {
    // @ts-expect-error plain facts are not a session
    void port.call(read.envelope, facts, signal);
    // @ts-expect-error the signal is required
    void port.call(read.envelope, setup().session);
  };
  assert.equal(typeof compile, 'function');
});

const adapter: AdapterManifest = { kind: 'adapter', adapter: 'library', needsContract: '1.0' };
const profile: ProfileManifest = { kind: 'profile', project: 'scenographist', schema: 1, needsContract: '1.0' };

test('only versions that fit run together', () => {
  for (const name of ADAPTERS) checkCompatible(CORE, { ...adapter, adapter: name }, profile);
  checkCompatible({ ...CORE, contract: '1.4' }, { ...adapter, needsContract: '1.3' }, profile);
  for (const needsContract of ['2.0', '0.9', '1.1', '1', '01.0', '^1.0', '']) assert.throws(() => checkCompatible(CORE, { ...adapter, needsContract }, profile), /INCOMPATIBLE/, needsContract);
  assert.throws(() => checkCompatible(CORE, adapter, { ...profile, schema: 2 }), /INCOMPATIBLE: the core cannot read/);
  assert.throws(() => checkCompatible(CORE, adapter, { ...profile, needsContract: '2.0' }), /INCOMPATIBLE: the profile/);
  assert.throws(() => checkCompatible(CORE, { ...adapter, adapter: 'proxy' } as any, profile), /INCOMPATIBLE/);
  assert.throws(() => checkCompatible(CORE, { ...adapter, force: true } as any, profile), /INVALID_MANIFEST/);
  assert.throws(() => checkCompatible(CORE, { ...adapter, adapter: 'chatgpt-managed' } as any, profile), /INCOMPATIBLE/);
  for (const bad of [{ project: '' }, { project: 42 }, { schema: '1' }]) assert.throws(() => checkCompatible(CORE, adapter, { ...profile, ...bad } as any), /INVALID_MANIFEST/);
  for (const bad of [{ contract: 'latest' }, { host: 42 }, { profileSchemas: ['1'] }]) assert.throws(() => checkCompatible({ ...CORE, ...bad } as any, adapter, profile), /INVALID_MANIFEST/);
});

test('there is no host until the owner decides, and never this repository', () => {
  const decision = { host: 'separate-package' as const, decidedBy: 'owner', decidedOn: '2026-01-01', record: 'https://github.com/example/example/issues/1' };
  assert.equal(CORE.host, 'none');
  assert.throws(() => requireHost(null), /HOST_UNDECIDED/);
  assert.throws(() => requireHost({ ...decision, host: 'model-repository' }), /HOST_NOT_ALLOWED/);
  assert.throws(() => requireHost({ ...decision, decidedBy: '' }), /HOST_UNDECIDED/);
  for (const bad of [{ host: 'laptop' }, { host: undefined }, { decidedOn: '2026-99-99' }, { record: 'https://github.com/' }, { record: undefined }, { force: true }]) assert.throws(() => requireHost({ ...decision, ...bad } as any), /^Refusal: HOST_/);
  assert.throws(() => requireHost(undefined), /HOST_UNDECIDED/);
  assert.deepEqual(requireHost(decision), decision);
});

test('the scan names each way across the boundary', () => {
  const rules = (text: string) => scanSource(root, 'src/cloudflare/x/y/z.ts', text).map((f) => f.rule);
  const cases: readonly [string, string][] = [
    ["import http from 'node:https';", 'network-module'], ["import type { Socket } from 'node:net';", 'network-module'], ["export * from 'node:dns/promises';", 'network-module'],
    ["await import('node:http2');", 'network-module'], ["import { spawn } from 'node:child_process';", 'process-module'], ["import { Worker } from 'node:worker_threads';", 'process-module'],
    ["await fetch('x');", 'network-global'], ['const send = { fetch };', 'network-global'], ["new WebSocket('x');", 'network-global'],
    ["globalThis['fet' + 'ch']('x');", 'dynamic-code'], ["eval('1');", 'dynamic-code'], ["new Function('1');", 'dynamic-code'], ["require('x');", 'dynamic-code'],
    ['await import(name);', 'dynamic-import'], ["import x from 'left-pad';", 'package'], ["import x from 'http';", 'package'],
    ["import Cloudflare from 'cloudflare';", 'provider-package'], ["import type { D1Database } from '@cloudflare/workers-types';", 'provider-package'], ["import { env } from 'cloudflare:workers';", 'provider-package'], ["type T = import('cloudflare/resources').X;", 'provider-package'],
    ["import x from '../../../product/pin.ts';", 'product-import'], ["import x from '@scenographist/scene';", 'product-import'], ["import x from '../../../../../scenographist/worker/services/mcp/server.ts';", 'outside-import'], ["import x from '/srv/x.ts';", 'outside-import'],
    ["import x from '../../../net/guard.ts';", 'outside-import'],
    ['process.env.HOME;', 'environment'], ["process['env'];", 'environment'], ['const { env } = process;', 'environment'], ["process.getBuiltinModule('net');", 'environment'],
    ["const name = 'CLOUDFLARE_API_TOKEN';", 'shared-token'], ["read('/srv/x/.wrangler/config');", 'shared-token'], ['read(`${top}/.wrangler/config`);', 'shared-token'], ['read(`${top}/.env`);', 'shared-token'], ["const line = 'CLOUDFLARE_API_TOKEN=';", 'shared-token'], ["const k = 'CLOUDFLARE_GLOBAL_API_KEY';", 'shared-token'],
    ['/// <reference types="@cloudflare/workers-types" />', 'provider-package'], ['/// <reference path="../../../product/pin.ts" />', 'product-import'],
  ];
  for (const [text, rule] of cases) assert.deepEqual(rules(text), [rule], text);
  assert.deepEqual(rules("import { x } from '../../../core/digest.ts';\nimport { y } from '../w/v.ts';\nimport { readFileSync } from 'node:fs';\nconst a = { fetch: 1 }; a.fetch; type F = typeof fetch; process.argv;"), []);
  for (const fine of ['for (const module of list) use(module);', 'const { global } = scope; use(global);', 'function process() {}', 'class A { get fetch() { return 1; } }', 'const { fetch: send } = deps; send();', "import { setTimeout } from 'node:timers/promises';", "import { DatabaseSync } from 'node:sqlite';", 'process.exit(1);']) assert.deepEqual(rules(fine), [], fine);
});

test('the scan covers the shared core and the tests, and needs a real root', () => {
  const dir = mkdtempSync(join(tmpdir(), 'boundary-'));
  try {
    const put = (f: string, text: string) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); };
    assert.throws(() => scanBoundary(dir), /no connector code/);
    put('src/cloudflare/a/b/c.ts', "import { get } from '../../../core/http.ts'; get();");
    put('src/core/http.ts', "import https from 'node:https'; export const get = () => fetch(process.env.X);");
    put('tests/cloudflare/a.test.ts', "import Cloudflare from 'cloudflare'; fetch('x');");
    assert.deepEqual(scanBoundary(dir).map((f) => [f.file, f.rule]), [['src/core/http.ts', 'network-module'], ['src/core/http.ts', 'network-global'], ['src/core/http.ts', 'environment'], ['tests/cloudflare/a.test.ts', 'provider-package']]);
  } finally { rmSync(dir, { recursive: true }); }
});

test('this repository does not cross the boundary, and every exception is used', () => {
  const exceptions = contract('exceptions.v1.json') as Exception[];
  assert.deepEqual(scanBoundary(root, exceptions), []);
  const all = scanBoundary(root);
  const present = (file: string) => { try { readFileSync(`${root}${file}`); return true; } catch { return false; } };
  for (const e of exceptions) if (present(e.file)) assert.ok(all.some((f) => f.file === e.file && f.rule === e.rule), `${e.file} no longer needs its exception`);
  const reachesScan = /['"][^'"]*\/scan\.ts['"]/;
  assert.ok(!reachesScan.test(readFileSync(`${root}src/cloudflare/architecture/boundary/index.ts`, 'utf8')), 'the scan stays out of the interface');
});

test('no provider package and no runtime dependency is installed', () => {
  assert.deepEqual([scanManifest(json('package.json')), scanManifest(json('package-lock.json'))], [[], []]);
  assert.deepEqual(scanManifest({ devDependencies: { wrangler: '4.171.1' }, dependencies: { zod: '1' }, packages: { '': {}, 'node_modules/a/node_modules/cloudflare': {} } }), ['cloudflare: provider package', 'wrangler: provider package', 'zod: runtime dependency']);
  assert.deepEqual(scanManifest({ devDependencies: { sdk: 'npm:cloudflare@5.2.0' }, bundleDependencies: ['wrangler'], packages: { 'node_modules/x': { name: '@cloudflare/y' } } }), ['@cloudflare/y: provider package', 'cloudflare: provider package', 'wrangler: provider package']);
});
