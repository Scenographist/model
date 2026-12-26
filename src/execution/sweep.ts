// Ends whatever is left of one job (#17). The kernel ends the job with its owner and Bubblewrap with its parent, but
// Bubblewrap asks for that only part-way through its own start, and by then it has left the process group.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';

const BWRAP = '/usr/bin/bwrap';
/** Processes that work in the private directory of a job, and its sandbox, which works elsewhere and is given folders in it. */
function membersOf(dir: string): number[] {
  return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number).filter((pid) => {
    if (pid === process.pid) return false;
    try {
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      if (cwd === dir || cwd.startsWith(`${dir}/`)) return true;
    } catch { /* gone, or not ours to look at */ }
    // Only a sandbox. Somebody who reads a file of the job with another program names the directory too.
    try { const [program, ...args] = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); return program === BWRAP && args.some((a) => a.startsWith(`${dir}/`)); } catch { return false; }
  });
}

/** `dir` is a private directory with a random name. Whoever steps into it while the job runs, such as a shell, is ended too. False when something is still there after all tries. */
export async function sweep(dir: string): Promise<boolean> {
  for (let tries = 0, quiet = 0; tries < 500; tries++) {
    let found: number[] | null = null;
    try { found = membersOf(dir); } catch { /* no free file descriptor: nobody knows, so look again */ }
    for (const pid of found ?? []) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    // A process may start another between two looks.
    quiet = !found || found.length ? 0 : quiet + 1;
    if (quiet === 2) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}
