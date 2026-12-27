// Seven permissions for each file, and whether an export is complete (#218). All data is made up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../../src/research/canonical.ts';
import { exportRequest, preflight, STRATEGY } from '../../src/research/export-request.ts';
import { WANTED } from '../../src/research/inventory.ts';
import { checkManifest } from '../../src/research/manifest.ts';
import { answersFor, checkPermissions, PERMISSIONS, recordsFrom, type FilePermission, type Permission, type Permissions } from '../../src/research/permissions.ts';
import { claimCandidates, project, ProjectionGate, type ProjectOptions } from '../../src/research/projection.ts';
import { reconcile } from '../../src/research/reconcile.ts';
import { manifest, reader, table, tsv } from './fixtures.ts';

const NOW = Date.parse('2026-12-27T12:00:00Z'), allowAll = { decide: () => ({ allow: true, reason: 'ok' }) };
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
const file = (digest: string, granted: readonly Permission[] = PERMISSIONS, over: Partial<FilePermission> = {}): FilePermission => ({
  sha256: digest, answers: Object.fromEntries(PERMISSIONS.map((k) => [k, granted.includes(k) ? 'granted' : 'denied'])) as FilePermission['answers'], basis: 'CC0-1.0', decidedBy: 'person:someone',
  decidedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', withdrawnAt: null, ...over,
});
const permissions = (...files: FilePermission[]): Permissions => ({ schema: 'sceno.model.research-permissions/v1', project: 'synthetic', files });

const first = table(['SYN-RES-001', 'SYN-RES-002']), evidence = tsv(['Row', 'Resource'], [['E1', 'SYN-RES-001']]);
const crosswalk = () => reconcile(manifest([{ id: 'a', bytes: first, over: { path: 'a.tsv' } }, { id: 'e', bytes: evidence, over: { path: 'e.tsv', role: 'evidence', columns: { id: 'Row', resourceId: 'Resource' } } }]),
  { policy: allowAll, principal: 'p', now: NOW, read: reader({ 'a.tsv': first, 'e.tsv': evidence }) });
const candidates = claimCandidates(crosswalk(), { domain: 'research', classification: ['public'] }), A = sha256(first), E = sha256(evidence);
const options = (current: () => Permissions, use: ProjectOptions['use'], clock = () => NOW): ProjectOptions => ({ project: 'synthetic', principal: 'p', use, fixture: true, policy: allowAll, admission: { epoch: () => 4, check: () => ({ granted: true, epoch: 4, reason: 'ok' }) }, records: recordsFrom(current, candidates, clock), clock });
const outcomes = (p: Permissions, use: ProjectOptions['use']) => Object.fromEntries(project(candidates, options(() => p, use)).outcomes.map((o) => [o.canonicalId.slice(-3), o.outcome]));

test('no permission follows from another one', () => {
  for (const [permission, use] of [['cite', 'cite'], ['index', 'index'], ['embed', 'embed'], ['evaluate', 'evaluate']] as const) {
    const only = permissions(file(A, ['read', permission]), file(E, ['read', permission]));
    for (const other of ['cite', 'index', 'embed', 'evaluate'] as const) assert.deepEqual(outcomes(only, other), { '001': other === use ? 'projected' : 'use-not-granted', '002': other === use ? 'projected' : 'use-not-granted' }, `${permission} as ${other}`);
  }
  assert.deepEqual(outcomes(permissions(file(A, ['read']), file(E, ['read'])), 'cite'), { '001': 'use-not-granted', '002': 'use-not-granted' });
  // Said and recorded, and there is still no way out.
  for (const use of ['train', 'export'] as const) assert.throws(() => outcomes(permissions(file(A), file(E)), use), code('use-not-served'));
});

