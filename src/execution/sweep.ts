// Ends whatever is left of one job (#17). The kernel ends the job with its owner and Bubblewrap with its parent, but
// Bubblewrap asks for that only part-way through its own start, and by then it has left the process group.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';

/** Processes that work in the private directory of a job, or name it in their command line, as its sandbox does. */
function membersOf(dir: string): number[] {
  return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number).filter((pid) => {
    if (pid === process.pid) return false;
    try {
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      if (cwd === dir || cwd.startsWith(`${dir}/`)) return true;
    } catch { /* gone, or not ours to look at */ }
    // The watcher of the job names the directory too, as a whole argument. A sandbox names only what is in it.
    try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`${dir}/`); } catch { return false; }
  });
}

/** `dir` is a fresh directory with a random name, so nothing else can match. False when something is still there after all tries. */
export async function sweep(dir: string): Promise<boolean> {
  for (let tries = 0, quiet = 0; tries < 500; tries++) {
    const found = membersOf(dir);
    for (const pid of found) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    // A process may start another between two looks.
    quiet = found.length ? 0 : quiet + 1;
    if (quiet === 2) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}
