// Starts one runtime process, proves its confinement first, watches it and ends
// it (#225). A process here belongs to this program: nothing attaches to one
// that somebody else started, and nothing outside this folder can signal one.
import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Artifacts } from '../../admission/artifacts.ts';
import type { Denial } from '../../admission/native-grant.ts';
import { type Clock, isoTime } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import { BackendError, type BackendFailure } from '../backend.ts';
import { ownedTransport, type Transport, type TransportLimits } from '../transport.ts';
import { buildDigestOf, checkLaunch, type Launch, launchDigestOf, openPinned, stampOf, treeDigest, treeStamp } from './launch.ts';
import { type Pinned, type Plan, type Platform, platformHere } from './platform.ts';

export const RECEIPT_SCHEMA = 'sceno.model.supervisor-receipt/v1';
export type ProcessState = 'starting' | 'running' | 'stopping' | 'stopped' | 'quarantined';
/** Why a process ended. */
export type EndReason = 'requested' | 'memory' | 'tasks' | 'lifetime' | 'files' | 'unwatchable' | 'crashed' | 'revoked';
/** What a caller is told about a process that was ended for a reason that it can act on. */
export const endFailure = (reason: EndReason | null): BackendFailure => (reason === 'memory' ? 'OUT_OF_MEMORY' : reason === 'revoked' ? 'NOT_AUTHORIZED' : 'RUNTIME_UNREACHABLE');

/** What happened, without a path, a prompt, an output or any text that the process wrote. */
export interface SupervisorReceipt {
  readonly schema: typeof RECEIPT_SCHEMA;
  readonly at: string;
  readonly name: string;
  readonly event: 'refused' | 'isolation-proven' | 'started' | 'ready' | 'ended' | 'quarantined';
  readonly buildDigest: string;
  readonly launchDigest: string;
  readonly codes: readonly string[];
  readonly sandbox: string | null;
  readonly peakBytes: number | null;
  readonly runMs: number | null;
  /** How much the process wrote to its log. The log itself is dropped, because a runtime may print prompts. */
  readonly logBytes: number | null;
}

export interface Findings {
  readonly environment: readonly string[]; readonly interfaces: readonly string[]; readonly network: readonly string[]; readonly visible: number; readonly writable: number;
  readonly capabilities: string | null; readonly noNewPrivileges: string | null; readonly processes: number | null; readonly inherited: number; readonly listens: boolean;
}

const PROBE = fileURLToPath(new URL('./probe.mjs', import.meta.url));
const WATCHER = fileURLToPath(new URL('../../execution/watch.ts', import.meta.url));
const WATCH_MS = 100, POLL_MS = 20, PROBE_MS = 15_000;
/** A long answer comes in many small events. */
const LIMITS: TransportLimits = { requestBytes: 8 * 1024 ** 2, responseBytes: 64 * 1024 ** 2 };
/** Local answers that a packet cannot leave. A timeout would mean that it left. */
const NO_ROUTE = ['ENETUNREACH', 'EPERM', 'EACCES'];
/** A kernel without IPv6, or without an address for it. */
const NO_IPV6 = ['EAFNOSUPPORT', 'EADDRNOTAVAIL'];
const NODE_ENV = ['HOME', 'LANG', 'PATH', 'PWD', 'TMPDIR', 'TZ', '__CF_USER_TEXT_ENCODING'];

export function isolationProblems(f: Findings, given: Readonly<Record<string, string>>, platform: Platform['name']): string[] {
  const linux = platform === 'bubblewrap';
  return [
    ...(f.environment?.every((k) => NODE_ENV.includes(k) || Object.hasOwn(given, k)) ? [] : ['environment-leak']),
    ...(f.interfaces?.length === 0 || !linux ? [] : ['network-interface']),
    ...(f.network?.length === 2 && NO_ROUTE.includes(f.network[0]!) && [...NO_ROUTE, ...NO_IPV6].includes(f.network[1]!) ? [] : ['network-reachable']),
    ...(f.visible === 0 ? [] : ['host-files-visible']), ...(f.writable === 0 ? [] : ['host-writable']),
    ...(!linux || (/^0+$/.test(f.capabilities ?? '') && f.noNewPrivileges === '1') ? [] : ['privileges']),
    // Bubblewrap's own first process and the probe.
    ...(!linux || (f.processes ?? 99) <= 2 ? [] : ['host-processes-visible']),
    ...(f.inherited === 0 ? [] : ['descriptor-leak']), ...(f.listens === true ? [] : ['no-private-socket']),
  ];
}

