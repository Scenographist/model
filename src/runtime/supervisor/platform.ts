// How a process is confined, watched and ended on each system. Nothing here is
// trusted because it was asked for: process.ts proves it from inside first.
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { sweep } from '../../execution/sweep.ts';
import type { LaunchLimits } from './launch.ts';

export interface Pinned { readonly name: string; readonly fd: number; readonly path: string }
export interface Plan {
  /** A new private folder. Only `s` in it is shown to the process. */
  readonly dir: string;
  readonly program: Pinned;
  readonly support: readonly Pinned[];
  readonly model: readonly Pinned[];
  readonly trees: readonly string[];
  readonly devices: readonly string[];
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly limits: LaunchLimits;
}
export interface Command { readonly file: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; /** Descriptors for 3, 4, 5 and so on. */ readonly fds: readonly number[] }
export interface Usage { readonly bytes: number; readonly tasks: number; /** Each process by its number and start time, so that a reused number is not taken for it. */ readonly members?: readonly string[] }

export interface Platform {
  readonly name: 'bubblewrap' | 'seatbelt';
  /** Tools that are not there. */
  missing(): readonly string[];
  command(plan: Plan): Command;
  /** What the process and all its descendants hold now, or null when that cannot be read. */
  usage(pid: number): Usage | null;
  /** Kills what is left and says whether nothing is. `members` were seen before, when the first process may be gone already. */
  end(pid: number, dir: string, members?: readonly string[]): Promise<boolean>;
  /** A path that reaches the socket that is there now, even if the process puts something else in its place. Null while there is none. */
  pin(dir: string): { readonly path: string; close(): void } | null;
}

export const SOCKET = 'rpc.sock';
const BASE_ENV = { HOME: '/tmp', TMPDIR: '/tmp', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC' };
interface Places { readonly socket: string; readonly model: string; readonly support: (name: string) => string }
const fill = (text: string, at: Places): string => text.replace(/\{(socket|model)\}/g, (_, k: 'socket' | 'model') => at[k]).replace(/\{support:([A-Za-z0-9._-]+)\}/g, (_, n: string) => at.support(n));
const inTree = (plan: Pick<Plan, 'program' | 'trees'>): boolean => plan.trees.some((t) => plan.program.path.startsWith(`${t}/`));
const fillAll = (plan: Plan, at: Places) => ({
  args: plan.args.map((a) => fill(a, at)), env: Object.fromEntries(Object.entries({ ...BASE_ENV, ...plan.env }).map(([k, v]) => [k, fill(v, at)])),
});
const executable = (path: string): boolean => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };

const BWRAP = '/usr/bin/bwrap', PRLIMIT = '/usr/bin/prlimit', SETPRIV = '/usr/bin/setpriv';
/** Opens a name without opening what it stands for. */
const O_PATH = 0o10000000;
const TMP_BYTES = 64 * 1024 ** 2;
const GONE_MS = 20_000;

