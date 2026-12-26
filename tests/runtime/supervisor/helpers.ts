import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { Refusal } from '../../../src/core/refusal.ts';
import { linux } from '../../../src/runtime/supervisor/platform.ts';

/** Asked without the supervisor, so that a fault in the supervisor fails and does not skip. */
const works = process.platform === 'linux' && linux.missing().length === 0
  && spawnSync('/usr/bin/bwrap', ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/', '/bin/true'], { env: {} }).status === 0;
export const NEEDS_SANDBOX = works ? false : 'this host has no working Bubblewrap';

export const refusal = (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => { if (e instanceof Refusal) return e.code; throw e; });
/** Processes of this machine whose command line holds a text. */
export const running = (text: string): number[] => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).filter((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').includes(text); } catch { return false; } }).map(Number);
export const until = async (what: () => boolean, ms = 10_000): Promise<boolean> => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (what()) return true; return what(); };
