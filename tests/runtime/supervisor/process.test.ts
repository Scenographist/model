import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { workerReady } from '../../../src/runtime/backends/worker/backend.ts';
import { isFixtureLaunch } from '../../../src/runtime/supervisor/backend.ts';
import { buildDigestOf, launchDigestOf, treeDigest } from '../../../src/runtime/supervisor/launch.ts';
import { linux, type Platform } from '../../../src/runtime/supervisor/platform.ts';
import { MAX_CRASHES, proveIsolation, Supervisor } from '../../../src/runtime/supervisor/process.ts';
import { ManualClock, systemClock } from '../../../src/core/clock.ts';
import { type WorkerRig, whenWriting, workerRig, type WorkerRigOptions } from '../../../src/testing/native-worker.ts';
import { NEEDS_SANDBOX, refusal, running, until } from './helpers.ts';

installNetworkGuard('local-only', { relax: true });
const text = { kind: 'text' } as const, MB = 1024 ** 2;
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
    // Either the child exit event or the failing usage sample can be observed first. Both end the runtime and count as a crash.
    ['the process ends at once', { mode: 'exit' }, 'RUNTIME_UNREACHABLE', /ended:(?:crashed|unwatchable)(?:,|$)/],
    ['it never listens', { mode: 'silent', limits: { startMs: 1500 } }, 'START_TIMEOUT', /refused:START_TIMEOUT$/],
    ['its socket is a link', { mode: 'link', limits: { startMs: 1500 } }, 'START_TIMEOUT', /refused:START_TIMEOUT$/],
    ['it says that it failed', { mode: 'failed' }, 'HARDWARE_UNSUPPORTED', /ended:requested/],
    ['it serves another model', { mode: 'impostor' }, 'IDENTITY_MISMATCH', /ended:requested$/],
    ['too much memory before it is ready', { mode: 'silent', limits: { memoryBytes: 1024 ** 2, startMs: 5000 } }, 'OUT_OF_MEMORY', /ended:memory/],
    ['too many threads', { mode: 'silent', limits: { tasks: 1, startMs: 5000 } }, 'RUNTIME_UNREACHABLE', /ended:tasks/],
    ['its time is over', { mode: 'silent', limits: { lifetimeMs: 200, startMs: 5000 } }, 'RUNTIME_UNREACHABLE', /ended:lifetime/],
  ];
  for (const [name, options, code, log] of refusals) it(`does not become ready when ${name}`, async () => {
    const r = rig(options);
    assert.equal(await refusal(r.gateway.load()), code);
    const recorded = events(r.supervisor);
    assert.match(recorded.join(), log);
    assert.ok(!recorded.includes('ready'), 'a refused startup never reports readiness');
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

  const taken: [string, (r: WorkerRig, clock: ManualClock) => void][] = [
    ['the epoch moves on', (r) => r.authority.revoke()], ['the kill switch is on', (r) => r.authority.stop(true)], ['the approval is withdrawn', (r) => r.authority.withdraw(r.grant)], ['the time is over', (r, clock) => clock.advance(r.grant.expiresAt - clock.now())],
  ];
  for (const [name, take] of taken) it(`an answer that is being written ends when ${name}`, async () => {
    // It has one second, which is less than an answer may take.
    const clock = new ManualClock(), r = rig({ mode: 'stall', clock, grant: { expiresAt: clock.now() + 1000 } });
    await r.gateway.load();
    const pid = r.backend.process!.pid!;
    whenWriting(r, () => take(r, clock));
    const a = await r.gateway.generate({ prompt: 'p', output: text });
    assert.deepEqual([a.ok, !a.ok && a.code, r.gateway.state, r.backend.process!.state, linux.usage(pid)], [false, 'NOT_AUTHORIZED', 'closed', 'stopped', null]);
    assert.match(events(r.supervisor).join(), /ended:revoked$/);
  });

  it('a process that does nothing is ended as well, and that is no crash', async () => {
    const supervisor = new Supervisor({ clock: systemClock });
    for (let i = 0; i < 4; i++) {
      const r = rig({ supervisor });
      await r.gateway.load();
      r.authority.revoke();
      await until(() => r.backend.process!.state === 'stopped');
      assert.deepEqual([r.backend.process!.state, r.backend.process!.endReason], ['stopped', 'revoked']);
      await r.gateway.unload();
    }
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

  it('the last request of a grant is answered, and the backend answers only what was paid for', async () => {
    const budgets = { ...rig().grant.budgets, requests: 1 }, r = rig({ grant: { budgets } }), signal = AbortSignal.timeout(20_000);
    await r.gateway.load();
    assert.equal((await r.gateway.generate({ prompt: 'p', output: text })).ok, true);
    assert.equal(await refusal(r.gateway.generate({ prompt: 'p', output: text })), 'BUDGET_EXHAUSTED');
    const direct = rig();
    await direct.backend.load(direct.profile, signal);
    const request = { prompt: 'p', maxOutputTokens: 4, seed: 1, temperature: 0, stop: [], outputSchema: null } as const;
    await assert.rejects((async () => { for await (const _ of direct.backend.generate(request, signal)); })(), { failure: 'NOT_AUTHORIZED' });
    assert.deepEqual(await direct.backend.unload(signal), { released: true });
  });

  it('a test authority starts only an interpreter with small scripts of this repository', async () => {
    const { launch } = rig(), dir = mkdtempSync(join(tmpdir(), 'sceno-rules-')), copy = join(dir, 'worker.mjs');
    try {
      copyFileSync(launch.support[0]!.path, copy);
      const digest = 'a'.repeat(64);
      assert.equal(isFixtureLaunch(launch), true);
      for (const change of [{ program: { path: '/usr/bin/env', sha256: digest } }, { support: [{ ...launch.support[0]!, path: copy }] }, { trees: [{ path: '/opt/models/one', digest }] }, { devices: ['/dev/nvidia0'] }]) {
        assert.equal(isFixtureLaunch({ ...launch, ...change }), false);
        const r = rig({ launch: change });
        assert.deepEqual([await refusal(r.gateway.load()), events(r.supervisor)], ['NOT_AUTHORIZED', []]);
      }
    } finally { rmSync(dir, { recursive: true }); }
  });

  it('a runtime file that is written to after it was checked is refused, also with the old content back', async () => {
    const { launch } = rig(), dir = mkdtempSync(join(tmpdir(), 'sceno-rules-')), copy = join(dir, 'worker.mjs'), tree = join(dir, 'tree'), inTree = join(tree, 'part');
    try {
      copyFileSync(launch.support[0]!.path, copy);
      mkdirSync(tree);
      writeFileSync(inTree, 'one');
      const signal = AbortSignal.timeout(40_000), mine = { ...launch, support: [{ ...launch.support[0]!, path: copy }], trees: [{ path: tree, digest: await treeDigest(tree, signal) }] };
      const start = async (touch: string | null, late = false): Promise<string> => {
        const supervisor = new Supervisor({ clock: systemClock });
        const code = await refusal(supervisor.start({ name: 'touched', launch: mine, expected: { buildDigest: buildDigestOf(mine), launchDigest: launchDigestOf(mine) }, authorize: () => [], signal,
          ready: async (t, s) => { if (touch && late) writeFileSync(touch, readFileSync(touch)); return workerReady(t, s); },
          open: async () => { if (touch && !late) writeFileSync(touch, readFileSync(touch)); return null; } }));
        assert.equal(await supervisor.endAll(), true);
        return code;
      };
      assert.deepEqual([await start(null)], ['OK']);
      for (const touch of [copy, inTree]) for (const late of [false, true]) assert.equal(await start(touch, late), 'RUNTIME_MISMATCH', `${touch} ${late}`);
    } finally { rmSync(dir, { recursive: true }); }
  });

  it('says that the memory is back only when no process holds any', async () => {
    const memory = { requiredBytes: 128 * MB, limitBytes: 2048 * MB }, mark = `large-${process.pid}`;
    const r = rig({ mode: 'large', profile: { memory }, limits: { memoryBytes: 2048 * MB }, launch: { env: { MARK: mark } } });
    await r.gateway.load();
    assert.ok(r.backend.process!.peakBytes > 1024 * MB);
    const members = linux.usage(r.backend.process!.pid!)!.members!.map((m) => Number(m.split(':')[0]));
    assert.ok(members.length >= 2);
    await r.gateway.unload();
    assert.equal(r.gateway.state, 'closed');
    const held = members.filter((pid) => { try { return /^VmRSS:\s*[1-9]/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } });
    assert.deepEqual(held, []);
    // Nothing of a sandbox is left here but one process that was seen in it.
    const slow = spawn('/bin/sleep', ['0.6'], { stdio: 'ignore' }), dir = mkdtempSync(join(tmpdir(), 'sceno-rules-'));
    try {
      const members = linux.usage(slow.pid!)!.members!;
      assert.equal(await linux.end(2 ** 22 - 1, dir, members), true);
      assert.equal(linux.usage(slow.pid!)?.bytes ?? 0, 0);
    } finally { rmSync(dir, { recursive: true }); }
  });

  it('a process that fills its socket folder is ended', async () => {
    const r = rig({ mode: 'files' });
    // It may be ended before or after it is ready.
    await refusal(r.gateway.load());
    assert.ok(await until(() => events(r.supervisor).some((e) => e.startsWith('ended'))));
    assert.ok(events(r.supervisor).includes('ended:files'));
  });

  it('counts a process at any depth', async () => {
    // Each shell waits for the next one.
    const step = 'if [ "$1" -gt 0 ]; then /bin/sh -c "$0" "$0" "$(($1 - 1))"; :; else sleep 20; fi', child = spawn('/bin/sh', ['-c', step, step, '80'], { stdio: 'ignore', detached: true });
    try { assert.ok(await until(() => (linux.usage(child.pid!)?.tasks ?? 0) >= 80)); } finally { process.kill(-child.pid!, 'SIGKILL'); }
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
