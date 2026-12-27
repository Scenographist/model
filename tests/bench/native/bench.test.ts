import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describeHost } from '../../../src/bench/hardware/host.ts';
import { checkManifest, type Manifest, type Workload } from '../../../src/bench/native/manifest.ts';
import { approvalProblem, type Blocked, expectedDigest, type Measured, missing, readReceipt, type Receipt, RECEIPT_SCHEMA, table } from '../../../src/bench/native/receipt.ts';
import { fastTopology, frameAnswer, frameMesh, meshSha256 } from '../../../src/bench/native/workloads.ts';
import { signedVolumeQ, solidDefect, topology, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import { TOPOLOGY_CASES } from '../../../src/spatial/geometry/topology-cases.ts';

const folder = new URL('../../../benchmarks/native/', import.meta.url);
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, folder), 'utf8')) as unknown;
const value = json('manifest.v1.json') as Manifest, { manifest, digest } = checkManifest(value);
const by = (id: string): Workload => manifest.workloads.find((w) => w.id === id) as Workload;
const change = (id: string, edit: Partial<Workload>): Manifest => ({ ...value, workloads: value.workloads.map((w) => (w.id === id ? { ...w, ...edit } : w)) });

const ran = (w: Workload, edit: Partial<Measured> = {}): Measured => ({
  workload: w.id, status: 'ran', evidence: 'computed', program: { name: 'p', version: '1', sha256: 'a'.repeat(64) }, device: { kind: 'cpu', name: 'cpu' }, inputSha256: w.input?.sha256 ?? '', expectedSha256: expectedDigest(w),
  runs: Array.from({ length: w.samples }, (_, i) => ({ ms: 1 + i / 100, failure: null })), baseline: w.baseline ? Array.from({ length: w.samples }, () => ({ ms: 10, failure: null })) : null, peakBytes: 1000, insideMs: Array.from({ length: w.samples }, () => 1), ...edit,
});
const receipt = (...results: (Measured | Blocked)[]): Receipt => ({ schema: RECEIPT_SCHEMA, manifestSha256: digest, commit: 'c'.repeat(40), clean: true, at: '2026-12-26T00:00:00.000Z', host: describeHost(), toolchain: {}, results });
const mesh = by('mesh-topology-100k');
const verdict = (edit: Partial<Measured>, w = mesh): string => { const r = readReceipt(value, receipt(ran(w, edit))).find((x) => x.workload === w.id); return `${r?.verdict}: ${r?.reasons.join('; ')}`; };

test('the answers of the frame are those of the exact reference, and its input is the frozen one', () => {
  for (const [o, i] of [[3, 1], [5, 1], [7, 3]] as const) {
    const m = frameMesh(o, i), p = m.positions, t = m.triangles, want = frameAnswer(o, i);
    const plain: Mesh = { vertices: Array.from({ length: p.length / 3 }, (_, k) => [p[3 * k] as number, p[3 * k + 1] as number, p[3 * k + 2] as number]), triangles: Array.from({ length: t.length / 3 }, (_, k) => [t[3 * k] as number, t[3 * k + 1] as number, t[3 * k + 2] as number]) };
    const seen = topology(plain);
    assert.deepEqual({ faces: seen.faces, edges: seen.edges, vertices: seen.vertices, components: seen.components, watertight: seen.watertight, genus: seen.genus, volume: signedVolumeQ(plain).toNumber() }, want);
    if (want.faces < 200) assert.equal(solidDefect(plain), null);
  }
  for (const w of manifest.workloads.filter((x) => x.input?.make === 'frame mesh')) assert.equal(meshSha256(frameMesh(w.input?.size['outer'] as number, w.input?.size['inner'] as number)), w.input?.sha256, w.id);
});

