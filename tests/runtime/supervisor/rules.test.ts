// What can be shown without starting anything, on any machine.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { ManualClock, systemClock } from '../../../src/core/clock.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { BackendError } from '../../../src/runtime/backend.ts';
import { WORKER_PROTOCOL, workerBackend } from '../../../src/runtime/backends/worker/backend.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { sealProfile } from '../../../src/runtime/profile.ts';
import { buildDigestOf, checkLaunch, type Launch, launchDigestOf, treeDigest } from '../../../src/runtime/supervisor/launch.ts';
import { linux, type Plan, seatbeltRules } from '../../../src/runtime/supervisor/platform.ts';
import { type Findings, isolationProblems, Supervisor } from '../../../src/runtime/supervisor/process.ts';
import { type FakeHandler, fakeTransport, type HttpResponse, socketTransport } from '../../../src/runtime/transport.ts';
import { fixtureGrant, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { workerRig } from '../../../src/testing/native-worker.ts';
import { refusal } from './helpers.ts';

const signal = AbortSignal.timeout(50_000);
const base = workerRig().launch;

test('a launch holds no secret, loader switch, foreign device or relative path', () => {
  assert.doesNotThrow(() => checkLaunch(base));
  const refused: Partial<Launch>[] = [
    { env: { HF_TOKEN: 'x' } }, { env: { AWS_SECRET_ACCESS_KEY: 'x' } }, { env: { HTTPS_PROXY: 'x' } }, { env: { LD_PRELOAD: 'x' } }, { env: { DYLD_INSERT_LIBRARIES: 'x' } }, { env: { PYTHONPATH: 'x' } }, { env: { NODE_OPTIONS: 'x' } }, { env: { lower: 'x' } },
    { devices: ['/dev/sda'] }, { devices: ['/dev/nvidia0/../sda'] }, { devices: ['/dev/nvidia0', '/dev/nvidia0'] }, { args: ['a\0b'] },
    { program: { ...base.program, path: 'node' } }, { program: { ...base.program, path: '/usr/../bin/node' } }, { program: { ...base.program, sha256: 'x' } },
    { support: [{ ...base.support[0]!, name: '../x' }] }, { support: [{ ...base.support[0]!, name: 'program' }] }, { support: [base.support[0]!, base.support[0]!] },
    ...['/', '/etc', '/usr/lib', '/home', '/proc/1/root'].map((path) => ({ trees: [{ path, digest: 'a'.repeat(64) }] })), { limits: { ...base.limits, memoryBytes: 0 } }, { limits: { ...base.limits, lifetimeMs: Infinity } },
  ];
  for (const change of refused) assert.throws(() => checkLaunch({ ...base, ...change }), { code: 'LAUNCH_REFUSED' }, JSON.stringify(change));
  for (const name of ['AWS_ACCESS_KEY_ID', 'OPENAI_KEY', 'HF_AUTH', 'SSH_AUTH_SOCK', 'GPG_PASSPHRASE']) assert.throws(() => checkLaunch({ ...base, env: { [name]: 'x' } }), { code: 'LAUNCH_REFUSED' }, name);
  for (const path of [['', 'home', 'me', 'python'].join('/'), '/root/py/env']) assert.throws(() => checkLaunch({ ...base, trees: [{ path, digest: 'a'.repeat(64) }] }), { code: 'LAUNCH_REFUSED' }, path);
  assert.doesNotThrow(() => checkLaunch({ ...base, devices: ['/dev/nvidia0', '/dev/nvidiactl', '/dev/nvidia-uvm'], trees: [{ path: '/opt/sceno/python', digest: 'a'.repeat(64) }], env: { HF_HUB_OFFLINE: '1' } }));
});

test('the digests name what runs and how, and no path of this machine', () => {
  const moved = { ...base, program: { ...base.program, path: '/elsewhere/node' }, support: base.support.map((s) => ({ ...s, path: '/elsewhere/w.mjs' })) };
  assert.deepEqual([buildDigestOf(moved), launchDigestOf(moved)], [buildDigestOf(base), launchDigestOf(base)]);
  assert.equal(buildDigestOf({ ...base, support: [] }), base.program.sha256);
  for (const change of [{ program: { ...base.program, sha256: 'b'.repeat(64) } }, { support: [{ ...base.support[0]!, sha256: 'b'.repeat(64) }] }, { trees: [{ path: '/opt/a/b', digest: 'b'.repeat(64) }] }]) assert.notEqual(buildDigestOf({ ...base, ...change }), buildDigestOf(base));
  for (const change of [{ args: [...base.args, 'x'] }, { env: { A: '1' } }, { devices: ['/dev/nvidia0'] }, { limits: { ...base.limits, tasks: 65 } }]) assert.notEqual(launchDigestOf({ ...base, ...change }), launchDigestOf(base));
});

test('a runtime folder is named by all that is in it', async (t) => {
  const make = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'sceno-tree-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'lib'));
    writeFileSync(join(dir, 'lib/a.py'), 'a', { mode: 0o644 });
    symlinkSync('a.py', join(dir, 'lib/b.py'));
    return dir;
  };
  const first = make(), digest = await treeDigest(first, signal);
  assert.equal(await treeDigest(make(), signal), digest);
  const changes: ((d: string) => void)[] = [(d) => writeFileSync(join(d, 'lib/a.py'), 'b'), (d) => writeFileSync(join(d, 'extra'), ''), (d) => mkdirSync(join(d, 'empty')), (d) => chmodSync(join(d, 'lib/a.py'), 0o755), (d) => { rmSync(join(d, 'lib/b.py')); symlinkSync('./a.py', join(d, 'lib/b.py')); }];
  for (const change of changes) { const d = make(); change(d); assert.notEqual(await treeDigest(d, signal), digest, String(change)); }
  const out = make();
  symlinkSync('/etc/passwd', join(out, 'p'));
  assert.equal(await refusal(treeDigest(out, signal)), 'RUNTIME_MISMATCH');
  const open = make();
  chmodSync(join(open, 'lib/a.py'), 0o666);
  assert.equal(await refusal(treeDigest(open, signal)), 'RUNTIME_MISMATCH');
  assert.equal(await refusal(treeDigest(join(first, 'none'), signal)), 'RUNTIME_MISSING');
});

