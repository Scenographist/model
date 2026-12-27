// The native GLB reader (#231) against `readGlb`, the profile of #29, recorded runs of applications, and the product's writer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames, type Answer } from '../../scripts/native-client.ts';
import { sha256 } from '../../src/core/digest.ts';
import { compare } from '../../src/production/receivers/compare.ts';
import type { Readback } from '../../src/production/receivers/contract.ts';
import { readbackOf, type NativeGlb } from '../../src/production/receivers/native-glb.ts';
import { PROFILES } from '../../src/production/receivers/profiles.ts';
import { qualify } from '../../src/production/receivers/qualify.ts';
import { readGlb } from '../../src/production/receivers/read-glb.ts';
import { productFromEnvironment, type ProductSource } from '../../src/spatial/geometry/product-modules.ts';
import { GLB_SOURCE, glb, type GlbDamage } from '../production/receivers/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const send = (files: readonly Uint8Array[], look = 2): Answer[] => {
  const r = spawnSync(program!, [], { input: Buffer.concat(files.map((data, id) => frame({ what: 9, id, sections: [{ tag: 1, kind: 'bytes', data }, { tag: 2, kind: 'u32', data: Uint32Array.of(look) }] }))), maxBuffer: 1 << 29 });
  assert.equal(r.status, 0, r.stderr.toString()); return readFrames(r.stdout);
};
const json = (a: Answer) => { assert.equal(a.what, 0, a.sections.get(2)?.bytes.toString()); return JSON.parse(a.sections.get(1)!.bytes.toString()) as NativeGlb; };
const numbers = (a: Answer) => { const b = a.sections.get(2)!.bytes; return new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const read = (file: Uint8Array, siblings: readonly string[] = []) => { const a = send([file])[0]!; return readbackOf(json(a), numbers(a), siblings); };

/** The same up to a nanometre. Two spellings of one turn differ in the last digits. */
function same(a: unknown, b: unknown, at = 'file'): void {
  if (typeof a === 'number' && typeof b === 'number') assert.ok(Math.abs(a - b) <= 1e-9, `${at}: ${a} and ${b}`);
  else if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') { assert.deepEqual(Object.keys(a), Object.keys(b), at); for (const k of Object.keys(a)) same((a as never)[k], (b as never)[k], `${at}.${k}`); }
  else assert.equal(a, b, at);
}
const alike = (native: Readback, reference: Readback) => { same(native.items, reference.items); assert.deepEqual([native.files, native.frame, native.declaredUnit], [reference.files, reference.frame, reference.declaredUnit]); for (const u of reference.unread ?? []) assert.ok(native.unread!.includes(u), u); };

const DAMAGE: readonly GlbDamage[] = [{}, { scale: 1000 }, { texture: false }, { animation: false }, { focalMm: 35 }, { dropId: 'chair-2' }, { twice: 'chair-2' }, { keys: [0, 2] }];
test('the fixtures of #29: the record of the reference, and the same losses against the source', { skip }, () => {
  for (const d of DAMAGE) {
    const file = glb(d), native = read(file, ['oak.png']), reference = readGlb(file, ['oak.png']), judge = (r: Readback) => Object.entries(compare(PROFILES.glb, GLB_SOURCE, r).fields).map(([k, v]) => [k, v.status]);
    alike(native, reference);
    assert.deepEqual(judge(native), judge(reference), JSON.stringify(d));
    assert.deepEqual(native.problems, []);
  }
});

test('a good file keeps what an engine needs, a damaged one does not, and no application is qualified', { skip }, () => {
  const [good, bad] = [{}, { texture: false } as const].map((d) => qualify(PROFILES.glb, { source: GLB_SOURCE, use: 'engine-scene', writer: 'fixture', target: { name: 'Godot', version: '4.7.2' }, file: read(glb(d), ['oak.png']) }));
  assert.deepEqual([good!.stages.parsed.state, good!.losses.mandatory, good!.stages.imported.state, good!.qualified], ['PASS', [], 'NOT_RUN', false]);
  assert.match(bad!.losses.mandatory.join(), /oak\.png is missing/);
  // Metres that were written as millimetres.
  assert.match(compare(PROFILES.glb, GLB_SOURCE, read(glb({ scale: 1000 }))).fields.units.findings.join(), /deck/);
});

test('the surface of each mesh is checked', { skip }, () => {
  const g = json(send([glb()])[0]!);
  for (const m of g.meshes) assert.deepEqual([m.surface!.watertight, m.surface!.genus, m.surface!.volumeM3![0], m.surface!.defect], [true, 0, 1, null]);
  assert.equal(json(send([glb()], 0)[0]!).meshes[0]!.surface, null);
});

test('one mesh in many places is counted as often as it is there', { skip }, () => {
  // 3 corners in 1,000 nodes are 9,000 numbers, and in 300,000 nodes 2,700,000. The reference refuses at 2,000,000 too.
  const node = { name: null, id: null, groupFor: null, parent: null, inScene: true, extended: false, linear: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], origin: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], mesh: 0, camera: null, light: null };
  const g = json(send([glb()])[0]!), many = (n: number) => ({ ...g, motions: [], nodes: Array.from({ length: n }, () => node) }) as unknown as NativeGlb, corners = g.meshes[0]!.primitives.reduce((n, p) => n + p.positions[1], 0), at = numbers(send([glb()])[0]!);
  assert.equal(readbackOf(many(100), at).items.length, 100);
  assert.throws(() => readbackOf(many(Math.ceil(2_000_000 / (3 * corners)) + 1), at), { code: 'MALFORMED_GLB' });
});