/** Starts a command as its own group, with nothing of this process but the listed descriptors. */
function begin(platform: Platform, plan: Plan): ChildProcess {
  const { file, args, env, fds } = platform.command(plan);
  return spawn(file, args, { detached: true, cwd: plan.dir, env, stdio: ['ignore', 'pipe', 'pipe', ...fds] });
}

const privateDir = (): string => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'sceno-rt-'));
  mkdirSync(join(dir, 's'), { mode: 0o700 });
  return dir;
};
/** Its folder is on a disk of this machine and is there for a socket, not for files. */
const FOLDER_BYTES = 64 * 1024 ** 2, FOLDER_ENTRIES = 1024;
export function overfull(folder: string): boolean {
  let bytes = 0, entries = 0;
  const walk = (path: string): boolean => readdirSync(path, { withFileTypes: true }).some((e) => {
    const at = join(path, e.name), size = lstatSync(at, { throwIfNoEntry: false })?.size ?? 0;
    bytes += size;
    return ++entries > FOLDER_ENTRIES || bytes > FOLDER_BYTES || (e.isDirectory() && walk(at));
  });
  // Something that vanished between two looks is seen at the next one.
  try { return walk(folder); } catch { return false; }
}
const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const stop = (): void => { clearTimeout(timer); reject(signal.reason as Error); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
});

export interface Ran { readonly code: number | null; readonly output: string }
const RUN_BYTES = 65_536;

/** Runs one short command under the rules of the sandbox and returns what it printed. It is given no file of a model. `extra` prepares the private folder. */
export async function runConfined(launch: Launch, platform: Platform, signal: AbortSignal, timeoutMs = PROBE_MS, extra: (dir: string) => readonly string[] = () => []): Promise<Ran> {
  checkLaunch(launch);
  const missing = platform.missing();
  if (missing.length) throw new Refusal('ISOLATION_UNAVAILABLE', missing.map((m) => `${m.slice(m.lastIndexOf('/') + 1)} is missing`));
  const dir = privateDir(), open: number[] = [];
  let pid: number | undefined, gone = true;
  try {
    const pinned = async (name: string, path: string, sha256: string): Promise<Pinned> => { const { fd } = await openPinned(path, sha256, signal); open.push(fd); return { name, path, fd }; };
    const program = await pinned('program', launch.program.path, launch.program.sha256), support: Pinned[] = [];
    for (const s of launch.support) support.push(await pinned(s.name, s.path, s.sha256));
    const child = begin(platform, { dir, program, support, model: [], trees: launch.trees.map((t) => t.path), devices: launch.devices, args: [...launch.args, ...extra(dir)], env: launch.env, limits: launch.limits });
    pid = child.pid;
    return await new Promise<Ran>((resolve) => {
      let output = '';
      const kill = (): void => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
      const timer = setTimeout(kill, timeoutMs), take = (t: string): void => { if (output.length < RUN_BYTES) output = (output + t).slice(0, RUN_BYTES); };
      signal.addEventListener('abort', kill, { once: true });
      child.stdout?.setEncoding('utf8').on('data', take);
      child.stderr?.setEncoding('utf8').on('data', take);
      const done = (code: number | null): void => { clearTimeout(timer); signal.removeEventListener('abort', kill); resolve({ code, output }); };
      child.on('error', () => done(null));
      child.on('close', (code) => done(code));
    });
  } finally {
    for (const fd of open) closeSync(fd);
    if (pid !== undefined) gone = await platform.end(pid, dir);
    rmSync(dir, { recursive: true, force: true });
    if (!gone) throw new Refusal('QUARANTINED', 'a short command did not confirm its end');
    signal.throwIfAborted();
  }
}

