import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const light = { points: [[0, 0, 0]], normals: [[0, 1, 0]], lights: [[0, 3, 0, 90]], triangles: [] };
const rays = { rays: [[0, 0.5, 0.5, 1, 0, 0, 1]], boxes: [[2, 0, 0, 3, 1, 1]] };

// A local fixture for the recipe's checked boundary. Real worker execution is exercised in worker.test.mjs.
async function attempt(t, { work = 'light', scene = light, reply = { lux: [[10]] }, change } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sceno-recipe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, 'bundle'), output = work === 'light' ? 'light' : 'hits';
  await Promise.all(['in', 'out', 'bundle'].map(name => mkdir(join(dir, name))));
  const source = JSON.stringify(scene);
  const recipe = join(bundle, 'recipe.mjs');
  await copyFile(new URL('./recipe.mjs', import.meta.url), recipe);
  await writeFile(join(dir, 'in', 'scene'), source);
  await writeFile(join(dir, 'job.json'), JSON.stringify({
    recipe: { id: `native.${work}`, version: '1' },
    outputs: [output, 'receipt'].map(name => ({ name, path: `out/${name}` })),
  }));
  await writeFile(join(bundle, 'sceno-job'), `#!${process.execPath}
    process.on('uncaughtException', error => { console.error(error.message); process.exit(1); });
    const fs = process.getBuiltinModule('node:fs');
    const [input, output] = process.argv.slice(5);
    fs.appendFileSync('executions', '1');
    const changed = ${JSON.stringify(change ?? null)};
    if (changed !== null) fs.writeFileSync(input, JSON.stringify(changed));
    fs.writeFileSync(output, ${JSON.stringify(JSON.stringify(reply))});
    console.log(JSON.stringify({ items: 1, device: { class: 'cpu', name: 'cpu', driver: null } }));
  `, { mode: 0o700 });
  const run = () => new Promise(resolve => {
    const child = spawn(process.execPath, [recipe, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', data => { error += data; });
    child.on('close', status => resolve({ status, error }));
  });
  return { dir, output, source, run };
}

test('one attempt runs once and its receipt names the published bytes', async t => {
  const { dir, output, source, run } = await attempt(t);
  const replies = await Promise.all([run(), run()]);
  assert.deepEqual(replies.map(r => r.status).sort(), [0, 2], replies.map(r => r.error).join('\n'));
  assert.match(replies.find(r => r.status === 2).error, /ATTEMPT_ALREADY_STARTED/);
  assert.equal(await readFile(join(dir, 'executions'), 'utf8'), '1');
  const bytes = await readFile(join(dir, 'out', output));
  const receipt = JSON.parse(await readFile(join(dir, 'out', 'receipt'), 'utf8'));
  const digest = value => createHash('sha256').update(value).digest('hex');
  assert.equal(receipt.inputs[0].sha256, digest(source));
  assert.equal(receipt.outputs[0].sha256, digest(bytes));
});

test('an input changed while the worker ran leaves no result or receipt', async t => {
  const { dir, run } = await attempt(t, { change: { ...light, lights: [[0, 3, 0, 180]] } });
  const reply = await run();
  assert.equal(reply.status, 2, reply.error);
  assert.match(reply.error, /INPUT_CHANGED/);
  assert.deepEqual(await readdir(join(dir, 'out')), []);
});

test('an attempt does not replace an existing receipt or leave an unmatched output', async t => {
  const { dir, run } = await attempt(t);
  await writeFile(join(dir, 'out', 'receipt'), 'previous receipt');
  const reply = await run();
  assert.equal(reply.status, 2, reply.error);
  assert.match(reply.error, /OUTPUT_EXISTS/);
  assert.equal(await readFile(join(dir, 'out', 'receipt'), 'utf8'), 'previous receipt');
  assert.deepEqual(await readdir(join(dir, 'out')), ['receipt']);
});

test('a hit beyond the requested ray end is refused', async t => {
  const { dir, run } = await attempt(t, { work: 'rays', scene: rays, reply: { hits: [[0, 2]] } });
  const reply = await run();
  assert.equal(reply.status, 2, reply.error);
  assert.match(reply.error, /INCOMPLETE/);
  assert.deepEqual(await readdir(join(dir, 'out')), []);
});