test('the fast baseline gives the counted answers', () => {
  let compared = 0;
  for (const c of TOPOLOGY_CASES) {
    const t = c.mesh.triangles;
    if (!t.length || t.some((f) => new Set(f).size < 3) || c.expected.degenerateFaces) continue;
    const seen = fastTopology({ positions: Float64Array.from(c.mesh.vertices.flat()), triangles: Uint32Array.from(t.flat()) });
    assert.deepEqual([seen.edges, seen.components, seen.watertight, seen.genus], [c.expected.edges, c.expected.components, c.expected.watertight, c.expected.genus], c.id);
    compared++;
  }
  assert.ok(compared >= 15, `${compared} cases`);
});

test('a manifest without enough samples, a limit or a fair question is refused', () => {
  for (const [edit, why] of [[{ samples: 19 }, /95th/], [{ limits: {} }, /no limit/], [{ baseline: null }, /faster than what/], [{ expected: null }, /no expected/], [{ class: 'gpu' }, /needs a GPU/], [{ class: 'ranker' }, /approved weights/], [{ extra: 1 }, /extra/]] as const)
    assert.throws(() => checkManifest(change('mesh-topology-100k', edit as unknown as Partial<Workload>)), why);
  assert.throws(() => checkManifest({ ...value, workloads: [...value.workloads, value.workloads[0]] }), /twice/);
});

test('good numbers meet the limits, and each number comes from the single runs', () => {
  const r = readReceipt(value, receipt(ran(mesh))).find((x) => x.workload === mesh.id);
  assert.equal(r?.verdict, 'met');
  assert.deepEqual([r?.time.p50, r?.time.p95, r?.attempts, r?.failures], [{ state: 'available', value: 1.09 }, { state: 'available', value: 1.18 }, 20, 0]);
  assert.ok(r?.speedup.state === 'available' && Math.abs(r.speedup.value - 10 / 1.09) < 1e-9);
});

test('what misses a limit, fails or was not measured never counts as met', () => {
  assert.match(verdict({ runs: ran(mesh).runs.map(() => ({ ms: 1000, failure: null })) }), /^not met: 95th percentile in ms: 1000, the limit is 100; times faster/);
  assert.match(verdict({ peakBytes: 2 ** 40 }), /^not met: peak memory/);
  assert.match(verdict({ peakBytes: null }), /^blocked: peak memory in bytes: the process did not say/);
  for (const failure of ['timeout', 'out-of-memory', 'wrong-answer', 'crash'] as const) assert.match(verdict({ runs: ran(mesh).runs.map((r, i) => (i ? r : { ms: null, failure })) }), new RegExp(`^not met: 1 of 20 attempts failed: ${failure}`));
  assert.match(verdict({ evidence: 'fixture' }), /^fixture only/);
});

test('a receipt that was changed, shortened or made for something else is invalid', () => {
  assert.match(verdict({ runs: ran(mesh).runs.slice(1) }), /^invalid: 19 attempts, not 20/);
  assert.match(verdict({ runs: ran(mesh).runs.map(() => ({ ms: null, failure: null })) }), /^invalid: an attempt has neither/);
  assert.match(verdict({ runs: ran(mesh).runs.map(() => ({ ms: -1, failure: null })) }), /^invalid/);
  assert.match(verdict({ inputSha256: 'b'.repeat(64) }), /^invalid: another input/);
  assert.match(verdict({ expectedSha256: 'b'.repeat(64) }), /^invalid: another expected answer/);
  assert.match(verdict({ baseline: null }), /^invalid: the baseline is missing/);
  assert.match(verdict({ baseline: ran(mesh).runs.map(() => ({ ms: null, failure: 'crash' })) }), /^invalid: the baseline failed/);
  const all = (r: Receipt, v: unknown = value): string => [...new Set(readReceipt(v, r).map((x) => `${x.verdict}: ${x.reasons.join('; ')}`))].join(' | '), good = receipt(ran(mesh));
  assert.equal(all(good, change('mesh-topology-100k', { limits: { p95Ms: { value: 1e6, why: 'easier' } } })), 'invalid: made for another version of the manifest');
  assert.equal(all({ ...good, clean: false }), 'invalid: the files differed from the commit');
  assert.equal(all({ ...good, commit: '' }), 'invalid: no commit');
  assert.match(all(receipt(ran(mesh), ran(mesh))), /^invalid: a workload is there twice$/);
  assert.match(all(receipt(ran({ ...mesh, id: 'other' }))), /^invalid: other is not in the manifest$/);
});

