import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { git } from '../../src/product/git.ts';
import { hygieneProblems, MAX_TRACKED_BYTES } from '../../src/repo-hygiene.ts';
import { buildSyntheticRepo } from '../../src/testing/synthetic-repo.ts';

const file = (path: string, text = '') => ({ path, bytes: Buffer.from(text) });

test('a synthetic repository has the same commits every time, whatever the caller environment', () => {
  const before = process.env['GIT_AUTHOR_NAME'];
  const a = buildSyntheticRepo();
  process.env['GIT_AUTHOR_NAME'] = 'Someone Else';
  const b = buildSyntheticRepo();
  if (before === undefined) delete process.env['GIT_AUTHOR_NAME']; else process.env['GIT_AUTHOR_NAME'] = before;
  try {
    assert.notEqual(a.dir, b.dir);
    assert.deepEqual([a.commits, a.inputDigest], [b.commits, b.inputDigest]);
    // Recorded once; a change here changes every downstream fixture.
    assert.equal(a.head, 'f96886c5d21d80937d1602a342f162f4c3b92622');
    assert.equal(git(a.dir, ['show', `${a.commits[0]}:shared/scene.ts`]).stdout.toString(), 'export const revision = 1;\n');
    assert.equal(git(a.dir, ['show', `${a.head}:shared/scene.ts`]).stdout.toString(), 'export const revision = 2;\n');
  } finally { a.dispose(); b.dispose(); }
});

test('a synthetic repository can delete a file and refuses paths that leave it', () => {
  const repo = buildSyntheticRepo([{ message: 'a', files: { 'x.txt': 'x', 'y.txt': 'y' } }, { message: 'b', files: { 'x.txt': null } }]);
  try {
    assert.equal(git(repo.dir, ['ls-tree', '-r', '--name-only', repo.head]).stdout.toString(), 'y.txt\n');
  } finally { repo.dispose(); }
  for (const path of ['../x', '/x', 'a/../../x', '.git/config', 'a//b', 'a/']) {
    assert.throws(() => buildSyntheticRepo([{ message: 'a', files: { [path]: 'x' } }]), RangeError, path);
  }
});

test('a repository cannot re-enable a transport that runs commands', () => {
  const repo = buildSyntheticRepo();
  try {
    const marker = join(repo.dir, 'ran');
    git(repo.dir, ['config', 'protocol.ext.allow', 'always']);
    git(repo.dir, ['config', 'remote.origin.url', `ext::touch ${marker}`]);
    assert.notEqual(git(repo.dir, ['fetch', 'origin']).status, 0);
    assert.equal(existsSync(marker), false);
  } finally { repo.dispose(); }
});

test('tracked files hold no private state or model material', () => {
  const script = fileURLToPath(new URL('../../scripts/check-tracked.ts', import.meta.url));
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('the hygiene rules catch each kind of forbidden file without printing it', () => {
  const token = `gh${'p'}_${'a'.repeat(36)}`;
  const cases = [
    file('weights/model.gguf'), file('research.docx'), file('.env.local'), file('a.pem'), file('sceno.local.json'), file('m/tokenizer.json'), file('m.gguf.part1'), file('w.txt', ['C:', 'Users', 'Someone'].join('\\')),
    file('a.ts', `-----BEGIN ${'PRIVATE'} KEY-----`), file('b.ts', token), file('c.md', ['', 'Users', 'someone', 'x'].join('/')),
    { path: 'big.txt', bytes: Buffer.alloc(MAX_TRACKED_BYTES + 1) },
  ];
  for (const f of cases) assert.equal(hygieneProblems([f]).length, 1, f.path);
  for (const end of ['pkl', 'pickle', 'joblib', 'h5', 'hdf', 'hdf5', 'keras', 'tflite', 'parquet', 'arrow', 'spm', 'tar.xz', 'doc', 'xls', 'epub', 'so', 'so.1.2', 'dll', 'dylib', 'exe', 'wasm', 'whl', 'node']) assert.equal(hygieneProblems([file(`x/a.${end}`)]).length, 1, end);
  assert.ok(!hygieneProblems([file('b.ts', token)]).join().includes(token));
  assert.deepEqual(hygieneProblems([file('src/a.ts', 'export {};'), file('.gitignore', '.env')]), []);
});