test('one bad finding is enough to refuse', () => {
  const good: Findings = { environment: ['HOME'], interfaces: [], network: ['ENETUNREACH', 'EAFNOSUPPORT'], visible: 0, writable: 0, capabilities: '0000000000000000', noNewPrivileges: '1', processes: 2, inherited: 0, listens: true };
  const ask = (change: Partial<Findings>, platform: 'bubblewrap' | 'seatbelt' = 'bubblewrap'): string[] => isolationProblems({ ...good, ...change }, { GIVEN: '1' }, platform);
  assert.deepEqual(ask({}), []);
  assert.deepEqual(ask({ environment: ['HOME', 'GIVEN'] }), []);
  const cases: [Partial<Findings>, string][] = [
    [{ environment: ['AWS_PROFILE'] }, 'environment-leak'], [{ interfaces: ['eth0'] }, 'network-interface'], [{ visible: 1 }, 'host-files-visible'], [{ writable: 1 }, 'host-writable'],
    [{ capabilities: '0000000000000001' }, 'privileges'], [{ capabilities: null }, 'privileges'], [{ noNewPrivileges: '0' }, 'privileges'], [{ processes: 3 }, 'host-processes-visible'], [{ processes: null }, 'host-processes-visible'], [{ inherited: 1 }, 'descriptor-leak'], [{ listens: false }, 'no-private-socket'],
    ...(['timeout', 'connected', 'ECONNREFUSED', 'EHOSTUNREACH', 'EAFNOSUPPORT'].map((n) => [{ network: [n, 'ENETUNREACH'] }, 'network-reachable'] as [Partial<Findings>, string])), [{ network: ['ENETUNREACH', 'timeout'] }, 'network-reachable'], [{ network: [] }, 'network-reachable'],
  ];
  for (const [change, problem] of cases) assert.deepEqual(ask(change), [problem], JSON.stringify(change));
  // macOS has no such namespaces. What it can show must still hold.
  assert.deepEqual(ask({ capabilities: null, noNewPrivileges: null, processes: null, interfaces: ['en0'], network: ['EPERM', 'EPERM'] }, 'seatbelt'), []);
  assert.deepEqual(ask({ network: ['timeout', 'EPERM'] }, 'seatbelt'), ['network-reachable']);
  assert.ok(ask({ environment: undefined as never, network: undefined as never }).length >= 2);
});

