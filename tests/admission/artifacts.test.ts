import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkSafetensors, openArtifacts, roleDigest } from '../../src/admission/artifacts.ts';
import type { ArtifactFile } from '../../src/admission/native-grant.ts';
import { sha256 } from '../../src/core/digest.ts';
import { Refusal } from '../../src/core/refusal.ts';

/** A header and zeros: the shape of a file, with nothing learned in it. */
function tensors(header: unknown, data: number): Buffer {
  const text = Buffer.from(typeof header === 'string' ? header : JSON.stringify(header)), length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(text.length));
  return Buffer.concat([length, text, Buffer.alloc(data)]);
}
const GOOD = tensors({ __metadata__: { format: 'pt' }, a: { dtype: 'F16', shape: [2, 2], data_offsets: [0, 8] }, b: { dtype: 'F32', shape: [1], data_offsets: [8, 12] } }, 12);
const FILES: Readonly<Record<string, readonly [ArtifactFile['role'], Buffer]>> = {
  'model.safetensors': ['weights', GOOD],
  'config.json': ['config', Buffer.from('{"architectures":["Synthetic"]}')],
  'tokenizer.json': ['tokenizer', Buffer.from('{"model":{"vocab":{"auto_map":0}}}')],
  'chat_template.jinja': ['template', Buffer.from('{{ messages }}')],
};
function folder(t: TestContext, change: Record<string, readonly [ArtifactFile['role'], Buffer]> = {}): { dir: string; files: ArtifactFile[] } {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-artifacts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = Object.entries({ ...FILES, ...change }).map(([path, [role, bytes]]) => { writeFileSync(join(dir, path), bytes, { mode: 0o600 }); return { path, role, bytes: bytes.length, sha256: sha256(bytes) }; });
  return { dir, files };
}
const allow = () => [];
const code = (p: Promise<{ close(): void }>): Promise<string> => p.then((a) => { a.close(); return 'OK'; }, (e: unknown) => { if (e instanceof Refusal) return e.code; throw e; });

test('approved files are opened, hashed and handed over as descriptors', async (t) => {
  const { dir, files } = folder(t);
  const got = await openArtifacts(dir, files, allow);
  assert.deepEqual(got.files.map((f) => f.path), Object.keys(FILES));
  assert.equal(got.unchanged(), true);
  // The path is replaced. The descriptor still holds the approved bytes.
  writeFileSync(join(dir, 'other'), 'x');
  renameSync(join(dir, 'other'), join(dir, 'config.json'));
  assert.equal(readFileSync(got.files[1]!.fd, 'utf8'), '{"architectures":["Synthetic"]}');
  got.close();
  assert.equal(got.unchanged(), false);
  assert.equal(roleDigest(files, 'config'), files[1]!.sha256);
});

test('without permission nothing is opened, and permission is asked again at the end', async (t) => {
  const { dir, files } = folder(t);
  const before = openSync(dir, 'r');
  closeSync(before);
  const denied = [{ code: 'ADMISSION_REVOKED', reason: 'x' }];
  // A folder that does not exist would be a different refusal.
  assert.equal(await code(openArtifacts('/does/not/exist', files, () => denied)), 'ADMISSION_REVOKED');
  let asked = 0;
  assert.equal(await code(openArtifacts(dir, files, () => (asked++ ? denied : []))), 'ADMISSION_REVOKED');
  assert.equal(asked, 2);
  const after = openSync(dir, 'r');
  closeSync(after);
  assert.equal(after, before, 'every descriptor was closed');
});

test('a write to an open file is noticed', async (t) => {
  const { dir, files } = folder(t), got = await openArtifacts(dir, files, allow);
  try { appendFileSync(join(dir, 'model.safetensors'), 'x'); assert.equal(got.unchanged(), false); } finally { got.close(); }
});

