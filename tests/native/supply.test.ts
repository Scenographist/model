import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cargoLock, type Expected, freeLicence, licenceProblems, lockProblems, REPORT, type Report, reportProblems, sbom, uvLock, workflowProblems } from '../../src/native/supply.ts';
import { JOBS, locksOf } from '../../scripts/native-ci.ts';

const file = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const there = (path: string): boolean => existsSync(new URL(`../../${path}`, import.meta.url));
const sum = 'a'.repeat(64), other = 'b'.repeat(64);
const crate = (name: string, source = 'registry+https://github.com/rust-lang/crates.io-index', checksum = sum): string => `[[package]]\nname = "${name}"\nversion = "1.0.0"\nsource = "${source}"\n${checksum ? `checksum = "${checksum}"\n` : ''}`;
const cargo = (...extra: string[]): string => ['# generated\nversion = 4\n', '[[package]]\nname = "own"\nversion = "0.1.0"\ndependencies = [\n "one",\n]\n', ...extra].join('\n');
const wheel = (name: string, source = 'registry = "https://pypi.org/simple"', hash = `hash = "sha256:${sum}", `): string => `[[package]]\nname = "${name}"\nversion = "1.0"\nsource = { ${source} }\nwheels = [\n    { url = "https://files.pythonhosted.org/${name}.whl", ${hash}size = 3 },\n]\n`;
const uv = (...extra: string[]): string => ['version = 1\n', '[[package]]\nname = "own"\nversion = "0.1.0"\nsource = { editable = "." }\n\n[package.metadata]\nrequires-dist = [{ name = "one" }]\n', ...extra].join('\n');

test('a lock with digests from the known index is accepted', () => {
  assert.deepEqual(lockProblems('cargo', cargoLock(cargo(crate('one'), crate('two')))), []);
  assert.deepEqual(lockProblems('pypi', uvLock(uv(wheel('one'), wheel('torch', 'registry = "https://download.pytorch.org/whl/cpu"')))), []);
});

test('a lock that takes something from elsewhere, or without a digest, is refused', () => {
  const c = (...p: string[]): string[] => lockProblems('cargo', cargoLock(cargo(...p))), u = (...p: string[]): string[] => lockProblems('pypi', uvLock(uv(...p)));
  assert.match(c(crate('one', 'git+https://github.com/someone/one#abc')).join(), /comes from git/);
  assert.match(c(crate('one', 'registry+https://example.org/index')).join(), /comes from registry/);
  assert.match(c(crate('one', undefined, '')).join(), /no SHA-256/);
  assert.match(c(crate('one'), crate('one')).join(), /listed twice/);
  assert.match(u(wheel('one', 'git = "https://github.com/someone/one"')).join(), /comes from git/);
  assert.match(u(wheel('one', 'url = "https://example.org/one.whl"')).join(), /comes from url/);
  assert.match(u(wheel('one', undefined, '')).join(), /no SHA-256/);
  assert.match(lockProblems('cargo', []).join(), /no package of this repository/);
  assert.throws(() => cargoLock('version = 9\n')); assert.throws(() => uvLock(''));
});

test('a licence is free when what has to hold is free', () => {
  for (const l of ['MIT', 'MIT OR GPL-3.0', 'MIT/Apache-2.0', '(MIT OR GPL-3.0) AND Unicode-3.0', 'Apache-2.0 WITH LLVM-exception OR MIT']) assert.ok(freeLicence(l), l);
  for (const l of ['', 'GPL-3.0', 'MIT AND GPL-3.0', '(MIT', 'MIT OR', 'Custom', 'MIT Apache-2.0']) assert.ok(!freeLicence(l), l);
  const packages = cargoLock(cargo(crate('one'), crate('two'), crate('three')));
  assert.deepEqual(licenceProblems('cargo', packages, new Map([['one 1.0.0', 'MIT'], ['two 1.0.0', 'AGPL-3.0']])), ['two 1.0.0: AGPL-3.0 needs a review by a person', 'three 1.0.0: no licence is stated']);
});

test('a licence that a person accepted passes for that package, kind and licence only', () => {
  const say = (kind: 'cargo' | 'pypi', name: string, licence: string): number => licenceProblems(kind, [{ name, version: '1.0', source: '', sha256: [], own: false }], new Map([[`${name} 1.0`, licence]])).length;
  assert.deepEqual([say('pypi', 'pathspec', 'MPL-2.0'), say('pypi', 'pathspec', 'GPL-3.0-only'), say('pypi', 'other', 'MPL-2.0'), say('cargo', 'pathspec', 'MPL-2.0')], [0, 1, 1, 1]);
});

test('the list of parts is the same for the same lock, and changes with it', () => {
  const list = (text: string): string => JSON.stringify(sbom('cargo', cargoLock(text), new Map([['one 1.0.0', 'MIT/Apache-2.0']])));
  assert.equal(list(cargo(crate('one'), crate('two'))), list(cargo(crate('two'), crate('one'))));
  assert.notEqual(list(cargo(crate('one'))), list(cargo(crate('one', undefined, other))));
  assert.match(list(cargo(crate('one'))), /"expression":"MIT OR Apache-2.0"/);
  assert.ok(!list(cargo(crate('one'))).includes('"own"'));
});

