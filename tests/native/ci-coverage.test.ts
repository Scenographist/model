import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { test } from 'node:test';
import { expected } from '../../scripts/native-ci.ts';
import { REPORT } from '../../src/native/supply.ts';

const root = new URL('../../', import.meta.url);
const digest = 'a'.repeat(64);

test('one isolated runtime, service, contract, Python, native or product adapter edit starts Product tests', () => {
  const workflow = readFileSync(new URL('.github/workflows/product-tests.yml', root), 'utf8');
  const pullRequest = /^  pull_request:\n((?:    [^\n]+\n)*)/m.exec(workflow)?.[1];
  assert.ok(pullRequest, 'Product tests must run for pull requests');
  const ignored = /^    paths-ignore: \[([^\n]+)\]$/m.exec(pullRequest)?.[1];
  assert.ok(ignored, 'keep the broad, prose-only pull request filter');
  const patterns = ignored.split(/,\s*/).map((pattern) => pattern.replace(/^'|'$/g, ''));
  const ignores = (path: string): boolean => patterns.some((pattern) => matchesGlob(path, pattern));
  for (const path of [
    'src/runtime/gateway.ts', 'src/service/service.ts', 'contracts/model-service/request.json',
    'ml/uv.lock', 'src/native/supply.ts', 'src/native-operations/cutover.ts',
    'tests/assistant/agent.test.ts', 'src/product/git.ts', 'gpu/worker/index.ts',
  ]) {
    assert.equal(ignores(path), false, path);
  }
  assert.equal(ignores('docs/native-migration/ci.md'), true);
  assert.equal(ignores('native/crates/README.md'), true);
});

test('Native collection requires repeat-build and wheel digests from present jobs', (t) => {
  const reports = mkdtempSync(join(tmpdir(), 'native-evidence-'));
  t.after(() => rmSync(reports, { recursive: true, force: true }));
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const source = expected(git.stdout.trim());
  const put = (rust: Record<string, string>, python: Record<string, string>): void => {
    for (const [job, evidence] of Object.entries(source.jobs)) {
      const report = {
        schema: REPORT, job, commit: source.commit, status: evidence.present ? 'passed' : 'absent',
        reason: null, toolchain: evidence.toolchain, locks: evidence.locks,
        outputs: { rust, python }[job] ?? {},
      };
      writeFileSync(join(reports, `${job}.report.json`), JSON.stringify(report));
    }
  };
  const collect = () => spawnSync(process.execPath, ['bin/run.mjs', 'scripts/native-ci.ts', 'collect', reports], { cwd: root, encoding: 'utf8' });
  put({}, { 'scenographist_ml-0.1.0-py3-none-any.whl': digest });
  const missing = collect();
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(missing.stderr, /rust: missing or invalid build digests/);

  put({ 'native: sceno-native': digest }, { 'scenographist_ml-0.1.0-py3-none-any.whl': 'missing' });
  const invalid = collect();
  assert.equal(invalid.status, 1, invalid.stdout);
  assert.match(invalid.stderr, /python: missing or invalid build digests/);

  put({ 'native: sceno-native': digest }, { 'scenographist_ml-0.1.0-py3-none-any.whl': digest });
  const valid = collect();
  assert.equal(valid.status, 0, valid.stderr);
});