test('the rules name everything they allow', () => {
  const pin = (name: string) => ({ name, path: `/opt/x/${name}`, fd: 9 });
  const plan: Plan = { dir: '/tmp/sceno-rt-x', program: pin('server'), support: [pin('w.py')], model: [pin('m.gguf')], trees: ['/opt/py'], devices: ['/dev/nvidia0'], args: ['{socket}', '{model}/m.gguf', '{support:w.py}', '$(id)'], env: { A: '{model}' }, limits: { ...base.limits, strictMemory: true } };
  const { args, env, fds } = linux.command(plan), text = args.join(' ');
  assert.deepEqual([env, fds], [{}, [9, 9, 9]]);
  for (const part of ['--unshare-net', '--unshare-pid', '--unshare-user', '--disable-userns', '--cap-drop ALL', '--die-with-parent', '--clearenv', '--remount-ro /', '--pdeathsig KILL', `--data=${base.limits.memoryBytes}`, '--dev-bind /dev/nvidia0 /dev/nvidia0', '--setenv A /model']) assert.ok(text.includes(part), part);
  assert.deepEqual(args.slice(args.lastIndexOf('--') + 1), ['/runtime/program', '/run/sceno/rpc.sock', '/model/m.gguf', '/runtime/w.py', '$(id)']);
  assert.ok(!text.includes('/opt/x'), 'only descriptors are given');
  // A program inside a runtime folder starts from there.
  const inside = linux.command({ ...plan, program: { ...pin('x'), path: '/opt/py/bin/python3' } }).args;
  assert.ok(inside.includes('/opt/py/bin/python3'));

  const rules = seatbeltRules(plan);
  assert.match(rules, /^\(version 1\)\n\(deny default\)/);
  assert.ok(!/network-outbound|\(allow network\*|\(allow default|\(allow file-read\*\)/.test(rules));
  assert.ok(rules.includes('"/opt/x/m.gguf"') && !rules.includes('/Users'));
  assert.throws(() => seatbeltRules({ ...plan, trees: ['/a") (allow default) ("'] }));
});

test('a system without a sandbox starts nothing', async () => {
  const r = workerRig({ platform: null });
  assert.equal(await refusal(r.gateway.load()), 'ISOLATION_UNAVAILABLE');
  const bare = workerRig({ platform: { ...linux, missing: () => ['/usr/bin/bwrap'], command: () => { throw new Error('must not be asked'); } } });
  assert.equal(await refusal(bare.gateway.load()), 'ISOLATION_UNAVAILABLE');
  assert.deepEqual(bare.supervisor.receipts.map((x) => x.codes), [['ISOLATION_UNAVAILABLE']]);
});

test('another program, launch or memory limit than the grant names is not started', async () => {
  const cases: [string, Parameters<typeof workerRig>[0]][] = [
    ['ARTIFACT_REFUSED', { profile: { runtime: { name: 'no-weight-worker', version: '1', buildDigest: 'c'.repeat(64) } } }],
    ['ARTIFACT_REFUSED', { grant: { runtime: { name: 'no-weight-worker', version: '1', buildDigest: buildDigestOf(base), launchDigest: 'c'.repeat(64) } } }],
    ['NOT_AUTHORIZED', { limits: { memoryBytes: 2 ** 40 } }],
    ['ARTIFACT_REFUSED', { launch: { support: [{ ...base.support[0]!, sha256: 'd'.repeat(64) }] } }],
  ];
  for (const [code, options] of cases) {
    const r = workerRig({ ...options, platform: { ...linux, command: () => { throw new Error('must not start'); }, missing: () => [] } });
    assert.equal(await refusal(r.gateway.load()), code);
    assert.equal(r.backend.process, null);
  }
});

test('the caller can tell a missing runtime, a wrong file, lost time and a missing right apart', async () => {
  for (const [reason, code] of [['RUNTIME_MISSING', 'RUNTIME_UNAVAILABLE'], ['START_FAILED', 'RUNTIME_UNAVAILABLE'], ['RUNTIME_MISMATCH', 'ARTIFACT_REFUSED'], ['ARTIFACT_MISMATCH', 'ARTIFACT_REFUSED'], ['START_TIMEOUT', 'START_TIMEOUT'], ['ADMISSION_REVOKED', 'NOT_AUTHORIZED']] as const) {
    const supervisor = new Supervisor({ clock: systemClock, platform: linux });
    supervisor.start = () => Promise.reject(new Refusal(reason, 'a detail that stays inside'));
    const e = await workerRig({ supervisor }).gateway.load().then(() => null, (x: unknown) => x);
    assert.ok(e instanceof Refusal && !JSON.stringify(e).includes('inside') && !e.message.includes('inside'));
    assert.equal(e.code, code, reason);
  }
});

describe('event streams', () => {
  const body = (...parts: (string | Uint8Array)[]): FakeHandler => () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: parts });
  const read = async (handler: FakeHandler, limits = { requestBytes: 1024, responseBytes: 4096 }): Promise<unknown> => {
    const out: unknown[] = [];
    try { for await (const e of fakeTransport('inproc:x', handler, limits).events({ method: 'POST', path: '/x', body: {} }, signal)) out.push(e); return out; } catch (e) { assert.ok(e instanceof BackendError); return e.failure; }
  };
  it('reads values split at any byte', async () => {
    const whole = Buffer.from(': hello\r\n\r\ndata: {"a":"é"}\r\n\r\ndata:{"b":\ndata: 2}\n\ndata: [DONE]\n\nafter');
    for (let i = 0; i <= whole.length; i++) assert.deepEqual(await read(body(whole.subarray(0, i), whole.subarray(i))), [{ a: 'é' }, { b: 2 }], String(i));
  });
  it('refuses what is cut off, not JSON, not events or too much', async () => {
    const head = (over: Partial<HttpResponse>): FakeHandler => () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: ['data: [DONE]\n\n'], ...over });
    assert.deepEqual(await read(head({})), []);
    const cases: [FakeHandler, string][] = [
      [body('data: {"a":1}\n\n'), 'PROTOCOL_ERROR'], [body(''), 'PROTOCOL_ERROR'], [body('data: {\n\n'), 'PROTOCOL_ERROR'], [body('data: {"a":1,"a":2}\n\n'), 'PROTOCOL_ERROR'], [body('event: error\ndata: {}\n\n'), 'PROTOCOL_ERROR'],
      [body(Buffer.from([0x64, 0xff, 0x0a])), 'PROTOCOL_ERROR'], [body(`data: "${'x'.repeat(5000)}"\n\n`), 'RESPONSE_TOO_LARGE'], [head({ status: 307 }), 'REDIRECT_REFUSED'], [head({ status: 503 }), 'RUNTIME_UNAVAILABLE'], [head({ status: 400 }), 'PROTOCOL_ERROR'],
      [head({ headers: { 'content-type': 'application/json' } }), 'PROTOCOL_ERROR'],
    ];
    for (const [handler, code] of cases) assert.equal(await read(handler), code);
    assert.equal(await read(body('data: ', 'x'.repeat(2 * 1024 ** 2)), { requestBytes: 1024, responseBytes: 8 * 1024 ** 2 }), 'RESPONSE_TOO_LARGE');
  });
});