/** Start time of a process, and whether it has given its memory back: a finished one that its parent has not collected holds none. */
function statOf(pid: number): { start: string; released: boolean } | null {
  let text: string;
  try { text = readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { return null; }
  // The name comes second, in brackets, and may hold anything.
  const rest = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { start: rest[19] ?? '', released: rest[0] === 'X' || (rest[0] === 'Z' && rest[17] === '1') };
}

/** Read the parent of an unrelated PID without collecting its memory and threads. */
function parentOf(pid: number, buffer: Buffer): number | null {
  const path = `/proc/${pid}/stat`;
  try {
    const fd = openSync(path, constants.O_RDONLY);
    let size: number;
    try { size = readSync(fd, buffer); } finally { closeSync(fd); }
    const text = buffer[size - 1] === 10 ? buffer.toString('utf8', 0, size) : readFileSync(path, 'utf8');
    const parent = Number(text.slice(text.lastIndexOf(')') + 2).split(' ', 3)[1]);
    return Number.isSafeInteger(parent) && parent >= 0 ? parent : null;
  } catch { return null; }
}

export const linux: Platform = {
  name: 'bubblewrap',
  missing: () => [BWRAP, PRLIMIT, SETPRIV].filter((t) => !executable(t)),
  command(plan) {
    const { limits, dir } = plan;
    const fds: number[] = [], show = (f: Pinned, at: string): string[] => { fds.push(f.fd); return ['--ro-bind-fd', String(2 + fds.length), at]; };
    const { args, env } = fillAll(plan, { socket: `/run/sceno/${SOCKET}`, model: '/model', support: (n) => `/runtime/${n}` });
    // A program with its own folder, such as Python, finds its parts from where it is.
    const program = inTree(plan) ? plan.program.path : '/runtime/program';
    return {
      file: SETPRIV, fds, env: {},
      args: [
        '--pdeathsig', 'KILL', PRLIMIT, ...(limits.strictMemory ? [`--data=${limits.memoryBytes}`] : []), '--core=0', '--nofile=4096', `--fsize=${TMP_BYTES}`, '--',
        BWRAP, '--unshare-user', '--unshare-ipc', '--unshare-pid', '--unshare-net', '--unshare-uts', '--unshare-cgroup-try', '--disable-userns',
        '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL', '--die-with-parent', '--new-session', '--hostname', 'sandbox', '--clearenv',
        '--ro-bind', '/usr', '/usr',
        // Merged into /usr on every current distribution. Shown as links, so that nothing else of the root is.
        ...['bin', 'lib', 'lib64'].flatMap((d) => (lstatSync(`/${d}`, { throwIfNoEntry: false })?.isSymbolicLink() ? ['--symlink', `usr/${d}`, `/${d}`] : [])),
        '--proc', '/proc', '--dev', '/dev', '--size', String(TMP_BYTES), '--tmpfs', '/dev/shm', ...plan.devices.flatMap((d) => ['--dev-bind', d, d]), '--remount-ro', '/dev',
        '--size', String(TMP_BYTES), '--tmpfs', '/tmp', '--bind', join(dir, 's'), '/run/sceno',
        ...plan.trees.flatMap((t) => ['--ro-bind', t, t]),
        ...show(plan.program, '/runtime/program'), ...plan.support.flatMap((f) => show(f, `/runtime/${f.name}`)), ...plan.model.flatMap((f) => show(f, `/model/${f.name}`)),
        ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v]),
        '--remount-ro', '/', '--chdir', '/tmp', '--', program, ...args,
      ],
    };
  },
  usage(root) {
    const children = new Map<number, number[]>(), buffer = Buffer.alloc(4096);
    let foundRoot = false;
    try {
      for (const n of readdirSync('/proc')) {
        if (!/^\d+$/.test(n)) continue;
        const pid = Number(n), parent = parentOf(pid, buffer);
        if (parent === null) continue;
        if (pid === root) foundRoot = true;
        const siblings = children.get(parent);
        if (siblings) siblings.push(pid);
        else children.set(parent, [pid]);
      }
    } catch { return null; }
    if (!foundRoot) return null;
    let bytes = 0, tasks = 0;
    const members: string[] = [];
    // Collect resource metrics only from the owned process tree.
    for (const left: { pid: number; parent: number | null }[] = [{ pid: root, parent: null }]; left.length;) {
      const { pid, parent } = left.pop()!;
      for (const child of children.get(pid) ?? []) left.push({ pid: child, parent: pid });
      let text: string;
      try { text = readFileSync(`/proc/${pid}/status`, 'utf8'); } catch {
        if (pid === root || statOf(pid)) return null;
        continue;
      }
      if (parent !== null && Number(/^PPid:\s*(\d+)/m.exec(text)?.[1]) !== parent) return null;
      bytes += Number(/^VmRSS:\s*(\d+)/m.exec(text)?.[1] ?? 0) * 1024;
      tasks += Number(/^Threads:\s*(\d+)/m.exec(text)?.[1] ?? 0);
      const start = statOf(pid)?.start;
      if (start) members.push(`${pid}:${start}`);
    }
    return { bytes, tasks, members };
  },
  async end(pid, dir, seen = []) {
    const members = new Set([...seen, ...(linux.usage(pid)?.members ?? [])]);
    try { process.kill(-pid, 'SIGKILL'); } catch { /* the group is gone */ }
    if (!(await sweep(dir))) return false;
    // A killed process still holds its memory for a while. The first process of the sandbox ends only after all others in it.
    for (const end = performance.now() + GONE_MS; performance.now() < end; await new Promise((r) => setTimeout(r, 10))) {
      for (const m of members) { const [n, start] = m.split(':'), now = statOf(Number(n)); if (!now || now.start !== start || now.released) members.delete(m); }
      if (!members.size) return true;
    }
    return false;
  },
  pin(dir) {
    let fd: number;
    try { fd = openSync(join(dir, 's', SOCKET), O_PATH | constants.O_NOFOLLOW); } catch { return null; }
    // A link here could lead to another service of this machine.
    if (!fstatSync(fd).isSocket()) { closeSync(fd); return null; }
    return { path: `/proc/self/fd/${fd}`, close: () => closeSync(fd) };
  },
};

