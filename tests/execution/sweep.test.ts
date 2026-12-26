import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sweep } from '../../src/execution/sweep.ts';

test('what works in the directory of a job is ended, whatever session it is in, and nothing else', { skip: process.platform === 'linux' ? false : 'reads /proc' }, async () => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'sweep-')), dir = join(base, 'job'), started: ChildProcess[] = [];
  mkdirSync(join(dir, 'in'), { recursive: true }); mkdirSync(`${dir}x`);
  const start = async (cwd: string, name = 'none', argv0?: string): Promise<ChildProcess> => {
    const c = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)', '--', name], { cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'], ...(argv0 ? { argv0 } : {}) });
    started.push(c); await new Promise((r) => c.stdout!.once('data', r)); return c;
  };
  try {
    const theirs = [await start(dir), await start(join(dir, 'in')), await start('/', join(dir, 'in'), '/usr/bin/bwrap')];
    // A neighbour with a longer name, somebody who reads a file of the job, the sandbox of another job, and the watcher.
    const others = [await start(`${dir}x`), await start('/', join(dir, 'in')), await start('/', join(`${dir}x`, 'in'), '/usr/bin/bwrap'), await start('/', dir)];
    assert.equal(await sweep(dir), true);
    await Promise.all(theirs.map((c) => c.signalCode ?? new Promise((r) => c.once('exit', r))));
    assert.deepEqual([theirs.map((c) => c.signalCode), others.map((c) => c.signalCode)], [['SIGKILL', 'SIGKILL', 'SIGKILL'], [null, null, null, null]]);
  } finally {
    for (const c of started) c.kill('SIGKILL');
    rmSync(base, { recursive: true, force: true });
  }
});
