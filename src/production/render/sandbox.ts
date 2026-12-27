/**
 * Runs the renderer where it can read only the system's programs, its Python
 * and its own folder, write only that folder, and reach no network. Needs
 * bubblewrap on Linux. It shares the machine's kernel: this is not a virtual machine.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { Refusal } from '../../core/refusal.ts';

const BWRAP = '/usr/bin/bwrap', PRLIMIT = '/usr/bin/prlimit';
/** Folders that no Python needs whole. Showing one would show everything of somebody. */
const TOO_WIDE = ['/', '/home', '/root', '/tmp', '/var', '/etc', '/mnt', '/media', '/opt', '/run'];

export interface Bounds { folder: string; memoryBytes: number; fileBytes: number; seconds: number }

/** The folders a Python lives in: a virtual environment has two. */
function pythonFolders(python: string): string[] {
  const r = spawnSync(python, ['-I', '-c', 'import json,sys;print(json.dumps([sys.prefix,sys.base_prefix]))'], { encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin' } });
  let found: unknown;
  try { found = JSON.parse(r.stdout); } catch { throw new Refusal('RENDERER_MISSING', `${python} is no Python that starts`); }
  if (!Array.isArray(found) || !found.every((x) => typeof x === 'string' && existsSync(x))) throw new Refusal('RENDERER_MISSING', `${python} does not say where it lives`);
  const real = [...new Set((found as string[]).flatMap((x) => [x, realpathSync(x)]))].filter((x) => x !== '/usr' && !x.startsWith('/usr/'));
  const wide = real.find((x) => TOO_WIDE.includes(x) || x === process.env.HOME);
  if (wide !== undefined) throw new Refusal('ISOLATION_UNSAFE', `the Python lives in ${wide}, and showing that would show too much`);
  return real;
}

/** `/bin`, `/lib` and so on, as this system has them: links into `/usr`, or folders. */
function system(): string[] {
  return ['/bin', '/sbin', '/lib', '/lib64'].filter(existsSync).flatMap((p) => {
    try { return ['--symlink', readlinkSync(p), p]; } catch { return ['--ro-bind', p, p]; }
  });
}

/** The program and arguments that run `command` within the bounds. Refuses if this machine cannot do it. */
export function sandboxed(python: string, args: readonly string[], b: Bounds): [string, string[]] {
  if (process.platform !== 'linux' || !existsSync(BWRAP) || !existsSync(PRLIMIT)) throw new Refusal('ISOLATION_MISSING', 'the sandbox needs Linux with bubblewrap and prlimit');
  const box = [
    '--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--clearenv',
    '--ro-bind', '/usr', '/usr', ...system(), '--proc', '/proc', '--dev', '/dev', '--size', String(64 * 1024 * 1024), '--tmpfs', '/tmp',
    ...pythonFolders(python).flatMap((x) => ['--ro-bind', x, x]), '--bind', b.folder, b.folder, '--chdir', b.folder,
    ...Object.entries(environment(b.folder)).flatMap(([k, v]) => ['--setenv', k, v]),
  ];
  // Probed with the same flags: some systems have the program and forbid what it does.
  const probe = spawnSync(BWRAP, [...box, '/usr/bin/true'], { encoding: 'utf8', timeout: 20_000 });
  if (probe.status !== 0) throw new Refusal('ISOLATION_MISSING', `bubblewrap does not work here: ${probe.stderr.trim().slice(-300)}`);
  return [BWRAP, [...box, '--', PRLIMIT, `--data=${b.memoryBytes}`, `--fsize=${b.fileBytes}`, '--core=0', '--nofile=256', `--cpu=${b.seconds}`, '--', python, ...args]];
}

/** Nothing of the caller's environment is passed on: it may hold secrets, and Blender reads settings from it. */
export const environment = (folder: string): Record<string, string> => ({ PATH: '/usr/bin:/bin', HOME: folder, TMPDIR: folder, BLENDER_USER_RESOURCES: folder });