let node: { path: string; sha256: string } | null = null, probe: string | null = null;

/** Runs the probe under the very rules that the runtime will get: the same folders, devices and environment. */
export async function proveIsolation(launch: Launch, platform: Platform, signal: AbortSignal): Promise<{ problems: string[]; found: Findings | null }> {
  const digest = async (path: string): Promise<string> => { const { fd, sha256 } = await openPinned(path, null, signal); closeSync(fd); return sha256; };
  const path = realpathSync(process.execPath);
  node ??= { path, sha256: await digest(path) };
  probe ??= await digest(PROBE);
  const hidden = [homedir(), fileURLToPath(new URL('../../../package.json', import.meta.url)), '/etc/passwd', '/etc/shadow', '/var/run/docker.sock', '/root', '/home'];
  const { output } = await runConfined({
    ...launch, program: node, support: [{ name: 'probe.mjs', path: PROBE, sha256: probe }], args: ['{support:probe.mjs}', '{socket}', ...hidden],
    limits: { ...launch.limits, memoryBytes: Math.max(launch.limits.memoryBytes, 1024 ** 3) },
  }, platform, signal, PROBE_MS, (dir) => { const canary = join(dir, 'canary'); writeFileSync(canary, 'not for the sandbox', { mode: 0o600 }); return [canary]; });
  let found: Findings;
  try { found = JSON.parse(output) as Findings; } catch { return { problems: ['probe-failed'], found: null }; }
  return { problems: isolationProblems(found, launch.env, platform.name), found };
}

export interface StartOptions {
  readonly name: string;
  readonly launch: Launch;
  /** What the grant names. Compared before anything else happens. */
  readonly expected: { readonly buildDigest: string; readonly launchDigest: string };
  /** Asked before the first file is opened and again before the process starts. */
  readonly authorize: () => readonly Denial[];
  /** Opens the model. Called only once the sandbox was proven. */
  readonly open: (signal: AbortSignal) => Promise<Artifacts | null>;
  /** Asks the runtime once whether it is ready. */
  readonly ready: (transport: Transport, signal: AbortSignal) => Promise<boolean>;
  readonly signal: AbortSignal;
}

type Note = (event: SupervisorReceipt['event'], codes: readonly string[], more?: Partial<SupervisorReceipt>) => void;

export class RuntimeProcess {
  readonly name: string;
  readonly transport: Transport;
  readonly artifacts: Artifacts | null;
  readonly #platform: Platform;
  readonly #child: ChildProcess;
  readonly #watcher: ChildProcess;
  readonly #dir: string;
  readonly #receipt: Note;
  readonly #exited: Promise<void>;
  readonly #started = performance.now();
  readonly #timers: NodeJS.Timeout[] = [];
  #state: ProcessState = 'starting';
  #reason: EndReason | null = null;
  #peak = 0;
  #log = 0;
  #members: readonly string[] = [];
  #pin: { path: string; close(): void } | null = null;
  #ending: Promise<boolean> | null = null;

