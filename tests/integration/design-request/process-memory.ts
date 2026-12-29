import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

const highWater = (status: string): number | null => {
  const high = /^VmHWM:[ \t]+(\d+) kB$/m.exec(status);
  return high ? Number(high[1]) * 1024 : null;
};

export function processPeak(pid: number | undefined, proc = '/proc'): number | null {
  if (pid === undefined) return null;
  try { return highWater(readFileSync(join(proc, String(pid), 'status'), 'utf8')); } catch { return null; }
}

/** Linux attributes the child to the task that spawned it, which may be a request thread. */
export function solverPeakOf(planner: number | undefined, program: string, proc = '/proc'): number | null {
  if (planner === undefined) return null;
  const tasks = join(proc, String(planner), 'task');
  let threads: string[];
  try { threads = readdirSync(tasks); } catch { return null; }
  const children = new Set<number>();
  let hasLists = false;
  for (const thread of threads) {
    try {
      const list = readFileSync(join(tasks, thread, 'children'), 'utf8');
      hasLists = true;
      for (const pid of list.trim().split(/\s+/)) {
        if (/^[1-9]\d*$/.test(pid)) children.add(Number(pid));
      }
    } catch { /* The thread can exit between listing and reading. */ }
  }
  // Some Linux kernels omit task children files. Status still names the owning parent process.
  if (!hasLists) {
    try { for (const pid of readdirSync(proc)) if (/^[1-9]\d*$/.test(pid)) children.add(Number(pid)); } catch { return null; }
  }
  let highest = 0;
  for (const pid of children) {
    try {
      if (readlinkSync(join(proc, String(pid), 'exe')) !== program) continue;
      const status = readFileSync(join(proc, String(pid), 'status'), 'utf8');
      if (Number(/^PPid:[ \t]+(\d+)$/m.exec(status)?.[1]) === planner) highest = Math.max(highest, highWater(status) ?? 0);
    } catch { /* The child can exit before it is sampled. */ }
  }
  return highest || null;
}