test('a run that left no report fails, and says which are missing', () => {
  const cwd = new URL('../../', import.meta.url), done = spawnSync(process.execPath, ['bin/run.mjs', 'scripts/native-ci.ts', 'collect', 'no-such-folder'], { cwd, encoding: 'utf8' });
  assert.equal(done.status, 1);
  for (const name of Object.keys(JOBS)) assert.match(done.stdout + done.stderr, new RegExp(`${name}: 0 reports`));
});

test('reports count only when all are there, true and of this commit', () => {
  const expected: Expected = { commit: 'c1', jobs: { rust: { present: true, toolchain: { rustc: '1.97.0' }, locks: { 'native/Cargo.lock': sum } }, python: { present: false, toolchain: {}, locks: {} } } };
  const rust: Report = { schema: REPORT, job: 'rust', commit: 'c1', status: 'passed', reason: null, toolchain: { rustc: '1.97.0' }, locks: { 'native/Cargo.lock': sum }, outputs: {} };
  const python: Report = { ...rust, job: 'python', status: 'absent', reason: 'not here', toolchain: {}, locks: {} };
  const seen = (...r: Report[]): string => reportProblems(r, expected).join('; ');
  assert.equal(seen(rust, python), '');
  assert.match(seen(rust), /python: 0 reports/);
  assert.match(seen(rust, rust, python), /rust: 2 reports/);
  assert.match(seen({ ...rust, commit: 'c2' }, python), /made at c2/);
  assert.match(seen({ ...rust, toolchain: { rustc: '1.96.0' } }, python), /ran with rustc 1\.96\.0, not 1\.97\.0/);
  assert.match(seen({ ...rust, locks: { 'native/Cargo.lock': other } }, python), /was not the committed one/);
  assert.match(seen({ ...rust, status: 'absent' }, python), /says the code is not there/);
  assert.match(seen({ ...rust, status: 'blocked', reason: 'no GPU' }, python), /blocked: no GPU/);
  assert.match(seen(rust, { ...python, status: 'passed' }), /passed without any code/);
  assert.match(seen(rust, python, { ...rust, job: 'extra' }), /nobody asked/);
});

const workflows = readdirSync(new URL('../../.github/workflows/', import.meta.url));
test('the workflows read only, use fixed actions and hide nothing', () => {
  assert.deepEqual(workflows.flatMap((w) => workflowProblems(w, file(`.github/workflows/${w}`))), []);
  assert.doesNotMatch(file('.github/workflows/native-hardware.yml'), /pull_request|push:|schedule/);
});
test('the first check still runs everything it ran before', () => {
  const runs = [...file('.github/workflows/check.yml').matchAll(/- run: (.*)/g)].map((m) => m[1]);
  assert.deepEqual(['npm ci', 'npm run check', 'npm test', 'npm run --silent cli -- doctor --offline --fixture'].filter((r) => !runs.includes(r)), []);
});
test('a workflow that asks for more is found', () => {
  const good = file('.github/workflows/native.yml'), seen = (from: string, to: string): string => { assert.ok(good.includes(from), from); return workflowProblems('w', good.replace(from, to)).join('; '); };
  assert.match(seen('contents: read', 'contents: write'), /write permission/);
  assert.match(seen('  pull_request:', '  pull_request_target:'), /stranger/);
  assert.match(seen('uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', 'uses: actions/checkout@v7'), /not an action of GitHub at a full commit/);
  assert.match(seen('uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', `uses: someone/checkout@${'3'.repeat(40)}`), /not an action of GitHub/);
  assert.match(seen('cargo fmt --check', 'cargo fmt --check || true'), /hides a failure/);
  assert.match(seen('runs-on: ubuntu-24.04', 'runs-on: [self-hosted, gpu]'), /our own machine/);
  assert.match(seen("CARGO_INCREMENTAL: '0'", 'TOKEN: ${{ secrets.X }}'), /reads a secret/);
  assert.match(seen('          persist-credentials: false\n', ''), /token behind/);
  assert.match(seen('    timeout-minutes: 5\n', ''), /no time limit/);
});

test('every job of the script is a job of the workflow, and has to leave a report', () => {
  const text = file('.github/workflows/native.yml');
  for (const job of Object.keys(JOBS)) { assert.match(text, new RegExp(`^  ${job}:$`, 'm')); assert.match(text, new RegExp(`needs: \\[plan,[^\\]]*\\b${job}\\b`)); }
});
test('the locks on this branch hold only known sources with digests', () => {
  for (const job of Object.values(JOBS)) for (const lock of locksOf(job)) if (there(lock)) assert.deepEqual(lockProblems(job.kind === 'cargo' ? 'cargo' : 'pypi', (job.kind === 'cargo' ? cargoLock : uvLock)(file(lock))), [], lock);
});
