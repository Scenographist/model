import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { productFromEnvironment, productSource } from '../../../src/spatial/geometry/product-modules.ts';
import { buildSyntheticRepo, type SyntheticCommit } from '../../../src/testing/synthetic-repo.ts';

const lock = (integrity: string) => JSON.stringify({ packages: { 'node_modules/dep': { version: '1.0.0', integrity } } });
const FILES: SyntheticCommit = {
  message: 'synthetic: modules',
  files: {
    'package-lock.json': lock('sha512-pinned'),
    'a/main.ts': "import { b } from './b';\nimport { c } from '../c';\nexport class Box { constructor(readonly size: number) {} }\nexport const sum: number = b + c;\n",
    'a/b.ts': 'export const b = 1;\n',
    'c/index.ts': 'export const c = 2;\n',
    'a/uses-dep.ts': "import dep from 'dep';\nexport const value = dep;\n",
    'a/dangling.ts': "import './nowhere';\n",
  },
};
function repo(t: TestContext) {
  const r = buildSyntheticRepo([FILES]);
  t.after(() => r.dispose());
  return r;
}
function install(t: TestContext, integrity: string, version = '1.0.0') {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-modules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'node_modules/dep'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'node_modules/.package-lock.json'), lock(integrity));
  writeFileSync(join(dir, 'node_modules/dep/package.json'), JSON.stringify({ name: 'dep', version, type: 'module', main: 'index.js' }));
  writeFileSync(join(dir, 'node_modules/dep/index.js'), 'export default 42;\n');
  return dir;
}

test('modules come from the commit, never from the working tree', async (t) => {
  const r = repo(t);
  mkdirSync(join(r.dir, 'a'));
  writeFileSync(join(r.dir, 'a/b.ts'), 'export const b = 1000;\n');
  const m = await productSource(r.dir, undefined, r.head).load('a/main.ts');
  assert.equal(m['sum'], 3);
  assert.equal(new m['Box'](4).size, 4);
});

test('a package must be the one the pinned lockfile names', async (t) => {
  const r = repo(t), at = (modules?: string) => productSource(r.dir, modules, r.head).load('a/uses-dep.ts');
  assert.equal((await at(install(t, 'sha512-pinned')))['value'], 42);
  await assert.rejects(at(install(t, 'sha512-other')), { code: 'PRODUCT_MODULES_MISMATCH' });
  await assert.rejects(at(install(t, 'sha512-pinned', '1.0.1')), { code: 'PRODUCT_MODULES_MISMATCH' });
  await assert.rejects(at(), { code: 'PRODUCT_MODULES_MISSING' });
});

test('missing files, commits and settings are refused by name', async (t) => {
  const r = repo(t), source = productSource(r.dir, undefined, r.head);
  assert.throws(() => source.text('a/none.ts'), { code: 'PRODUCT_FILE_MISSING' });
  await assert.rejects(source.load('a/dangling.ts'), { code: 'PRODUCT_FILE_MISSING' });
  assert.throws(() => productSource(r.dir), { code: 'PRODUCT_COMMIT_MISSING' });
  assert.deepEqual(productFromEnvironment({}), { unavailable: 'SCENO_PRODUCT_PATH is not set' });
  assert.match((productFromEnvironment({ SCENO_PRODUCT_PATH: r.dir }) as { unavailable: string }).unavailable, /PRODUCT_COMMIT_MISSING/);
});