test('substituted, linked, unlisted and writable files are refused', async (t) => {
  const cases: [string, (dir: string) => void][] = [
    ['ARTIFACT_MISMATCH', (d) => writeFileSync(join(d, 'config.json'), '{"architectures":["Synthetiс"]}'.slice(0, 31))],
    ['ARTIFACT_MISMATCH', (d) => writeFileSync(join(d, 'model.safetensors'), Buffer.concat([GOOD.subarray(0, -1), Buffer.from([1])]))],
    ['ARTIFACT_MISMATCH', (d) => chmodSync(join(d, 'config.json'), 0o666)],
    ['ARTIFACT_MISSING', (d) => rmSync(join(d, 'config.json'))],
    ['ARTIFACT_MISSING', (d) => { renameSync(join(d, 'config.json'), `${d}.json`); symlinkSync(`${d}.json`, join(d, 'config.json')); t.after(() => rmSync(`${d}.json`, { force: true })); }],
    ['ARTIFACT_MISMATCH', (d) => { rmSync(join(d, 'config.json')); mkdirSync(join(d, 'config.json')); }],
    ['EXECUTABLE_FORMAT', (d) => writeFileSync(join(d, 'modeling_x.py'), '')],
    ['EXECUTABLE_FORMAT', (d) => writeFileSync(join(d, 'pytorch_model.bin'), '')],
    ['ARTIFACT_UNEXPECTED', (d) => writeFileSync(join(d, 'adapter_config.json'), '{}')],
    ['ARTIFACT_UNEXPECTED', (d) => mkdirSync(join(d, 'more'))],
  ];
  for (const [expected, change] of cases) { const { dir, files } = folder(t); change(dir); assert.equal(await code(openArtifacts(dir, files, allow)), expected, String(change)); }
  const { dir, files } = folder(t);
  symlinkSync(dir, `${dir}-link`);
  t.after(() => rmSync(`${dir}-link`, { force: true }));
  assert.equal(await code(openArtifacts(`${dir}-link`, files, allow)), 'ARTIFACT_MISSING');
  assert.equal(await code(openArtifacts(dir, [], allow)), 'ARTIFACT_MISSING');
});

test('an approved digest does not make a dangerous format safe', async (t) => {
  const json = (v: unknown): Buffer => Buffer.from(JSON.stringify(v));
  const cases: [string, Record<string, readonly [ArtifactFile['role'], Buffer]>][] = [
    ['EXECUTABLE_FORMAT', { 'model.pt': ['weights', Buffer.from([0x80, 2])] }],
    ['EXECUTABLE_FORMAT', { 'pytorch_model.bin': ['weights', Buffer.from('PK')] }],
    ['UNTRUSTED_FORMAT', { 'model.safetensors': ['weights', Buffer.from([0x80, 2, 0x63, 0x6f, 0x73, 0x0a, 0, 0, 0, 0])] }],
    ['UNTRUSTED_FORMAT', { 'model.gguf': ['weights', Buffer.from('PK\x03\x04 a zip')] }],
    ['UNTRUSTED_FORMAT', { 'notes.md': ['config', Buffer.from('x')] }],
    ['UNTRUSTED_FORMAT', { 'config.json': ['config', Buffer.from('{"a":1,"a":2}')] }],
    ['REMOTE_CODE', { 'config.json': ['config', json({ auto_map: { AutoModel: 'modeling_x.Model' } })] }],
    ['REMOTE_CODE', { 'config.json': ['config', json({ text_config: { model_file: 'x.py' } })] }],
    ['REMOTE_CODE', { 'tokenizer_config.json': ['tokenizer', json({ auto_map: {} })] }],
    ['REMOTE_CODE', { 'tokenizer_config.json': ['tokenizer', json({ nested: [{ tool_parser_type: 'x' }] })] }],
  ];
  for (const [expected, change] of cases) { const { dir, files } = folder(t, change); assert.equal(await code(openArtifacts(dir, files, allow)), expected, Object.keys(change).join()); }
});

test('a safetensors file is its header and tensors, with nothing hidden', () => {
  const problem = (b: Buffer): string => { try { checkSafetensors((n, at) => b.subarray(at, at + n), b.length); return 'OK'; } catch (e) { return (e as Refusal).problems.join(); } };
  const t = (shape: unknown, data_offsets: unknown, dtype: unknown = 'U8') => ({ dtype, shape, data_offsets });
  assert.equal(problem(GOOD), 'OK');
  assert.equal(problem(tensors({}, 0)), 'OK');
  assert.equal(problem(tensors({ scalar: t([], [0, 1]) }, 1)), 'OK');
  for (const [bytes, why] of [
    [Buffer.alloc(3), 'too short'], [Buffer.concat([Buffer.alloc(8, 0xff), Buffer.alloc(8)]), 'header length'], [tensors('[]', 0), 'header'], [tensors('{ ', 0), 'header'],
    [tensors({ a: t([4], [0, 4]) }, 5), 'bytes that no tensor names'], [tensors({ a: t([4], [1, 5]) }, 5), 'a gap or an overlap'], [tensors({ a: t([4], [0, 4]), b: t([2], [2, 4]) }, 4), 'a gap or an overlap'],
    [tensors({ a: t([5], [0, 4]) }, 4), 'tensor size'], [tensors({ a: t([4], [0, 4], 'PICKLE') }, 4), 'tensor'], [tensors({ a: t([-4], [0, 4]) }, 4), 'tensor'], [tensors({ a: null }, 0), 'tensor'],
    [tensors({ a: t([2 ** 40, 2 ** 40], [0, 4]) }, 4), 'tensor size'],
  ] as const) assert.match(problem(bytes), new RegExp(`${why}$`), why);
});