const SANDBOX_EXEC = '/usr/bin/sandbox-exec', PS = '/bin/ps';
const quoted = (path: string): string => { if (/["\\\n]/.test(path)) throw new Error('unusable path'); return `"${path}"`; };

/**
 * The rules for macOS. All is denied but what is named: system libraries, Metal,
 * the runtime, the model and one socket. It was written from the public format
 * and has never run on a Mac, so the proof in process.ts decides, not this text.
 */
export function seatbeltRules(plan: Pick<Plan, 'dir' | 'program' | 'support' | 'model' | 'trees'>): string {
  const socket = join(plan.dir, 's');
  return [
    '(version 1)', '(deny default)', '(allow process-fork)', '(allow signal (target self))', '(allow sysctl-read)',
    `(allow process-exec (literal ${quoted(plan.program.path)}) ${plan.trees.map((t) => `(subpath ${quoted(t)})`).join(' ')})`,
    '(allow file-read-metadata)',
    `(allow file-read* ${['/System', '/usr/lib', '/usr/share', '/Library/Apple', '/private/var/db/dyld', ...plan.trees].map((p) => `(subpath ${quoted(p)})`).join(' ')} (literal "/dev/null") (literal "/dev/urandom") ${[plan.program, ...plan.support, ...plan.model].map((f) => `(literal ${quoted(f.path)})`).join(' ')})`,
    `(allow file-read* file-write* (subpath ${quoted(socket)}))`, '(allow file-write-data (literal "/dev/null"))',
    '(allow iokit-open)', '(allow mach-lookup (global-name "com.apple.MTLCompilerService") (global-name "com.apple.gpumemd.source"))',
    `(allow network-bind network-inbound (local unix-socket (subpath ${quoted(socket)})))`,
  ].join('\n');
}

const inGroup = (group: number): Usage | null => {
  const r = spawnSync(PS, ['-A', '-o', 'pgid=,rss='], { encoding: 'utf8', timeout: 5000, env: {} });
  if (r.status !== 0) return null;
  const rows = r.stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([g]) => g === group);
  return { bytes: rows.reduce((n, [, kb]) => n + (kb ?? 0) * 1024, 0), tasks: rows.length };
};

/** Darwin has no descriptor binds, no process namespace and no memory limit for a group: files are given by path and checked again after loading. */
export const darwin: Platform = {
  name: 'seatbelt',
  missing: () => [SANDBOX_EXEC, PS].filter((t) => !executable(t)),
  command(plan) {
    const socket = join(plan.dir, 's'), model = plan.model[0]?.path ?? socket;
    const { args, env } = fillAll(plan, { socket: join(socket, SOCKET), model: model.slice(0, model.lastIndexOf('/')), support: (n) => plan.support.find((f) => f.name === n)?.path ?? n });
    return { file: SANDBOX_EXEC, args: ['-p', seatbeltRules(plan), plan.program.path, ...args], env: { ...env, HOME: socket, TMPDIR: socket }, fds: [] };
  },
  usage: (pid) => { const u = inGroup(pid); return u?.tasks ? u : null; },
  async end(pid) {
    for (let i = 0; i < 500; i++) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* the group is gone */ }
      if (inGroup(pid)?.tasks === 0) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  },
  pin(dir) {
    const path = join(realpathSync(dir), 's', SOCKET);
    return lstatSync(path, { throwIfNoEntry: false })?.isSocket() ? { path, close: () => {} } : null;
  },
};

export const platformHere = (): Platform | null => ({ linux, darwin } as Partial<Record<NodeJS.Platform, Platform>>)[process.platform] ?? null;