  /** Use `Supervisor.start`. */
  constructor(platform: Platform, plan: Plan, name: string, artifacts: Artifacts | null, watcher: ChildProcess, receipt: Note, authorize: StartOptions['authorize']) {
    this.name = name;
    this.artifacts = artifacts;
    this.#platform = platform;
    this.#dir = plan.dir;
    this.#watcher = watcher;
    this.#receipt = receipt;
    this.transport = ownedTransport(name, () => { if (!this.#pin || this.#ending) throw new BackendError('RUNTIME_UNREACHABLE'); return this.#pin.path; }, LIMITS, (e) => this.#explain(e));
    const child = this.#child = begin(platform, plan);
    for (const s of [child.stdout, child.stderr]) s?.on('data', (b: Buffer) => { this.#log += b.length; });
    this.#exited = new Promise((resolve) => { child.on('error', () => resolve()); child.on('exit', () => resolve()); });
    void this.#exited.then(() => this.end('crashed'));
    if (child.pid === undefined) return;
    this.#timers.push(setInterval(() => this.#watch(plan.limits, authorize), WATCH_MS), setTimeout(() => void this.end('lifetime'), plan.limits.lifetimeMs));
    for (const t of this.#timers) t.unref();
  }

  get state(): ProcessState { return this.#state; }
  get endReason(): EndReason | null { return this.#reason; }
  get peakBytes(): number { return this.#peak; }
  get pid(): number | null { return this.#child.pid ?? null; }

  /** Why a call failed is known better here than on the socket: a process that was ended for its memory ran out of memory. */
  async #explain(error: unknown): Promise<unknown> {
    // The connection breaks a moment before the exit is seen.
    if (error instanceof BackendError && error.failure === 'RUNTIME_UNREACHABLE') await Promise.race([this.#exited, new Promise((r) => { setTimeout(r, 200).unref(); })]);
    return this.#reason === 'memory' || this.#reason === 'revoked' ? new BackendError(endFailure(this.#reason)) : error;
  }

  #watch(limits: Launch['limits'], authorize: StartOptions['authorize']): void {
    if (this.#ending || this.#child.pid === undefined) return;
    const usage = this.#platform.usage(this.#child.pid);
    if (!usage) { if (this.#child.exitCode === null && this.#child.signalCode === null) void this.end('unwatchable'); return; }
    this.#peak = Math.max(this.#peak, usage.bytes);
    this.#members = usage.members ?? [];
    if (usage.bytes > limits.memoryBytes) void this.end('memory');
    else if (usage.tasks > limits.tasks) void this.end('tasks');
    else if (overfull(join(this.#dir, 's'))) void this.end('files');
    else if (!stillPermitted(authorize)) void this.end('revoked');
  }

  /** Waits for the socket and then for the runtime itself. */
  async waitReady(ready: StartOptions['ready'], signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      if (this.#ending) throw new BackendError(endFailure(this.#reason));
      this.#pin ??= this.#platform.pin(this.#dir);
      if (this.#pin) {
        try { if (await ready(this.transport, signal)) break; } catch (error) {
          signal.throwIfAborted();
          // It may have made the socket and not listen yet, or still read the model.
          if (!(error instanceof BackendError) || !['RUNTIME_UNREACHABLE', 'RUNTIME_UNAVAILABLE'].includes(error.failure)) throw error;
        }
      }
      await pause(POLL_MS, signal);
    }
    if (this.artifacts && !this.artifacts.unchanged()) throw new BackendError('ARTIFACT_REFUSED');
    if (this.#child.pid !== undefined) this.#peak = Math.max(this.#peak, this.#platform.usage(this.#child.pid)?.bytes ?? 0);
    if (this.#state === 'starting') this.#state = 'running';
    this.#receipt('ready', [], { peakBytes: this.#peak, runMs: Math.round(performance.now() - this.#started) });
  }

  /** Kills this process and everything it started. True only when all of it is seen to be gone. Later calls get the first answer. */
  end(reason: EndReason = 'requested'): Promise<boolean> {
    this.#ending ??= (async () => {
      this.#reason = reason;
      this.#state = 'stopping';
      for (const t of this.#timers) clearTimeout(t);
      const { pid } = this.#child;
      let gone = pid === undefined;
      if (pid !== undefined) {
        try { gone = await this.#platform.end(pid, this.#dir, this.#members); } catch { gone = false; }
        // The direct child must be reaped too. Its number cannot be reused before that.
        gone = await Promise.race([this.#exited.then(() => gone), new Promise<false>((r) => { setTimeout(() => r(false), 2000).unref(); })]);
      }
      this.#pin?.close();
      this.artifacts?.close();
      this.#state = gone ? 'stopped' : 'quarantined';
      this.#receipt(gone ? 'ended' : 'quarantined', [reason], { peakBytes: this.#peak, runMs: Math.round(performance.now() - this.#started), logBytes: this.#log });
      // The watcher tries once more and removes the folder.
      this.#watcher.stdin?.end();
      return gone;
    })();
    return this.#ending;
  }
}

const treeStampOr = (path: string): string | null => { try { return treeStamp(path); } catch { return null; } };

export interface SupervisorOptions { readonly clock: Clock; readonly platform?: Platform | null; readonly onReceipt?: (receipt: SupervisorReceipt) => void }
/** After this many crashes of the same launch a person has to look. */
export const MAX_CRASHES = 3;

/** Also while an answer is being written. A last request that was paid for may finish, so a spent budget ends nothing. */
function stillPermitted(authorize: StartOptions['authorize']): boolean {
  try { return authorize().every((d) => d.code === 'BUDGET_EXHAUSTED'); } catch { return false; }
}

/** Owns every runtime process of this program. */
export class Supervisor {
  readonly #options: SupervisorOptions;
  readonly #platform: Platform | null;
  readonly #processes = new Map<string, RuntimeProcess | null>();
  readonly #crashes = new Map<string, number>();
  /** Set for good when anything did not confirm its end, also the short probe. */
  #quarantined = false;
  readonly receipts: SupervisorReceipt[] = [];

  constructor(options: SupervisorOptions) {
    this.#options = options;
    this.#platform = options.platform === undefined ? platformHere() : options.platform;
  }

  status(): readonly { readonly name: string; readonly state: ProcessState; readonly peakBytes: number }[] {
    return [...this.#processes].map(([name, p]) => ({ name, state: p?.state ?? 'starting', peakBytes: p?.peakBytes ?? 0 }));
  }

  async start(options: StartOptions): Promise<RuntimeProcess> {
    const { name, launch, expected, authorize, open, ready, signal: caller } = options;
    const buildDigest = expected.buildDigest, launchDigest = expected.launchDigest;
    const receipt: Note = (event, codes, more = {}) => {
      const r: SupervisorReceipt = Object.freeze({ schema: RECEIPT_SCHEMA, at: isoTime(this.#options.clock), name, event, buildDigest, launchDigest, codes: Object.freeze([...codes]), sandbox: this.#platform?.name ?? null, peakBytes: null, runMs: null, logBytes: null, ...more });
      this.receipts.push(r);
      if (this.receipts.length > 1024) this.receipts.shift();
      this.#options.onReceipt?.(r);
    };
    const deadline = AbortSignal.timeout(Math.min(launch.limits.startMs, 2 ** 31 - 1));
    const signal = AbortSignal.any([caller, deadline]);
    const permitted = (): void => { const d = authorize(); if (d[0]) throw new Refusal(d[0].code, d.map((x) => `${x.code}: ${x.reason}`)); };

    const existing = this.#processes.get(name);
    let started: RuntimeProcess | null = null, artifacts: Artifacts | null = null, dir: string | null = null, watcher: ChildProcess | null = null;
    const fds: number[] = [];
    let claimed = false;
    const stamps: (() => boolean)[] = [], same = (): void => { if (!stamps.every((s) => s())) throw new Refusal('RUNTIME_MISMATCH', 'a file of the runtime was changed after it was checked'); };
    try {
      permitted();
      // One that did not go away may still hold the memory and the device.
      if (this.#quarantined || [...this.#processes.values()].some((p) => p?.state === 'quarantined')) throw new Refusal('QUARANTINED', 'a process of this machine did not confirm its end');
      if (existing === null || (existing && existing.state !== 'stopped')) throw new Refusal('ALREADY_RUNNING', 'a process with this name is there');
      if ((this.#crashes.get(launchDigest) ?? 0) >= MAX_CRASHES) throw new Refusal('RESTART_REFUSED', `it crashed ${MAX_CRASHES} times`);
      this.#processes.set(name, null);
      claimed = true;
      checkLaunch(launch);
      if (buildDigestOf(launch) !== buildDigest || launchDigestOf(launch) !== launchDigest) throw new Refusal('RUNTIME_MISMATCH', 'the launch is not the approved one');
      const platform = this.#platform;
      if (!platform) throw new Refusal('ISOLATION_UNAVAILABLE', 'no sandbox is known for this system');
      const missing = platform.missing();
      if (missing.length) throw new Refusal('ISOLATION_UNAVAILABLE', missing.map((m) => `${m.slice(m.lastIndexOf('/') + 1)} is missing`));
      const pinned = async (label: string, path: string, sha256: string): Promise<Pinned> => { const { fd, stamp } = await openPinned(path, sha256, signal); fds.push(fd); stamps.push(() => stampOf(fd) === stamp); return { name: label, path, fd }; };
      const program = await pinned('program', launch.program.path, launch.program.sha256), support: Pinned[] = [];
      for (const s of launch.support) support.push(await pinned(s.name, s.path, s.sha256));
      for (const t of launch.trees) {
        const stamp = treeStampOr(t.path);
        if (await treeDigest(t.path, signal) !== t.digest) throw new Refusal('RUNTIME_MISMATCH', 'the runtime folder is not the approved one');
        stamps.push(() => treeStampOr(t.path) === stamp);
      }
      const proof = await proveIsolation(launch, platform, signal);
      if (proof.problems.length) throw new Refusal('ISOLATION_UNPROVEN', proof.problems);
      receipt('isolation-proven', []);
      artifacts = await open(signal);
      signal.throwIfAborted();
      dir = privateDir();
      // It ends the process when this program ends, however that happens. In a session of its own, so that it is not ended along with it.
      const w = watcher = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', WATCHER, dir], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: '/', env: {} });
      w.stdin?.on('error', () => {});
      w.unref();
      if (!(await new Promise<boolean>((r) => { w.on('spawn', () => r(true)); w.on('error', () => r(false)); }))) throw new Refusal('ISOLATION_UNAVAILABLE', 'the watcher did not start');
      permitted();
      signal.throwIfAborted();
      same();
      const model = (artifacts?.files ?? []).map((f) => ({ name: f.path, path: f.location, fd: f.fd }));
      started = new RuntimeProcess(platform, { dir, program, support, model, trees: launch.trees.map((t) => t.path), devices: launch.devices, args: launch.args, env: launch.env, limits: launch.limits }, name, artifacts, watcher, (event, codes, more) => {
        if (event === 'ended' && !['requested', 'lifetime', 'revoked'].includes(codes[0]!)) this.#crashes.set(launchDigest, (this.#crashes.get(launchDigest) ?? 0) + 1);
        receipt(event, codes, more);
      }, authorize);
      this.#processes.set(name, started);
      receipt('started', []);
      await started.waitReady(ready, signal);
      // It was read by path or by an open file until now. A change since it was hashed means that something else may run.
      same();
      return started;
    } catch (error) {
      if (started) await started.end();
      else { artifacts?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); watcher?.stdin?.end(); }
      if (claimed && !started) this.#processes.delete(name);
      if (error instanceof Refusal && error.code === 'QUARANTINED') this.#quarantined = true;
      const code = error instanceof Refusal || error instanceof BackendError ? (error instanceof Refusal ? error.code : error.failure) : deadline.aborted ? 'START_TIMEOUT' : 'START_FAILED';
      receipt('refused', [code, ...(error instanceof Refusal && code === 'ISOLATION_UNPROVEN' ? error.problems : [])]);
      if (deadline.aborted && !caller.aborted) throw new Refusal('START_TIMEOUT', `not ready within ${launch.limits.startMs} ms`);
      throw error;
    } finally {
      for (const fd of fds) closeSync(fd);
    }
  }

  /** A person looked at the crashes and allows more attempts. */
  forgive(launchDigest: string): void { this.#crashes.delete(launchDigest); }

  /** True when every process is confirmed gone. */
  async endAll(): Promise<boolean> {
    const ended = await Promise.all([...this.#processes.values()].map((p) => p?.end() ?? Promise.resolve(false)));
    return ended.every(Boolean);
  }
}
