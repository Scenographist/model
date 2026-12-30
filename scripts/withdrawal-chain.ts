/**
 * `node bin/run.mjs scripts/withdrawal-chain.ts` — the withdrawal of a source through the whole chain (#293), offline.
 * Fails if a program is missing. Runs all cases in two clean directories with two seeds for the interruptions, then
 * prints the measurements. The programs and variables it needs are in docs/withdrawal.md.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), at = 'tests/integration/withdrawal';
const run = (name: string, seed: string, files: readonly string[]) => new Promise<boolean>((done) => {
  const scratch = mkdtempSync(join(tmpdir(), 'sceno-chain-')), child = spawn(process.execPath, ['bin/run-tests.mjs', ...files.map((f) => `${at}/${f}.test.ts`)], { cwd: root, env: { ...process.env, TMPDIR: scratch, SCENO_WITHDRAWAL_STRICT: '1', SCENO_WITHDRAWAL_SEED: seed }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { text += d; });
  child.on('close', (code) => {
    rmSync(scratch, { recursive: true, force: true });
    const count = (what: string) => Number(new RegExp(`^ℹ ${what} (\\d+)`, 'm').exec(text)?.[1] ?? -1);
    const cancelled = count('cancelled'), ok = code === 0 && count('fail') === 0 && cancelled === 0 && count('skipped') === 0;
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${count('pass')} passed, ${count('fail')} failed, ${cancelled} cancelled, ${count('skipped')} skipped`);
    for (const m of text.matchAll(/measured (\{.*\})/g)) console.log(`       ${m[1]}`);
    if (!ok) console.log(text.slice(-4_000));
    done(ok);
  });
});
// Whole-chain, product and restart cases share CPU with their worker processes.
// Run them in turn so they do not consume one another's fixed test deadlines.
const results: boolean[] = [];
for (const seed of ['1', '2']) {
  results.push(await run(`programs keep running, seed ${seed}`, seed, ['whole']));
  results.push(await run(`product records, seed ${seed}`, seed, ['chain']));
  results.push(await run(`programs start again, seed ${seed}`, seed, ['restart']));
}
results.push(await run('size and time', '1', ['size']));
process.exitCode = results.every(Boolean) ? 0 : 1;
