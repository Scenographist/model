import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { linux, type Platform } from '../../../src/runtime/supervisor/platform.ts';
import { MAX_CRASHES, proveIsolation, Supervisor } from '../../../src/runtime/supervisor/process.ts';
import { systemClock } from '../../../src/core/clock.ts';
import { workerRig, type WorkerRigOptions } from '../../../src/testing/native-worker.ts';
import { NEEDS_SANDBOX, refusal, running, until } from './helpers.ts';

installNetworkGuard('local-only', { relax: true });
const text = { kind: 'text' } as const;
let made = 0;
/** A name of its own for each rig, which its command line then holds through the identity. */
const rig = (o: WorkerRigOptions = {}) => workerRig({ name: `t${process.pid}-${++made}`, ...o });
const events = (s: Supervisor): string[] => s.receipts.map((r) => (r.codes.length ? `${r.event}:${r.codes.join('+')}` : r.event));

describe('a real process with no model', { skip: NEEDS_SANDBOX, concurrency: 3 }, () => {
  it('is proven, started, asked, and gone afterwards', async () => {
    const r = rig();
    await r.gateway.load();
    const pid = r.backend.process!.pid!;
    const a = await r.gateway.generate({ prompt: 'one two', output: text }), b = await r.gateway.generate({ prompt: 'one two', output: text });
    assert.ok(a.ok && b.ok);
    assert.deepEqual([a.output, a.record.evidence, a.record.usage], [b.output, 'synthetic', { inputTokens: 2, outputTokens: 1 }]);
    const json = await r.gateway.generate({ prompt: 'q', output: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } } } });
    assert.ok(json.ok);
    assert.ok(r.backend.process!.peakBytes > 1024 ** 2);
    await r.gateway.unload();
    assert.deepEqual([r.gateway.state, r.backend.process!.state, linux.usage(pid)], ['closed', 'stopped', null]);
    assert.deepEqual(events(r.supervisor), ['isolation-proven', 'started', 'ready', 'ended:requested']);
  });

  it('sees no network, no host file, no other process and no secret', async () => {
    process.env['SCENO_TEST_TOKEN'] = 'secret';
    try {
      const { launch } = rig(), { problems, found } = await proveIsolation(launch, linux, AbortSignal.timeout(20_000));
      assert.deepEqual(problems, []);
      assert.equal(found!.network[0], 'ENETUNREACH');
      assert.ok(!found!.environment.includes('SCENO_TEST_TOKEN'));
    } finally { delete process.env['SCENO_TEST_TOKEN']; }
  });

  it('does not start when one part of the sandbox is taken away', async () => {
    const without = (...drop: string[]): Platform => ({ ...linux, command: (plan) => { const c = linux.command(plan); return { ...c, args: c.args.filter((a) => !drop.includes(a)) }; } });
    for (const [flag, problem] of [['--unshare-net', 'network-'], ['--unshare-pid', 'host-processes-visible']] as const) {
      const r = rig({ platform: without(flag) });
      assert.equal(await refusal(r.gateway.load()), 'ISOLATION_UNAVAILABLE');
      assert.match(events(r.supervisor).join(), new RegExp(`^refused:ISOLATION_UNPROVEN.*${problem}`), flag);
      assert.equal(r.backend.process, null);
    }
    const open: Platform = { ...linux, command: (plan) => { const c = linux.command(plan), i = c.args.indexOf('--proc'); return { ...c, args: [...c.args.slice(0, i), '--ro-bind', '/etc', '/etc', '--ro-bind', plan.dir, plan.dir, ...c.args.slice(i)] }; } };
    const r = rig({ platform: open });
    assert.equal(await refusal(r.gateway.load()), 'ISOLATION_UNAVAILABLE');
    assert.match(events(r.supervisor).join(), /host-files-visible/);
  });

  const failures: [string, string, string, RegExp][] = [
    ['oom', 'OUT_OF_MEMORY', 'closed', /ended:memory$/], ['crash', 'RUNTIME_UNREACHABLE', 'closed', /ended:crashed$/], ['stall', 'WALL_BUDGET_EXCEEDED', 'closed', /ended:requested$/],
    ['deaf', 'WALL_BUDGET_EXCEEDED', 'closed', /ended:requested$/], ['flood', 'RESPONSE_TOO_LARGE', 'closed', /ended:requested$/], ['malformed', 'PROTOCOL_ERROR', 'closed', /ended:requested$/],
    ['late', 'PROTOCOL_ERROR', 'closed', /ended:requested$/], ['skip', 'PROTOCOL_ERROR', 'closed', /ended:requested$/], ['cut', 'RUNTIME_UNREACHABLE', 'closed', /ended:requested$/],
    ['redirect', 'REDIRECT_REFUSED', 'closed', /ended:requested$/], ['unsupported', 'HARDWARE_UNSUPPORTED', 'closed', /ended:requested$/],
  ];
  for (const [mode, code, state, last] of failures) it(`${mode}: ${code}, and nothing is left`, async () => {
    const r = rig({ mode });
    await r.gateway.load();
    const pid = r.backend.process!.pid!, a = await r.gateway.generate({ prompt: 'secret words', output: text, maxWallMs: 1500 });
    assert.deepEqual([a.ok, !a.ok && a.code, r.gateway.state, linux.usage(pid)], [false, code, state, null]);
    assert.match(events(r.supervisor).join(), last);
    // No other runtime is tried.
    assert.equal(r.supervisor.receipts.filter((x) => x.event === 'started').length, 1);
    assert.ok(!JSON.stringify(r.supervisor.receipts).includes('secret'));
  });

  const refusals: [string, WorkerRigOptions, string, RegExp][] = [
    ['the process ends at once', { mode: 'exit' }, 'RUNTIME_UNREACHABLE', /ended:crashed/],
    ['it never listens', { mode: 'silent', limits: { startMs: 1500 } }, 'RUNTIME_UNAVAILABLE', /refused:START_TIMEOUT$/],
    ['its socket is a link', { mode: 'link', limits: { startMs: 1500 } }, 'RUNTIME_UNAVAILABLE', /refused:START_TIMEOUT$/],
    ['it says that it failed', { mode: 'failed' }, 'HARDWARE_UNSUPPORTED', /ended:requested/],
    ['it serves another model', { mode: 'impostor' }, 'IDENTITY_MISMATCH', /ended:requested$/],
    ['too much memory before it is ready', { mode: 'silent', limits: { memoryBytes: 1024 ** 2, startMs: 5000 } }, 'OUT_OF_MEMORY', /ended:memory/],
    ['too many threads', { mode: 'silent', limits: { tasks: 1, startMs: 5000 } }, 'RUNTIME_UNREACHABLE', /ended:tasks/],
    ['its time is over', { mode: 'silent', limits: { lifetimeMs: 200, startMs: 5000 } }, 'RUNTIME_UNREACHABLE', /ended:lifetime/],
  ];
  for (const [name, options, code, log] of refusals) it(`does not become ready when ${name}`, async () => {
    const r = rig(options);
    assert.equal(await refusal(r.gateway.load()), code);
    assert.match(events(r.supervisor).join(), log);
    assert.equal(r.gateway.state, 'closed');
  });

  it('waits for a slow start', async () => { const r = rig({ mode: 'slow' }); await r.gateway.load(); await r.gateway.unload(); assert.equal(r.gateway.state, 'closed'); });

  it('a caller can cancel, and the process can then answer again', async () => {
    const r = rig({ mode: 'stall' });
    await r.gateway.load();
    const stop = new AbortController(), asked = r.gateway.generate({ prompt: 'p', output: text, signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    const a = await asked;
    assert.deepEqual([!a.ok && a.code, r.gateway.state, r.backend.process!.state], ['CANCELLED', 'ready', 'running']);
    // The next count waits until the worker says that it is idle.
    const again = await r.gateway.generate({ prompt: 'p', output: text, maxWallMs: 300 });
    assert.equal(!again.ok && again.code, 'WALL_BUDGET_EXCEEDED');
    assert.equal(r.gateway.state, 'closed');
  });

  it('a log full of prompts is counted and dropped', async () => {
    const r = rig({ mode: 'log' });
    await r.gateway.load();
    assert.ok((await r.gateway.generate({ prompt: 'secret words', output: text })).ok);
    await r.gateway.unload();
    assert.ok(r.supervisor.receipts.at(-1)!.logBytes! > 1_000_000);
    assert.ok(!JSON.stringify(r.supervisor.receipts).includes('secret'));
  });

  it('a grant taken back stops the next request and ends the process', async () => {
    const r = rig();
    await r.gateway.load();
    r.authority.revoke();
    assert.equal(await refusal(r.gateway.generate({ prompt: 'p', output: text })), 'ADMISSION_REVOKED');
    assert.deepEqual([r.gateway.state, r.backend.process!.state], ['closed', 'stopped']);
  });

  it('the backend asks for permission itself, so that nobody can go around the gateway', async () => {
    const r = rig(), signal = AbortSignal.timeout(20_000);
    r.authority.stop(true);
    await assert.rejects(r.backend.load(r.profile, signal), { failure: 'NOT_AUTHORIZED' });
    assert.deepEqual([events(r.supervisor), r.backend.process], [[], null]);
    const live = rig();
    await live.backend.load(live.profile, signal);
    live.authority.stop(true);
    await assert.rejects(live.backend.countTokens('p', signal), { failure: 'NOT_AUTHORIZED' });
    await assert.rejects(live.backend.load(live.profile, signal), { failure: 'PROTOCOL_ERROR' });
    assert.deepEqual(await live.backend.unload(signal), { released: true });
  });

  it('two processes cannot have one name, and one that ended can be started again', async () => {
    const supervisor = new Supervisor({ clock: systemClock }), name = `t${process.pid}-same`;
    const [a, b] = [rig({ supervisor, name }), rig({ supervisor, name })];
    const both = await Promise.all([refusal(a.gateway.load()), refusal(b.gateway.load())]);
    assert.deepEqual(both, ['OK', 'RUNTIME_UNAVAILABLE']);
    assert.match(events(supervisor).join(), /refused:ALREADY_RUNNING/);
    await a.gateway.unload();
    const again = rig({ supervisor, name });
    await again.gateway.load();
    assert.equal(await supervisor.endAll(), true);
  });

  it('after three crashes a person has to allow the next start', async () => {
    const supervisor = new Supervisor({ clock: systemClock }), start = () => rig({ supervisor, name: 'crashing', mode: 'exit' });
    for (let i = 0; i < MAX_CRASHES; i++) assert.equal(await refusal(start().gateway.load()), 'RUNTIME_UNREACHABLE');
    const next = start();
    assert.equal(await refusal(next.gateway.load()), 'RUNTIME_UNAVAILABLE');
    assert.match(events(supervisor).at(-1)!, /RESTART_REFUSED/);
    supervisor.forgive(next.grant.runtime.launchDigest);
    assert.equal(await refusal(start().gateway.load()), 'RUNTIME_UNREACHABLE');
  });

  it('a process that is not seen to end is quarantined, and nothing else starts', async () => {
    const platform: Platform = { ...linux, end: async (pid, dir) => { const gone = await linux.end(pid, dir); return gone && !dir.includes('sceno-rt-') ? true : quiet && gone; } };
    let quiet = true; // the probe ends well; the runtime does not
    const supervisor = new Supervisor({ clock: systemClock, platform }), r = rig({ supervisor });
    await r.gateway.load();
    quiet = false;
    await r.gateway.unload();
    assert.deepEqual([r.gateway.state, r.backend.process!.state], ['quarantined', 'quarantined']);
    quiet = true;
    const other = rig({ supervisor });
    assert.equal(await refusal(other.gateway.load()), 'RUNTIME_UNAVAILABLE');
    assert.match(events(supervisor).at(-1)!, /refused:QUARANTINED/);
    assert.equal(await supervisor.endAll(), false);
  });

  it('ends its own process and nobody else\'s', async () => {
    const theirs = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'no-weight-worker'], { stdio: 'ignore', detached: true });
    try {
      const r = rig();
      await r.gateway.load();
      await r.gateway.unload();
      assert.equal(theirs.exitCode, null);
      process.kill(theirs.pid!, 0);
    } finally { theirs.kill('SIGKILL'); }
  });

  it('a killed owner leaves no process and no folder behind', async () => {
    const mark = `orphan-${process.pid}`, module = fileURLToPath(new URL('../../../src/testing/native-worker.ts', import.meta.url));
    const code = `const { workerRig } = await import(${JSON.stringify(module)}); const r = workerRig({ name: 'orphan', launch: { env: { MARK: '${mark}' } } }); await r.gateway.load(); console.log('up'); setInterval(() => {}, 1000);`;
    const owner = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    const folders = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith('sceno-rt-'));
    await new Promise((r) => owner.stdout.once('data', r));
    const inside = running(`MARK\0${mark}`).filter((p) => p !== owner.pid);
    assert.ok(inside.length > 0);
    owner.kill('SIGKILL');
    assert.ok(await until(() => running(`MARK\0${mark}`).length === 0));
    assert.ok(await until(() => folders().every((f) => running(f).length > 0)), 'the folder is removed');
  });
});
