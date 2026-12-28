/**
 * Runs the renderer where it can read only the system's programs, its Python
 * and its own folder, write only that folder, and reach no network. Needs
 * bubblewrap on Linux. It shares the machine's kernel: this is not a virtual machine.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { Refusal } from '../../core/refusal.ts';

const BWRAP = '/usr/bin/bwrap', PRLIMIT = '/usr/bin/prlimit';
/** Folders that no Python needs whole. Showing one would show everything of somebody. */
const TOO_WIDE = ['/', '/home', '/root', '/tmp', '/var', '/etc', '/mnt', '/media', '/opt', '/run'];

export interface Bounds { folder: string; memoryBytes: number; fileBytes: number; seconds: number }

/**
 * What a Python needs to start: `bin` and `lib` of its folder, and of the one its virtual environment was made from.
 * Worked out from the files. Asking the Python itself would run it outside the sandbox.
 */
function pythonFiles(python: string): string[] {
  const above = (p: string): string => dirname(dirname(p));
  let real: string;
  try { real = realpathSync(python); } catch { throw new Refusal('RENDERER_MISSING', `${python} is not there`); }
  if (!isAbsolute(python)) throw new Refusal('RENDERER_MISSING', 'the sandbox needs the whole path of the Python');
  const config = join(above(python), 'pyvenv.cfg'), home = existsSync(config) ? /^home\s*=\s*(.+?)\s*$/m.exec(readFileSync(config, 'utf8'))?.[1] : undefined;
  const folders = [above(python), above(real), ...(home && isAbsolute(home) ? [dirname(home)] : [])].flatMap((x) => (existsSync(x) ? [x, realpathSync(x)] : []));
  return [...new Set(folders)].filter((x) => x !== '/usr' && !x.startsWith('/usr/')).flatMap((x) => {
    const lib = join(x, 'lib');
    if (TOO_WIDE.includes(x) || x === process.env.HOME || !existsSync(lib) || !readdirSync(lib).some((n) => n.startsWith('python'))) throw new Refusal('ISOLATION_UNSAFE', `${x} is not a folder that holds only a Python`);
    return ['bin', 'lib', 'lib64', 'pyvenv.cfg'].map((n) => join(x, n)).filter(existsSync);
  });
}

/** `/bin`, `/lib` and so on, as this system has them: links into `/usr`, or folders. */
function system(): string[] {
  return ['/bin', '/sbin', '/lib', '/lib64'].filter(existsSync).flatMap((p) => {
    try { return ['--symlink', readlinkSync(p), p]; } catch { return ['--ro-bind', p, p]; }
  });
}

/** The program and arguments that run `python` within the bounds. The memory limit is for each process and its private memory; shared memory and the number of processes have none. Refuses if this machine cannot do it. */
export function sandboxed(python: string, args: readonly string[], b: Bounds): [string, string[]] {
  if (process.platform !== 'linux' || !existsSync(BWRAP) || !existsSync(PRLIMIT)) throw new Refusal('ISOLATION_MISSING', 'the sandbox needs Linux with bubblewrap and prlimit');
  const box = [
    // Nobody's number inside. The number outside stays the caller's, so whatever the kernel shows as a file has to be read-only.
    '--unshare-all', '--unshare-user', '--uid', '65534', '--gid', '65534', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--clearenv',
    '--ro-bind', '/usr', '/usr', ...system(), '--proc', '/proc', '--remount-ro', '/proc', '--dev', '/dev', ...['/dev/shm', '/tmp'].flatMap((x) => ['--size', String(64 * 1024 * 1024), '--tmpfs', x]),
    ...pythonFiles(python).flatMap((x) => ['--ro-bind', x, x]), '--bind', b.folder, b.folder, '--remount-ro', '/dev', '--remount-ro', '/', '--chdir', b.folder,
    ...Object.entries(environment(b.folder)).flatMap(([k, v]) => ['--setenv', k, v]),
  ];
  // Probed with the same flags: some systems have the program and forbid what it does.
  const probe = spawnSync(BWRAP, [...box, '/usr/bin/true'], { encoding: 'utf8', timeout: 20_000 });
  if (probe.status !== 0) throw new Refusal('ISOLATION_MISSING', `bubblewrap does not work here: ${probe.stderr.trim().slice(-300)}`);
  return [BWRAP, [...box, '--', PRLIMIT, `--data=${b.memoryBytes}`, `--fsize=${b.fileBytes}`, '--core=0', '--nofile=256', `--cpu=${b.seconds}`, '--', python, ...args]];
}

/** Nothing of the caller's environment is passed on: it may hold secrets, and Blender reads settings from it. */
export const environment = (folder: string): Record<string, string> => ({ PATH: '/usr/bin:/bin', HOME: folder, TMPDIR: folder, BLENDER_USER_RESOURCES: folder });
