import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Intent, execute, undo } from './intent-fixture.ts';

const CHILD = fileURLToPath(new URL('./intent-retry.child.ts', import.meta.url));
const base: Intent = { account: 'fixture-actor', project: 'fixture-desk', operation: 'one-intent', attempt: 'a', epoch: 1, revision: 0, delta: 3 };
const tables = ['edits', 'receipts', 'takes', 'debits'] as const;

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'intent-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, db: join(dir, 'fixture.db'), invocations: join(dir, 'invoked') };
}
type Place = ReturnType<typeof setup>;
function seen({ invocations }: Place): number {
  return existsSync(invocations) ? readFileSync(invocations, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}
function inspect({ db }: Place) {
  const independent = new DatabaseSync(db, { readOnly: true });
  try {
    return {
      counts: tables.map((table) => independent.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n']),
      scenes: independent.prepare('SELECT revision,value FROM scenes ORDER BY value,revision').all().map((row) => [row['revision'], row['value']]),
    };
  } finally { independent.close(); }
}

for (const [stop, result, calls] of [
  ['claim', 'COMPLETED', 1], ['dispatch', 'OUTCOME_UNKNOWN', 0], ['worked', 'OUTCOME_UNKNOWN', 1],
  ['result', 'COMPLETED', 1], ['receipt', 'COMPLETED', 1], ['take', 'COMPLETED', 1],
] as const) {
  test(`restart after ${stop} does not repeat an uncertain intent`, (t) => {
    const place = setup(t), executeHere = (attempt: string) => execute(place.db, place.invocations, { ...base, attempt }, 2, 1);
    const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, JSON.stringify({ ...place, intent: base, stop })], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    if (stop === 'receipt') assert.deepEqual(inspect(place), { counts: [1, 1, 0, 1], scenes: [[1, 3]] });
    assert.equal(executeHere('b'), result);
    assert.equal(executeHere('c'), result);
    assert.equal(seen(place), calls);
    assert.deepEqual(inspect(place), result === 'COMPLETED' ? { counts: [1, 1, 1, 1], scenes: [[1, 3]] } : { counts: [0, 0, 0, 0], scenes: [] });
  });
}

function concurrent(place: Place, attempt: string): Promise<string> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, JSON.stringify({ ...place, intent: { ...base, attempt } })], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '', error = '';
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { error += data.toString(); });
    child.once('error', reject);
    child.once('close', (status) => status === 0 ? resolve(output) : reject(new Error(error)));
  });
}

test('simultaneous retry, intentional repeats, new epochs, conflicts, other scopes and retained expiry', async (t) => {
  const place = setup(t), run = (i: Intent, now = 2, epoch = 1) => execute(place.db, place.invocations, i, now, epoch);
  const two = await Promise.all([concurrent(place, 'simultaneous-1'), concurrent(place, 'simultaneous-2')]);
  assert.ok(two.includes('COMPLETED') && two.every((r) => r === 'COMPLETED' || r === 'OUTCOME_UNKNOWN'));
  assert.equal(seen(place), 1);
  assert.deepEqual(inspect(place), { counts: [1, 1, 1, 1], scenes: [[1, 3]] });
  assert.equal(run({ ...base, attempt: 'conflict', delta: 7 }), 'INTENT_CONFLICT');
  assert.equal(run({ ...base, operation: 'new-id', attempt: 'simultaneous-1' }), 'INTENT_CONFLICT');
  assert.equal(run({ ...base, attempt: 'new-epoch' }, 3, 2), 'NOT_PERMITTED');
  assert.equal(run({ ...base, attempt: 'stale' }, 60_001), 'OUTCOME_UNKNOWN');
  const intentional = { ...base, operation: 'intentional-repeat', attempt: 'new-attempt', revision: 1 };
  assert.equal(run(intentional), 'COMPLETED');
  assert.equal(run({ ...base, account: 'other-actor' }), 'COMPLETED');
  assert.equal(seen(place), 3);
  assert.deepEqual(inspect(place), { counts: [3, 3, 3, 3], scenes: [[1, 3], [2, 6]] });
  assert.equal(undo(place.db, base, 1), 'STALE_REVISION');
  assert.equal(undo(place.db, intentional, 2), 'NOT_PERMITTED');
  assert.equal(undo(place.db, { ...intentional, delta: 9 }, 1), 'INTENT_CONFLICT');
  assert.equal(undo(place.db, intentional, 1), 'COMPLETED');
  assert.equal(undo(place.db, intentional, 1), 'ALREADY_UNDONE');
  assert.deepEqual(inspect(place), { counts: [3, 3, 3, 3], scenes: [[1, 3], [3, 3]] });
});

test('fixture records the added durable bookkeeping time and retained database size', (t) => {
  const place = setup(t), samples = 24;
  const run = (db: string, label: string): number[] => Array.from({ length: samples }, (_, i) => {
    const from = performance.now(), intent = { ...base, project: `${label}-project-${i}` };
    assert.equal(execute(db, place.invocations, intent, 1, 1), 'COMPLETED');
    return performance.now() - from;
  }).sort((a, b) => a - b);
  const memory = run(':memory:', 'memory'), file = run(place.db, 'file'), p95 = (values: number[]): number => values[Math.ceil(values.length * 0.95) - 1]!;
  const retainedBytes = statSync(place.db).size;
  assert.ok(retainedBytes > 0);
  assert.equal(seen(place), samples * 2);
  t.diagnostic(JSON.stringify({ samples, memoryP95Ms: p95(memory), fileP95Ms: p95(file), addedP95Ms: p95(file) - p95(memory), retainedBytes }));
});