describe('the worker protocol, against a fake', () => {
  const profile = fixtureProfile({ runtime: { ...fixtureProfile().runtime, name: 'w', version: '1' } }), runtime = { name: 'w', version: '1' }, schema = WORKER_PROTOCOL;
  type Answers = Partial<Record<'health' | 'identity' | 'count' | 'idle', (body: { id: string }) => unknown>> & { generate?: (id: string) => object[] };
  function setup(a: Answers = {}) {
    const paths: string[] = [], clock = new ManualClock();
    const handler: FakeHandler = ({ path, body }) => {
      paths.push(path);
      const id = (body as { id: string } | undefined)?.id ?? '', part = path.slice('/v1/'.length) as keyof Answers;
      if (part === 'generate') return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: [...(a.generate?.(id) ?? [{ id, n: 0, type: 'text', text: 'hi' }, { id, n: 1, type: 'end', stopReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }]).map((e) => `data: ${JSON.stringify(e)}\n\n`), 'data: [DONE]\n\n'] };
      const normal = { health: { schema, state: 'ready', failure: null }, identity: { schema, runtime, identity: profile.identity, capabilities: { structuredOutput: true, images: false, kvBytesPerToken: 8 } }, count: { schema, id, inputTokens: 1 }, idle: { schema, active: 0 } }[part];
      return { status: 200, headers: { 'content-type': 'application/json' }, body: [JSON.stringify(a[part]?.({ id }) ?? normal)] };
    };
    const backend = workerBackend({ transport: fakeTransport(profile.endpoint, handler), runtime, clock });
    const gateway = new Gateway({ profile, backend, grant: fixtureGrant(sealProfile(profile).digest, clock.now()), epoch: () => 1, deviceBytes: 1_000_000, clock });
    return { gateway, paths };
  }
  const ask = async (a: Answers): Promise<string> => { const { gateway } = setup(a); await gateway.load(); const r = await gateway.generate({ prompt: 'p', output: { kind: 'text' } }); return r.ok ? 'OK' : r.code; };

  it('answers', async () => assert.equal(await ask({}), 'OK'));
  it('refuses a worker that does not fit, before any prompt', async () => {
    const identity = (over: object) => () => ({ schema, runtime, identity: { ...profile.identity, ...over }, capabilities: { structuredOutput: true, images: false, kvBytesPerToken: 8 } });
    const cases: [Answers, string][] = [
      [{ health: () => ({ schema, state: 'loading', failure: null }) }, 'RUNTIME_UNAVAILABLE'], [{ health: () => ({ schema, state: 'failed', failure: 'OUT_OF_MEMORY' }) }, 'OUT_OF_MEMORY'], [{ health: () => ({ schema: 'other', state: 'ready', failure: null }) }, 'PROTOCOL_ERROR'],
      ...(['modelDigest', 'tokenizerDigest', 'chatTemplateDigest'] as const).map((k) => [{ identity: identity({ [k]: 'e'.repeat(64) }) }, 'IDENTITY_MISMATCH'] as [Answers, string]),
      [{ identity: identity({ contextTokens: 32 }) }, 'IDENTITY_MISMATCH'], [{ identity: () => ({ schema, runtime: { name: 'other', version: '1' }, identity: profile.identity, capabilities: { structuredOutput: true, images: false, kvBytesPerToken: 8 } }) }, 'IDENTITY_MISMATCH'],
    ];
    for (const [a, code] of cases) { const s = setup(a); assert.equal(await refusal(s.gateway.load()), code); assert.ok(!s.paths.includes('/v1/count') && !s.paths.includes('/v1/generate')); }
  });
  it('refuses answers to another request, out of order or with unknown parts', async () => {
    const end = (id: string, n: number, more: object = {}) => ({ id, n, type: 'end', stopReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 }, ...more });
    const other = '0'.repeat(36);
    for (const generate of [(id: string) => [end(id, 1)], () => [end(other, 0)], (id: string) => [end(id, 0), end(id, 1)], (id: string) => [{ id, n: 0, type: 'text', text: 'a' }, { id, n: 0, type: 'text', text: 'a' }], (id: string) => [end(id, 0, { x: 1 })], () => []]) assert.equal(await ask({ generate }), 'PROTOCOL_ERROR');
    assert.equal(await ask({ count: () => ({ schema, id: other, inputTokens: 1 }) }), 'PROTOCOL_ERROR');
    assert.equal(await ask({ generate: (id) => [{ id, n: 0, type: 'failed', failure: 'OUT_OF_MEMORY' }] }), 'OUT_OF_MEMORY');
  });
  it('speaks only to a fake or to a process that the supervisor started', () => {
    assert.throws(() => workerBackend({ transport: socketTransport('unix:/run/x.sock'), runtime, clock: systemClock }), (e) => e instanceof Refusal && e.code === 'LIVE_BACKEND_DISABLED');
    assert.throws(() => socketTransport('owned:x'), { code: 'ENDPOINT_REFUSED' });
  });
});
