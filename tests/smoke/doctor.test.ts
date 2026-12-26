import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nodeRefusal, nodeVersionProblem } from '../../bin/node-version.mjs';
import { main } from '../../src/cli/main.ts';
import { validate } from '../../src/core/json-schema.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';
import { buildSyntheticRepo } from '../../src/testing/synthetic-repo.ts';

const scratch = mkdtempSync(join(tmpdir(), 'sceno-doctor-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'command', 'code', 'status', 'reason', 'productSha', 'fixture', 'fixtureStatus', 'warnings', 'data'],
  properties: {
    schema: { const: 'sceno.model.cli-result/v1' },
    command: { type: ['string', 'null'] },
    code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' },
    status: { enum: ['ok', 'refused', 'error'] },
    reason: { type: ['string', 'null'] },
    productSha: { type: ['string', 'null'], pattern: '^[0-9a-f]{40}$' },
    fixture: { type: 'boolean' },
    fixtureStatus: { enum: ['not-used', 'synthetic', 'failed'] },
    warnings: { type: 'array', items: { type: 'string' } },
    data: { type: ['null', 'object'], additionalProperties: false, properties: {} },
  },
};

async function cli(argv: string[], env: Record<string, string> = {}, root = scratch) {
  const printed: string[] = [];
  const exit = await main(argv, { env, root, print: (t) => printed.push(t) });
  assert.equal(printed.length, 1, 'exactly one document');
  const result = JSON.parse(printed[0] as string);
  const { errors } = validate(RESULT_SCHEMA, { ...result, data: null });
  assert.deepEqual(errors, []);
  return { exit, result, text: printed[0] as string };
}

test('a missing product checkout is an explicit refusal', async () => {
  const { exit, result } = await cli(['doctor', '--offline']);
  assert.deepEqual([exit, result.status, result.code, result.productSha, result.fixture], [2, 'refused', 'PRODUCT_CHECKOUT_MISSING', null, false]);
  for (const path of [join(scratch, 'absent'), scratch]) {
    const r = await cli(['doctor', '--offline', '--product', path]);
    assert.deepEqual([r.exit, r.result.code], [2, 'PRODUCT_CHECKOUT_MISSING']);
    assert.ok(!r.text.includes(scratch), 'local paths stay out of the result');
  }
});

test('a repository without the pinned commit is refused', async () => {
  const repo = buildSyntheticRepo();
  try {
    const { exit, result } = await cli(['doctor', '--offline'], { SCENO_PRODUCT_PATH: repo.dir });
    assert.deepEqual([exit, result.code, result.productSha], [2, 'PRODUCT_COMMIT_MISSING', null]);
    assert.match(result.reason, new RegExp(PRODUCT_SHA));
  } finally { repo.dispose(); }
});

test('fixture mode is visibly synthetic and byte-identical on repeat', async () => {
  const a = await cli(['doctor', '--offline', '--fixture']);
  const b = await cli(['doctor', '--offline', '--fixture']);
  assert.equal(a.text, b.text);
  assert.deepEqual([a.exit, a.result.status, a.result.fixture, a.result.fixtureStatus], [0, 'ok', true, 'synthetic']);
  assert.match(a.result.warnings[0], /^SYNTHETIC/);
  assert.notEqual(a.result.productSha, PRODUCT_SHA);
});

test('unrecognized flags, commands and combinations are refused', async () => {
  const cases: [string[], string][] = [
    [['doctor', '--offline', '--online'], 'BAD_ARGUMENTS'],
    [['doctor', '--offline', 'extra'], 'BAD_ARGUMENTS'],
    [['doctor', '--offline', '--fixture', '--product', '.'], 'BAD_ARGUMENTS'],
    [['doctor'], 'OFFLINE_REQUIRED'],
    [['../main'], 'UNKNOWN_COMMAND'],
    [['help', '--bogus'], 'BAD_ARGUMENTS'],
    [['doctor', '--offline', '--product', ''], 'BAD_ARGUMENTS'],
    [['nope'], 'UNKNOWN_COMMAND'],
    [[], 'NO_COMMAND'],
  ];
  for (const [argv, code] of cases) {
    const { exit, result } = await cli(argv);
    assert.deepEqual([exit, result.code], [2, code], argv.join(' '));
  }
});

test('the local configuration file is closed and read from the root', async () => {
  const root = mkdtempSync(join(scratch, 'root-'));
  const write = (v: unknown): void => writeFileSync(join(root, 'sceno.local.json'), typeof v === 'string' ? v : JSON.stringify(v));
  write({ schema: 'sceno.model.local-config/v1', productPath: 'absent' });
  assert.equal((await cli(['doctor', '--offline'], {}, root)).result.code, 'PRODUCT_CHECKOUT_MISSING');
  for (const bad of ['{', { schema: 'sceno.model.local-config/v1', token: 'x' }, { schema: 'other' }]) {
    write(bad);
    assert.equal((await cli(['doctor', '--offline'], {}, root)).result.code, 'INVALID_LOCAL_CONFIG');
  }
});

test('only Node 22.18 and later 22.x are supported', () => {
  for (const good of ['22.18.0', 'v22.24.0']) assert.equal(nodeVersionProblem(good), null);
  for (const bad of ['20.19.0', '22.17.1', '23.0.0', '24.1.0', '', 'x']) assert.match(nodeVersionProblem(bad) ?? '', /not supported/);
  const doc = nodeRefusal('20.19.0', 'doctor');
  assert.deepEqual(validate(RESULT_SCHEMA, doc).errors, []);
  assert.deepEqual([doc['code'], doc['status']], ['UNSUPPORTED_NODE', 'refused']);
});

test('the installed entry point prints only JSON and maps the exit code', () => {
  const bin = fileURLToPath(new URL('../../bin/sceno-model.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [bin, 'doctor', '--offline', '--fixture'], { encoding: 'utf8', env: { PATH: process.env['PATH'] } });
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.equal(JSON.parse(r.stdout).status, 'ok');
  assert.equal(spawnSync(process.execPath, [bin, 'nope']).status, 2);
});

test('a launcher on another Node refuses with exit code 2 and loads nothing', () => {
  // Another version, told to the launcher before it runs. A hook refuses every TypeScript file.
  const pretend = `Object.defineProperty(process.versions, 'node', { value: '20.19.0' }); import('node:module').then((m) => m.register('data:text/javascript,' + encodeURIComponent("export const load = (url, c, next) => { if (url.endsWith('.ts')) throw new Error('loaded ' + url); return next(url, c); }")));`;
  const run = (name: string, ...args: string[]) => spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(pretend)}`, fileURLToPath(new URL(`../../bin/${name}`, import.meta.url)), ...args], { encoding: 'utf8', env: { PATH: process.env['PATH'] } });
  const r = run('sceno-model.mjs', 'doctor', '--offline');
  assert.equal(r.status, 2, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual([doc.code, doc.status, doc.command], ['UNSUPPORTED_NODE', 'refused', 'doctor']);
  for (const other of [run('run-tests.mjs', 'tests/none.test.ts'), run('run.mjs', 'scripts/none.ts')]) {
    assert.equal(other.status, 2, other.stderr);
    assert.match(other.stderr, /Node 20\.19\.0 is not supported/);
  }
});

test('a fixture that cannot be built is reported as failed, without the local path', () => {
  const bin = fileURLToPath(new URL('../../bin/sceno-model.mjs', import.meta.url));
  const TMPDIR = join(scratch, 'private-name');
  const r = spawnSync(process.execPath, [bin, 'doctor', '--offline', '--fixture'], { encoding: 'utf8', env: { PATH: process.env['PATH'], TMPDIR } });
  const result = JSON.parse(r.stdout);
  assert.deepEqual([r.status, result.status, result.fixture, result.fixtureStatus], [1, 'error', true, 'failed']);
  assert.ok(!r.stdout.includes('private-name'));
});

test('every launcher checks the Node version before importing anything newer', () => {
  for (const name of ['run.mjs', 'run-tests.mjs', 'sceno-model.mjs']) {
    const text = readFileSync(fileURLToPath(new URL(`../../bin/${name}`, import.meta.url)), 'utf8');
    const imports = [...text.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
    for (const from of imports) assert.ok(['./node-version.mjs', 'node:path', 'node:child_process', 'node:url'].includes(from as string), `${name}: ${from}`);
    assert.ok(!/^import \{[^}]*globSync/m.test(text));
  }
});
