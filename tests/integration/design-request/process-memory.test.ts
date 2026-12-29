import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { solverPeakOf } from './process-memory.ts';

test('solver RSS comes from children of planner threads and only the expected executable', (t) => {
  const proc = mkdtempSync(join(tmpdir(), 'sceno-process-memory-'));
  t.after(() => rmSync(proc, { recursive: true, force: true }));
  const put = (path: string, contents: string): void => {
    const dest = join(proc, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  };
  const solver = '/fixture/sceno-native';
  put('10/task/10/children', '');
  put('10/task/11/children', '20 21 22 23 ');
  put('20/status', 'Name:\tpython\nPPid:\t10\nVmHWM:\t9000 kB\n');
  symlinkSync('/fixture/python', join(proc, '20/exe'));
  put('22/status', 'Name:\tsceno-native\nPPid:\t10\nVmHWM:\t1200 kB\n');
  symlinkSync(solver, join(proc, '22/exe'));
  put('23/status', 'Name:\tsceno-native\nPPid:\t99\nVmHWM:\t5000 kB\n');
  symlinkSync(solver, join(proc, '23/exe'));
  assert.equal(solverPeakOf(10, solver, proc), 1200 * 1024);
  assert.equal(solverPeakOf(10, '/fixture/other-solver', proc), null);
  rmSync(join(proc, '10/task/10/children'));
  rmSync(join(proc, '10/task/11/children'));
  assert.equal(solverPeakOf(10, solver, proc), 1200 * 1024);
  assert.equal(solverPeakOf(10, '/fixture/other-solver', proc), null);
});