test('recorded runs of Blender and Godot put the same file in the same places', { skip }, () => {
  const { runs } = JSON.parse(readFileSync(new URL('../../docs/evidence/receiver-runs.json', import.meta.url), 'utf8')) as { runs: { id: string; format: string; input: { file: string; sha256: string }; account: { tool: string; version: string; objects: { custom: { id?: string }; position: number[]; points?: number[][] }[] } }[] };
  const file = glb(), items = new Map(read(file).items.map((i) => [i.id, i])), used = runs.filter((r) => r.format === 'glb' && r.input.file === 'good/scene.glb' && r.input.sha256 === sha256(file));
  assert.equal(json(send([file])[0]!).source, sha256(file));
  let seen = 0;
  for (const { id, account } of used) for (const o of account.objects) {
    const i = items.get(o.custom?.id ?? '');
    if (!i) continue;
    const [x, y, z] = i.position!, want = account.tool === 'Blender' ? [x, -z, y] : [x, y, z];
    o.position.forEach((p, k) => assert.ok(Math.abs(p - want[k]!) < 1e-5, `${id} ${i.id}: ${o.position} and ${want}`)); seen++;
  }
  assert.ok(used.length >= 2 && seen >= 5 * used.length, `${used.map((r) => r.id)}: ${seen} objects`);
});

test('both refuse damage, and the native reader says why by a code', { skip }, () => {
  const good = glb(), patch = (at: number, x: number) => { const b = Uint8Array.from(good); new DataView(b.buffer).setUint32(at, x, true); return b; };
  const files = [new Uint8Array(), good.subarray(0, 15), good.subarray(0, good.length - 4), patch(0, 1), patch(4, 1), patch(8, 5), patch(12, 0xffffffff), patch(16, 7)];
  for (const f of files) assert.throws(() => readGlb(f), { code: 'MALFORMED_GLB' });
  assert.deepEqual(send(files).map((a) => [a.what, a.sections.get(1)!.bytes.toString()]), files.map((_, i) => [1, i === 4 ? 'UNSUPPORTED_VERSION' : 'MALFORMED_INPUT']));
});

const found = productFromEnvironment(), noProduct = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false;
test("a scene from the product's own GLB writer reads the same", { skip: skip || noProduct }, async () => {
  const product = found as ProductSource, scene = JSON.parse(product.text('scripts/receiving/fixtures/blender/reference/scene-snapshot.json')), file = (await product.load('worker/services/export/glb.ts'))['writeLayoutGlb'](scene) as Uint8Array;
  const native = read(file);
  alike(native, readGlb(file));
  assert.ok(native.items.length > 5 && native.problems.length === 0, native.problems.join());
});
