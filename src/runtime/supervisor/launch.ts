// What exactly will be started. The digests here are what a grant names, so
// they hold no path of this machine.
import { createHash } from 'node:crypto';
import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { digestJson, HEX64 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';

export interface LaunchLimits {
  /** Resident memory of all its processes together, model files included. */
  readonly memoryBytes: number;
  /** Processes and threads together. */
  readonly tasks: number;
  readonly startMs: number;
  /** It is ended after this long, whatever it is doing. */
  readonly lifetimeMs: number;
  /** Also limit private memory in the kernel. Off for GPU runtimes, whose drivers reserve far more than they use. */
  readonly strictMemory: boolean;
}

/**
 * Arguments and environment may use `{socket}`, `{model}` for the model folder
 * and `{support:NAME}`. The sandbox puts its own paths there. Nothing goes
 * through a shell.
 */
export interface Launch {
  readonly program: { readonly path: string; readonly sha256: string };
  /** Single files next to the program, by the name they get there. */
  readonly support: readonly { readonly name: string; readonly path: string; readonly sha256: string }[];
  /** Whole read-only folders, such as a Python environment. They keep their own path, because such folders hold absolute paths. */
  readonly trees: readonly { readonly path: string; readonly digest: string }[];
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** GPU device files. */
  readonly devices: readonly string[];
  readonly limits: LaunchLimits;
}

/** Names the program and all its code. A lone program stands for itself. */
export const buildDigestOf = ({ program, support, trees }: Launch): string =>
  (support.length || trees.length ? digestJson({ program: program.sha256, support: support.map(({ name, sha256 }) => ({ name, sha256 })), trees: trees.map((t) => t.digest) }) : program.sha256);
/** Names how it is started. */
export const launchDigestOf = ({ args, env, devices, limits }: Launch): string => digestJson({ args, env, devices, limits });

const DEVICE = /^\/dev\/(?:nvidia\d{1,2}|nvidiactl|nvidia-uvm|nvidia-uvm-tools|nvidia-caps\/nvidia-cap\d{1,3})$/;
/** Loader switches, credentials and proxies have no place in a compute process. */
const ENV_REFUSED = /TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)|CREDENTIAL|KEY|AUTH|COOKIE|SESSION|PROXY|^LD_|^DYLD_|^PYTHON(?:PATH|HOME|STARTUP)$|^NODE_/;

export function checkLaunch(launch: Launch): void {
  const bad: string[] = [], { program, support, trees, args, env, devices, limits } = launch;
  const plain = (p: string): boolean => p.startsWith('/') && resolve(p) === p && !/[\0\n]/.test(p);
  if (!plain(program.path) || !HEX64.test(program.sha256)) bad.push('program');
  if (support.some((s) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s.name) || s.name === 'program' || !plain(s.path) || !HEX64.test(s.sha256)) || new Set(support.map((s) => s.name)).size !== support.length) bad.push('support files');
  // A tree is shown at its own path, so it must not cover a system folder, or a home folder that the sandbox must hide.
  if (trees.some((t) => !plain(t.path) || !HEX64.test(t.digest) || t.path.split('/').length < 3 || /^\/(?:proc|sys|dev|etc|run|usr|home|root)(?:\/|$)/.test(t.path))) bad.push('trees');
  if (args.length > 256 || args.some((a) => a.length > 4096 || a.includes('\0'))) bad.push('arguments');
  if (Object.entries(env).some(([k, v]) => !/^[A-Z][A-Z0-9_]{0,63}$/.test(k) || ENV_REFUSED.test(k) || v.length > 4096 || v.includes('\0'))) bad.push('environment');
  if (devices.some((d) => !DEVICE.test(d)) || new Set(devices).size !== devices.length) bad.push('devices');
  const within = (n: number, max: number): boolean => Number.isSafeInteger(n) && n > 0 && n <= max;
  if (!within(limits.memoryBytes, 2 ** 50) || !within(limits.tasks, 65_536) || !within(limits.startMs, 600_000) || !within(limits.lifetimeMs, 7 * 86_400_000)) bad.push('limits');
  if (bad.length) throw new Refusal('LAUNCH_REFUSED', bad);
}

/** Changes with every write to the file, also when the old content is put back. Only the system sets the change time. */
const stampText = (s: BigIntStats): string => `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
export const stampOf = (fd: number): string => stampText(fstatSync(fd, { bigint: true }));

const YIELD_BYTES = 256 * 1024 ** 2;
/** Opens a file without following a link and compares it with its digest. The caller owns the descriptor. */
export async function openPinned(path: string, sha256: string | null, signal: AbortSignal): Promise<{ fd: number; sha256: string; stamp: string }> {
  let fd: number;
  try { fd = openSync(realpathOfParent(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw new Refusal('RUNTIME_MISSING', 'a file of the runtime is missing, a link or not readable'); }
  try {
    const stat = fstatSync(fd), stamp = stampOf(fd);
    // On many systems everybody has a group of their own, which may write.
    if (!stat.isFile() || stat.mode & 0o002 || (stat.mode & 0o020 && stat.gid !== process.getgid?.())) throw new Refusal('RUNTIME_MISMATCH', 'a file of the runtime is not a regular file, or others can write to it');
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(4 * 1024 ** 2);
    for (let at = 0, n = 0; (n = readSync(fd, chunk, 0, chunk.length, at)) > 0; at += n) {
      hash.update(chunk.subarray(0, n));
      if (at % YIELD_BYTES === 0) { await new Promise<void>((r) => setImmediate(r)); signal.throwIfAborted(); }
    }
    const found = hash.digest('hex');
    if (sha256 !== null && found !== sha256) throw new Refusal('RUNTIME_MISMATCH', 'a file of the runtime is not the approved one');
    return { fd, sha256: found, stamp };
  } catch (error) { closeSync(fd); throw error; }
}
const realpathOfParent = (path: string): string => join(realpathSync(dirname(path)), path.slice(path.lastIndexOf('/') + 1));

/** The same for a whole folder, without reading its files. */
export function treeStamp(root: string): string {
  const hash = createHash('sha256');
  const walk = (path: string): void => {
    const stat = lstatSync(path, { bigint: true });
    hash.update(`${path}\0${stampText(stat)}\n`);
    if (stat.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name));
  };
  walk(root);
  return hash.digest('hex');
}

/** The digest of a whole folder: every name, kind, link target and content. A link may not leave the folder, except into /usr. */
export async function treeDigest(root: string, signal: AbortSignal): Promise<string> {
  const entries: object[] = [];
  const walk = async (dir: string, at: string): Promise<void> => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), inside = at + name, stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(path), full = resolve(dir, target);
        if (!full.startsWith(`${root}/`) && !full.startsWith('/usr/')) throw new Refusal('RUNTIME_MISMATCH', 'a link in the runtime folder leads out of it');
        entries.push({ path: inside, link: target });
      } else if (stat.isDirectory()) { entries.push({ path: `${inside}/` }); await walk(path, `${inside}/`); }
      else {
        const { fd, sha256 } = await openPinned(path, null, signal);
        closeSync(fd);
        entries.push({ path: inside, sha256, run: (stat.mode & 0o111) !== 0 });
      }
    }
  };
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal('RUNTIME_MISSING', 'the runtime folder is missing or is a link');
  await walk(root, '');
  return digestJson(entries);
}