test('a record may do only what each of its files allows', () => {
  assert.deepEqual(outcomes(permissions(file(A), file(E, ['read', 'cite'])), 'embed'), { '001': 'use-not-granted', '002': 'projected' });
  assert.deepEqual(outcomes(permissions(file(A)), 'embed'), { '001': 'rights-unknown', '002': 'projected' });
  const p = project(candidates, options(() => permissions(file(A), file(E, PERMISSIONS, { expiresAt: '2027-01-01T00:00:00Z' })), 'embed')).projection;
  assert.equal(p.expiresAt, Date.parse('2027-01-01T00:00:00Z'), 'the first file that runs out ends it');
});

test('one withdrawn file ends what was made from it, in the same epoch, and nothing else', () => {
  let current = permissions(file(A), file(E));
  const dropped: string[] = [], of = (suffix: string) => project(candidates.filter((c) => c.chunk.locator.source.endsWith(suffix)), options(() => current, 'embed')).projection, both = of('001'), alone = of('002');
  const gate = new ProjectionGate({ admission: options(() => current, 'embed').admission, clock: () => NOW, drop: (x) => dropped.push(x.digest) });
  for (const x of [both, alone]) gate.send(x, () => null);
  current = permissions(file(A), file(E, PERMISSIONS, { withdrawnAt: '2026-12-27T11:00:00Z' }));
  assert.deepEqual([gate.live(both.digest), gate.live(alone.digest), dropped], [false, true, [both.digest]]);
  assert.throws(() => gate.send(both, () => null), code('access-withdrawn'));
  // Nothing recorded any more is not permission either, and a clock that lags does not bring it back.
  assert.equal(answersFor(current, E, Date.parse('2026-12-27T10:00:00Z')), null);
  current = permissions(file(E));
  assert.deepEqual([gate.live(alone.digest), dropped.length], [false, 2]);
});

test('an answer needs a person, a reason, an end and the right to read', () => {
  const bad: [Partial<FilePermission>, string][] = [
    [{ decidedBy: 'agent:planner' }, 'permissions-person'], [{ basis: null }, 'permissions-basis'], [{ basis: ' ' }, 'permissions-basis'], [{ expiresAt: '2028-12-01T00:00:00Z' }, 'permissions-time'], [{ expiresAt: 'never' }, 'permissions-time'],
    [{ answers: file(A, ['train']).answers }, 'permissions-without-read'], [{ answers: { ...file(A).answers, train: 'yes' as 'granted' } }, 'permissions-shape'], [{ sha256: 'x' }, 'permissions-shape'],
  ];
  for (const [over, want] of bad) assert.throws(() => checkPermissions(permissions(file(A, PERMISSIONS, over))), code(want), want);
  assert.throws(() => checkPermissions(permissions(file(A), file(A))), code('permissions-twice'));
  assert.throws(() => checkPermissions({ ...permissions(), extra: 1 }), code('permissions-shape'));
  const { train: _, ...six } = file(A).answers;
  assert.throws(() => checkPermissions(permissions(file(A, PERMISSIONS, { answers: six as FilePermission['answers'] }))), code('permissions-shape'));
  checkPermissions(permissions(file(A, [], { basis: null })));
  const unknown = permissions(file(A, ['read'], { answers: { ...file(A, ['read']).answers, cite: 'unknown' } }));
  assert.deepEqual(answersFor(unknown, A, NOW)?.granted, ['read']);
  assert.equal(answersFor(unknown, A, Date.parse('2026-11-01T00:00:00Z')), null, 'not before somebody decided');
});

/** Everything that is asked for, under a name of an owner. The rows are made up, whatever this says. */
function whole(over: Record<string, unknown> = {}) {
  const files: Record<string, Buffer> = {}, sources = exportRequest().files.map((f, i) => {
    const path = f.file ?? `${f.tab}.${f.exportAs === 'tsv' ? 'tsv' : 'txt'}`, bytes = Buffer.from(`${path} ${i}\n`), zip = path.endsWith('.zip');
    files[path] = bytes;
    return { id: `s${i}`, bytes, over: { path, member: zip ? 'one.tsv' : null, tab: f.tab, role: f.role ?? 'original', population: f.population ?? `other-${i}`, format: f.exportAs === 'plain-text' ? 'text' : 'tsv', columns: Object.fromEntries(f.requiredColumns.map((c) => [c, c])), ownerClass: 'company', ...over } };
  });
  return { files, manifest: { ...manifest(sources), fixture: false }, permissions: permissions(...Object.values(files).map((b) => file(sha256(b), ['read', 'cite']))) };
}