test('what the manifest cannot measure yet never counts, whatever a receipt says', () => {
  const open = manifest.workloads.filter((w) => w.task === null || !w.input || !w.expected);
  assert.ok(open.length >= 5);
  for (const w of open) assert.match(verdict({ inputSha256: 'b'.repeat(64) }, w), /^invalid: the manifest has no program/, w.id);
  for (const [edit, why] of [[{ evidence: 'anything' }, /evidence/], [{ inputSha256: undefined }, /inputSha256/], [{ peakBytes: '1' }, /peakBytes/], [{ extra: 1 }, /extra/]] as const)
    assert.match(verdict(edit as unknown as Partial<Measured>), new RegExp(`^invalid: .*${why.source}`));
});

test('an approval needs a receipt that met every limit, with the same program', () => {
  const all = manifest.workloads.filter((w) => w.task === mesh.task), good = receipt(...all.map((w) => ran(w))), sha = 'a'.repeat(64), task = mesh.task as string;
  assert.equal(approvalProblem(value, good, task, sha), null);
  assert.match(approvalProblem(value, good, task, 'b'.repeat(64)) ?? '', /another program/);
  assert.match(approvalProblem(value, receipt(ran(mesh)), task, sha) ?? '', /blocked/);
  assert.match(approvalProblem(value, receipt(...all.map((w) => ran(w, { baseline: ran(w).runs }))), task, sha) ?? '', /not met/);
  assert.match(approvalProblem(value, good, 'mesh.other', sha) ?? '', /no workload/);
});

test('a software renderer is no GPU', () => {
  const gpu: Workload = { ...by('gpu-ray-boxes'), input: { make: 'x', size: {}, sha256: 'd'.repeat(64) }, expected: { same: true }, task: 'gpu.ray' }, m = change('gpu-ray-boxes', { task: 'gpu.ray', input: gpu.input, expected: gpu.expected });
  const r = { ...receipt(ran(gpu, { device: { kind: 'software-gpu', name: 'llvmpipe' } })), manifestSha256: checkManifest(m).digest };
  assert.deepEqual(readReceipt(m, r).find((x) => x.workload === gpu.id)?.reasons, ['software-gpu is not a GPU']);
});

test('what is missing is blocked with its reason, has no number, and classes stay apart', () => {
  assert.deepEqual(missing(by('ranker-candidates'), new Set(['cpu'])), ['needs the locked Python environment with PyTorch', 'needs weights that the owner approved', 'needs tasks that a person outside this team keeps sealed']);
  const rows = readReceipt(value, receipt(ran(mesh)));
  assert.equal(rows.filter((r) => r.verdict === 'blocked').length, manifest.workloads.length - 1);
  assert.ok(rows.filter((r) => r.verdict === 'blocked').every((r) => r.reasons.length && r.time.p50.state === 'unavailable' && r.attempts === 0));
  const text = table(rows);
  assert.equal(text.split('\n').filter((l) => l.startsWith('**')).length, 7);
  assert.doesNotMatch(text, /total|overall|\| 0 \|/i);
});

test('every receipt in the repository belongs to the manifest', () => {
  for (const f of readdirSync(new URL('receipts/', folder)).filter((x) => x.endsWith('.json'))) assert.ok(readReceipt(value, json(`receipts/${f}`) as Receipt).every((r) => r.verdict !== 'invalid'), f);
});
