import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { compareServiceFiles } from '../../scripts/model-service-parity.ts';
import { GitObjectReader } from '../../src/product/git-objects.ts';

function history(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-service-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    git('add', '.');
    git('commit', '-qm', 'Fixture files');
    return new GitObjectReader(dir, git('rev-parse', 'HEAD'));
  };
  git('init', '-q');
  return commit;
}

test('only the supported pin can report the entirely absent v1 surface as legacy', (t) => {
  const commit = history(t);
  const model = commit({ 'contracts/model-service/contract.v1.json': '{}\n', 'contracts/model-service/cases.v1.json': '[]\n' });
  const saved = model.commit;
  assert.equal(compareServiceFiles(model, model, saved).status, 'unsupported-legacy');
  const absent = commit({ 'notes.txt': 'no adapter\n' });
  assert.equal(compareServiceFiles(model, absent, saved).status, 'missing');
  const partial = commit({ 'docs/contracts/model-service.v1.json': '{}\n' });
  assert.equal(compareServiceFiles(model, partial, partial.commit).status, 'missing');
});

test('both immutable file pairs must match exactly, with an observed adapter and reader', (t) => {
  const commit = history(t);
  const model = commit({ 'contracts/model-service/contract.v1.json': '{}\n', 'contracts/model-service/cases.v1.json': '[]\n' });
  const product = commit({
    'docs/contracts/model-service.v1.json': '{}\n',
    'docs/contracts/model-service-cases.v1.json': '[]\n',
    'worker/services/modelService.ts': 'export {};\n',
    'worker/services/modelContract.ts': 'export {};\n',
  });
  const exact = compareServiceFiles(model, product, model.commit);
  assert.equal(exact.status, 'matching');
  assert.equal(exact.pairs[0]?.model.sha256, exact.pairs[0]?.product?.sha256);
  const changed = commit({ 'docs/contracts/model-service-cases.v1.json': '[{}]\n' });
  const drift = compareServiceFiles(model, changed, model.commit);
  assert.equal(drift.status, 'drift');
  assert.deepEqual(drift.pairs.map((pair) => pair.status), ['matching', 'drift']);
  assert.equal(compareServiceFiles(model, product, model.commit).status, 'matching');
});