test('an export is complete when each requested file is there, unchanged and may be read', () => {
  const w = whole(), read = reader(w.files), check = (m: unknown = w.manifest, p: unknown = w.permissions, r = read) => preflight(m, p, r, NOW), state = (x: ReturnType<typeof check>, name: string) => x.requested.find((q) => q.name === name)!.state;
  const good = check();
  assert.deepEqual([good.complete, good.requested.length, good.listed, good.granted.read, good.granted.cite, good.granted.train], [true, 7, 7, 7, 7, 0], JSON.stringify(good));
  assert.deepEqual([state(check(w.manifest, w.permissions, (p) => (p === 'evidence.tsv' ? null : read(p))), 'Master Register, evidence'), state(check(w.manifest, w.permissions, (p) => (p === 'evidence.tsv' ? Buffer.from('other') : read(p))), 'Master Register, evidence')], ['missing', 'digest-differs']);
  assert.deepEqual([check(w.manifest, null).complete, state(check(w.manifest, null), 'missing 29')], [false, 'nobody-answered-for-it']);
  const closedFile = permissions(...w.permissions.files.map((f, i) => (i === 0 ? file(f.sha256, [], { basis: null }) : f)));
  assert.deepEqual([state(check(w.manifest, closedFile), 'missing 29'), check(w.manifest, closedFile).complete], ['may-not-be-read', false]);
  assert.equal(state(check({ ...w.manifest, sources: w.manifest.sources.filter((s) => s.tab !== 'corrections') }), 'correction log'), 'missing');
  assert.throws(() => check(w.manifest, { ...w.permissions, project: 'another' }), code('permissions-of-another-project'));
  // Made-up data can have every file and is not the export.
  const made = whole({ ownerClass: 'synthetic' });
  assert.deepEqual([preflight({ ...made.manifest, fixture: true }, made.permissions, reader(made.files), NOW)].map((x) => [x.fixture, x.complete]), [[true, false]]);
});

test('the published request is what the code asks for, and names nothing that is private', () => {
  const published = readFileSync(new URL('../../contracts/research/export-request.v1.json', import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(published), JSON.parse(JSON.stringify(exportRequest())));
  assert.equal(exportRequest().files.length, WANTED.length + 1);
  assert.equal(exportRequest().files.at(-1)!.name, STRATEGY.name);
  assert.doesNotMatch(published, /https?:|drive\.google|@/);
  checkManifest(whole().manifest);
});

test('the command prints the request, and counts of a directory without a path or a row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-export-')), run = (...args: string[]) => spawnSync(process.execPath, ['bin/sceno-model.mjs', 'research', ...args], { encoding: 'utf8', cwd: new URL('../..', import.meta.url) });
  try {
    const w = whole();
    for (const [name, bytes] of Object.entries(w.files)) writeFileSync(join(dir, name), bytes);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(w.manifest));
    assert.match(run('request').stdout, /Definitive R&D Engineering Strategy/);
    const without = run('preflight', '--source', dir);
    assert.deepEqual([without.status, /EXPORT_INCOMPLETE/.test(without.stdout + without.stderr)], [2, true]);
    writeFileSync(join(dir, 'permissions.json'), JSON.stringify({ ...w.permissions, files: w.permissions.files.map((f) => ({ ...f, decidedAt: new Date(Date.now() - 1_000).toISOString().slice(0, 19) + 'Z', expiresAt: new Date(Date.now() + 86_400_000).toISOString().slice(0, 19) + 'Z' })) }));
    const good = run('preflight', '--source', dir);
    assert.deepEqual([good.status, (good.stdout + good.stderr).includes(dir), good.stdout.includes(Object.keys(w.files)[2]!)], [0, false, false], good.stdout + good.stderr);
    assert.equal(run('preflight', '--source', dir, '--out', 'x').status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
