import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SOLVER_OBSERVER = fileURLToPath(new URL('./observe-solver.py', import.meta.url));

export function processPeak(pid: number | undefined): number | null {
  if (pid === undefined) return null;
  try {
    const high = /^VmHWM:[ \t]+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return high ? Number(high[1]) * 1024 : null;
  } catch { return null; }
}

/** An empty, invalid or zero reading supplies no evidence. */
export function solverPeak(samples: string): number | null {
  const rows = samples.trim().split('\n');
  if (!rows.every((row) => /^[1-9]\d*$/.test(row) && Number.isSafeInteger(Number(row)))) return null;
  return Math.max(...rows.map(Number));
}
