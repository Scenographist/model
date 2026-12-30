import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { declined, type Review, reviewProblems, REVIEWS } from '../../src/native/review.ts';
import { absentProblems, installedLicences, licenceProblems, type Locked, uvLock } from '../../src/native/supply.ts';

const PYPI = 'registry = "https://pypi.org/simple"', A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
const yes: Review = { kind: 'pypi', name: 'some-part', version: '1.2.0', source: PYPI, sha256: [A, B], licence: 'MPL-2.0', decision: 'accepted', by: 'a person', on: '2026-01-02', reference: 'https://github.com/Scenographist/model/pull/1', scope: 'a test' };
const no: Review = { ...yes, name: 'other-part', version: '3.0', sha256: [], licence: 'MIT-0', decision: 'declined' };
const part: Locked = { name: 'some-part', version: '1.2.0', source: PYPI, sha256: [A, B], own: false };
const say = (p: Partial<Locked> = {}, licence = 'MPL-2.0', reviews: Review[] = [yes, no], kind: 'cargo' | 'pypi' = 'pypi'): string => {
  const q = { ...part, ...p };
  return licenceProblems(kind, [q], new Map([[`${q.name} ${q.version}`, licence]]), reviews).join('; ');
};

test('an accepted package passes, also with fewer of its files', () => {
  assert.equal(say(), '');
  assert.equal(say({ sha256: [B] }), '');
});
test('a decision does not go over to another version, file, source, licence, name or kind', () => {
  assert.match(say({ version: '1.2.1' }), /some-part 1\.2\.1: MPL-2\.0 needs a new review by a person: the accepted version is 1\.2\.0/);
  assert.match(say({ sha256: [A, C] }), /a file is not one of those reviewed/);
  assert.match(say({ sha256: [] }), /a file is not one of those reviewed/);
  assert.match(say({ source: 'registry = "https://example.org"' }), /the source was/);
  assert.match(say({}, 'GPL-3.0-only'), /GPL-3\.0-only needs a new review by a person: the licence was MPL-2\.0/);
  assert.match(say({ name: 'some-parts' }), /MPL-2\.0 needs a review by a person/);
  assert.match(say({}, 'MPL-2.0', [yes], 'cargo'), /needs a review by a person/);
});
test('without a decision a licence that is not free waits for a person', () => {
  assert.equal(say({}, 'MPL-2.0', []), 'some-part 1.2.0: MPL-2.0 needs a review by a person');
  assert.equal(say({}, 'MIT', []), '');
});
test('a declined version stays out, also under a free licence, and says so', () => {
  const p = { name: 'other_part', version: '3.0' };
  assert.equal(say(p, 'MIT-0'), 'other_part 3.0: a person declined this version on 2026-01-02');
  assert.match(say(p, 'MIT'), /declined/);
  assert.equal(say({ ...p, version: '3.1' }, 'MIT'), '');
  assert.match(say({ ...p, version: '3.1' }, 'MIT-0'), /needs a review by a person/);
});
test('metadata that is missing is not the same as a licence that is missing', () => {
  assert.match(licenceProblems('pypi', [part], new Map(), []).join(), /metadata was not found/);
  assert.match(say({}, ''), /states no licence/);
});
test('a package that is installed twice is found', () => {
  const one = { name: 'x', version: '1', licence: 'MIT' };
  assert.deepEqual(installedLicences([one, { ...one, name: 'y' }]).problems, []);
  assert.deepEqual(installedLicences([{ ...one, version: '2' }, one]).problems, ['x: installed 2 times (1, 2)']);
});

const wheel = (name: string, version: string, needs = ''): string => `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = { ${PYPI} }\n${needs ? `dependencies = [\n${needs}]\n` : ''}wheels = [\n    { url = "https://files.pythonhosted.org/x.whl", hash = "sha256:${A}", size = 3 },\n]\n`;
const lock = (dev: string, ...rest: string[]): string => ['version = 1\n', `[[package]]\nname = "own"\nversion = "0"\nsource = { editable = "." }\ndependencies = [\n    { name = "one" },\n]\n\n[package.optional-dependencies]\nmore = [\n    { name = "extra" },\n]\n\n[package.dev-dependencies]\ndev = [\n${dev}]\n`, ...rest].join('\n');
test('a package for another system may be absent, and one that is needed here may not', () => {
  const text = lock('    { name = "tool" },\n    { name = "windows", marker = "sys_platform == \'win32\'" },\n', wheel('one', '1', '    { name = "two" },\n'), wheel('two', '1'), wheel('tool', '1'), wheel('windows', '1', '    { name = "deep" },\n'), wheel('deep', '1'), wheel('extra', '1'));
  const without = (...gone: string[]): string[] => absentProblems(text, (id) => !gone.includes(id.split(' ')[0] as string));
  assert.deepEqual(without('windows', 'deep', 'extra'), []);
  assert.deepEqual(without('two'), ['two 1: is not installed, and one needs it on every system']);
  assert.deepEqual(without('tool'), ['tool 1: is not installed, and own needs it on every system']);
  assert.deepEqual(without('one'), ['one 1: is not installed, and own needs it on every system']);
});
test('of two versions only the one for this system has to be there', () => {
  const text = lock(`    { name = "torch", version = "2", source = { ${PYPI} }, marker = "sys_platform != 'linux'" },\n    { name = "torch", version = "2+cpu", source = { ${PYPI} } },\n`, wheel('one', '1'), wheel('torch', '2'), wheel('torch', '2+cpu'));
  assert.deepEqual(absentProblems(text, (id) => id !== 'torch 2'), []);
  assert.match(absentProblems(text, (id) => id !== 'torch 2+cpu').join(), /torch 2\+cpu: is not installed/);
});

test('the list of decisions is complete, and each names one version', () => {
  assert.deepEqual(reviewProblems(REVIEWS), []);
  assert.match(reviewProblems([yes, { ...yes, name: 'Some_Part' }]).join(), /decided twice/);
  assert.match(reviewProblems([{ ...yes, version: '*' }]).join(), /not one exact version/);
  assert.match(reviewProblems([{ ...yes, sha256: [] }]).join(), /accepted without its files/);
  for (const bad of [{ by: '' }, { on: 'yesterday' }, { reference: 'chat' }, { scope: '' }]) assert.match(reviewProblems([{ ...yes, ...bad }]).join(), /does not say who/);
});
test('the owner accepted pathspec 1.1.1 only, and declined two versions of cffi', () => {
  assert.deepEqual(REVIEWS.map((r) => `${r.decision} ${r.name} ${r.version}`), ['accepted pathspec 1.1.1', 'declined cffi 2.1.1', 'declined cffi 2.0.0']);
  const file = new URL('../../ml/uv.lock', import.meta.url);
  for (const p of existsSync(file) ? uvLock(readFileSync(file, 'utf8')) : []) {
    if (p.name === 'pathspec') assert.deepEqual(licenceProblems('pypi', [p], new Map([[`pathspec ${p.version}`, 'MPL-2.0']])), []);
    if (p.name === 'cffi') assert.ok(declined('pypi', p));
  }
});
