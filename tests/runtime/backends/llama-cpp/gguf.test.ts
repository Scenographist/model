import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openArtifacts } from '../../../../src/admission/artifacts.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { type GgufFacts, readGguf } from '../../../../src/runtime/backends/llama-cpp/gguf.ts';
import { llamaLaunch, type LlamaLaunchOptions } from '../../../../src/runtime/backends/llama-cpp/launch.ts';
import { inspectGguf, lowerBoundBytes } from '../../../../src/runtime/backends/llama-cpp/native.ts';
import type { RuntimeProfile } from '../../../../src/runtime/profile.ts';
import { checkLaunch } from '../../../../src/runtime/supervisor/launch.ts';
import { llamaProfile } from '../../../../src/testing/fake-llama-server.ts';
import { gguf, type GgufOptions, TEMPLATE, TENSORS, u64 } from '../../../../src/testing/gguf.ts';

const dir = mkdtempSync(join(tmpdir(), 'sceno-gguf-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const read = (bytes: Buffer): GgufFacts => { const path = join(dir, `${++n}.gguf`); writeFileSync(path, bytes); const fd = openSync(path, 'r'); try { return readGguf(fd); } finally { closeSync(fd); } };
const code = (options: GgufOptions | Buffer): string => { try { read(Buffer.isBuffer(options) ? options : gguf(options)); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; } };

test('the header says what the file is', () => {
  const f = read(gguf());
  assert.deepEqual({ ...f, tokenizerDigest: '' }, {
    architecture: 'llama', quantization: 'Q4_K_M', tensorBytes: { Q4_K: 144, F32: 32 }, weightsBytes: 160 + 32, contextTokens: 4096, vocabulary: 3, chatTemplateDigest: sha256(TEMPLATE), tokenizerDigest: '',
    kvBytesPerToken: 2 * 2 * (32 + 32) * 2, // layers x kv heads x (key + value) x F16
  });
  assert.equal(lowerBoundBytes(f, 4096), 192 + 512 * 4096);
  assert.equal(read(gguf({ entries: { 'llama.attention.key_length': ['u32', 64] } })).kvBytesPerToken, 2 * 2 * (64 + 32) * 2);
  assert.equal(read(gguf({ entries: { 'llama.attention.head_count_kv': null } })).kvBytesPerToken, 2 * 8 * 64 * 2);
});

test('any change of the tokenizer or the template shows', () => {
  const first = read(gguf());
  for (const entries of [{ 'tokenizer.ggml.tokens': ['strs', ['a', 'b', 'c']] }, { 'tokenizer.ggml.add_bos_token': ['bool', false] }, { 'tokenizer.ggml.bos_token_id': ['i32', 0] }, { 'tokenizer.new': ['u32', 1] }, { 'tokenizer.ggml.bos_token_id': null }] as NonNullable<GgufOptions['entries']>[]) {
    const other = read(gguf({ entries }));
    assert.notEqual(other.tokenizerDigest, first.tokenizerDigest, JSON.stringify(entries));
    assert.equal(other.chatTemplateDigest, first.chatTemplateDigest);
  }
  const template = read(gguf({ entries: { 'tokenizer.chat_template': ['str', 'other'] } }));
  assert.deepEqual([template.tokenizerDigest === first.tokenizerDigest, template.chatTemplateDigest === first.chatTemplateDigest], [true, false]);
  assert.equal(read(gguf({ entries: { 'general.name': ['str', 'renamed'] } })).tokenizerDigest, first.tokenizerDigest);
});

test('a broken header is refused', () => {
  const [a, b] = TENSORS as [typeof TENSORS[0], typeof TENSORS[0]], whole = gguf();
  const cases: (GgufOptions | Buffer)[] = [
    Buffer.alloc(0), Buffer.from('GGML'), whole.subarray(0, 100), whole.subarray(0, whole.length - 64), { version: 2 }, { version: 0x03000000 }, { tail: 64 }, { twice: 'general.name' },
    { counts: { entries: 5000 } }, { counts: { entries: 2n ** 63n } }, { counts: { tensors: 2n ** 63n } }, { counts: { tensors: 3 } }, { counts: { entries: 14 } }, { tensors: [] },
    { entries: { 'tokenizer.chat_template': null } }, { entries: { 'tokenizer.chat_template': ['u32', 1] } }, { entries: { 'tokenizer.ggml.tokens': null } }, { entries: { 'tokenizer.ggml.tokens': ['strs', []] } }, { entries: { 'llama.block_count': null } }, { entries: { 'llama.block_count': ['u32', 0] } },
    { entries: { 'llama.context_length': ['str', '4096'] } }, { entries: { 'llama.context_length': ['f32', 4096] } }, { entries: { 'llama.context_length': ['i32', -1] } }, { entries: { 'general.alignment': ['u32', 12] } }, { entries: { 'llama.embedding_length': ['u32', 4] } },
    { entries: { 'bad key': ['u32', 1] } }, { entries: { x: ['raw', 13, Buffer.alloc(8)] } }, { entries: { x: ['raw', 7, Buffer.from([2])] } }, { entries: { x: ['raw', 8, u64(2n ** 40n)] } }, { entries: { x: ['raw', 9, Buffer.concat([Buffer.from([9, 0, 0, 0]), u64(1)])] } }, { entries: { x: ['raw', 9, Buffer.concat([Buffer.from([4, 0, 0, 0]), u64(2n ** 40n)])] } },
    { tensors: [a, a] }, { tensors: [{ ...a, name: '' }] }, { tensors: [{ ...a, shape: [255, 1] }] }, { tensors: [{ ...a, shape: [256, 0] }] }, { tensors: [{ ...a, shape: [] }] }, { tensors: [{ ...a, shape: [256, 1, 1, 1, 1] }] },
    { tensors: [a, { ...b, offset: 0 }] }, { tensors: [{ ...a, offset: 32 }] }, { tensors: [{ ...a, shape: [2 ** 39, 2 ** 39] }] }, { tensors: [{ ...a, bytes: 1440 }] },
  ];
  for (const [i, c] of cases.entries()) assert.equal(code(c), 'UNTRUSTED_FORMAT', `case ${i}`);
});

test('a header cut or changed at any byte never gets past as something else than a refusal', () => {
  const whole = gguf(), end = whole.length - 192;
  for (let i = 0; i < end; i += 3) {
    assert.notEqual(code(whole.subarray(0, i)), 'OK');
    const changed = Buffer.from(whole);
    changed[i]! ^= 0xff;
    code(changed); // it reads or refuses; anything else throws here
  }
});

test('what this repository cannot account for is refused, not guessed', () => {
  const cases: GgufOptions[] = [
    { entries: { 'general.architecture': ['str', 'gemma3'] } }, { entries: { 'general.architecture': null } }, { entries: { 'general.type': ['str', 'adapter'] } }, { entries: { 'split.count': ['u32', 2] } }, { entries: { 'adapter.type': ['str', 'lora'] } }, { entries: { 'clip.has_vision_encoder': ['bool', true] } },
    { entries: { 'general.file_type': ['u32', 143] } }, { entries: { 'general.file_type': null } }, { entries: { 'llama.attention.sliding_window': ['u32', 4096] } }, { entries: { 'llama.attention.head_count_kv': ['u32s', [1, 2]] } },
    { entries: { 'tokenizer.chat_template.tool_use': ['str', 'x'] } }, { entries: { 'tokenizer.chat_templates': ['strs', ['tool_use']] } }, { tensors: [{ ...TENSORS[0]!, type: 143 }] },
  ];
  for (const [i, c] of cases.entries()) assert.equal(code(c), 'HARDWARE_UNSUPPORTED', `case ${i}`);
});

test('a file that differs from the profile is refused before a process could get it', async () => {
  const folder = mkdtempSync(join(dir, 'm-')), bytes = gguf();
  writeFileSync(join(folder, 'm.gguf'), bytes, { mode: 0o600 });
  const file = { path: 'm.gguf', role: 'weights', bytes: bytes.length, sha256: sha256(bytes) } as const, opened = await openArtifacts(folder, [file], () => []);
  try {
    const facts = read(bytes), base = llamaProfile(), identity = { ...base.identity, chatTemplateDigest: facts.chatTemplateDigest, tokenizerDigest: facts.tokenizerDigest, quantization: 'Q4_K_M', contextTokens: 4096 };
    const profile = (over: Partial<RuntimeProfile['identity']> = {}, requiredBytes = lowerBoundBytes(facts, 4096)): RuntimeProfile => ({ ...base, identity: { ...identity, ...over }, memory: { requiredBytes, limitBytes: 2 ** 30 } });
    assert.deepEqual(inspectGguf(opened, profile()), facts);
    for (const p of [profile({ chatTemplateDigest: 'a'.repeat(64) }), profile({ tokenizerDigest: 'a'.repeat(64) }), profile({ quantization: 'Q8_0' }), profile({ contextTokens: 8192 }, 2 ** 29), profile({}, lowerBoundBytes(facts, 4096) - 1)]) assert.throws(() => inspectGguf(opened, p), { code: 'ARTIFACT_MISMATCH' });
    assert.throws(() => inspectGguf({ ...opened, files: [...opened.files, ...opened.files] }, profile()), { code: 'ARTIFACT_UNEXPECTED' });
  } finally { opened.close(); }
});

test('the server is started in one way for each device', () => {
  const base = llamaProfile(), profile: RuntimeProfile = { ...base, identity: { ...base.identity, contextTokens: 4096 } };
  const make = (o: Partial<LlamaLaunchOptions> = {}) => llamaLaunch({ program: { path: '/opt/llama-server', sha256: 'a'.repeat(64) }, device: 'cpu', profile, modelFile: 'm.gguf', threads: 4, limits: { memoryBytes: 2 ** 30, tasks: 64, startMs: 1000, lifetimeMs: 1000, strictMemory: true }, ...o });
  const after = (args: readonly string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];
  const cpu = make(), metal = make({ device: 'metal' }), cuda = make({ device: 'cuda:1' });
  for (const l of [cpu, metal, cuda]) {
    checkLaunch(l);
    for (const flag of ['--offline', '--no-ui', '--no-agent', '--no-cache-prompt', '--no-context-shift', '--log-disable', '--no-ui-mcp-proxy']) assert.ok(l.args.includes(flag), flag);
    assert.deepEqual([after(l.args, '--host'), after(l.args, '--model'), after(l.args, '--parallel'), after(l.args, '--ctx-size'), after(l.args, '--cache-ram')], ['{socket}', '{model}/m.gguf', '1', '4096', '0']);
  }
  assert.deepEqual([after(cpu.args, '--device'), after(metal.args, '--device'), after(cuda.args, '--device')], ['none', 'MTL0', 'CUDA0']);
  assert.deepEqual([cpu.devices, cuda.devices, cuda.env.CUDA_VISIBLE_DEVICES], [[], ['/dev/nvidia1', '/dev/nvidiactl', '/dev/nvidia-uvm'], '1']);
  for (const bad of [{ device: 'vulkan' }, { device: 'cuda' }, { device: 'cuda:1,2' }, { modelFile: '../m.gguf' }, { modelFile: '-m.gguf' }, { modelFile: 'm.bin' }, { threads: 0 }, { profile: base }]) assert.throws(() => make(bad), { code: 'LAUNCH_REFUSED' }, JSON.stringify(bad));
});

test('the tensors must be what the file calls itself', () => {
  const t = (name: string, type: number, bytes: number, rows = 1) => ({ name, shape: [256, rows], type, bytes: bytes * rows }), norm = { name: 'output_norm.weight', shape: [8], type: 0, bytes: 32 };
  const as = (fileType: number, ...tensors: Parameters<typeof t>[]): string => read(gguf({ entries: { 'general.file_type': ['u32', fileType] }, tensors: [...tensors.map((x) => t(...x)), norm] })).quantization;
  // A mixture with some better tensors is what upstream makes.
  assert.equal(as(15, ['a', 12, 144, 3], ['b', 14, 210]), 'Q4_K_M');
  assert.equal(as(29, ['a', 22, 82, 2], ['b', 21, 110]), 'IQ2_M');
  assert.equal(as(1, ['a', 1, 512]), 'F16');
  for (const [type, ...tensors] of [[15, ['a', 0, 1024]], [15, ['a', 10, 84]], [15, ['a', 12, 144, 3], ['b', 10, 84]], [15, ['a', 12, 144], ['b', 14, 210, 3]], [7, ['a', 12, 144]]] as [number, ...Parameters<typeof t>[]][]) assert.throws(() => as(type, ...tensors), { code: 'UNTRUSTED_FORMAT' });
  assert.throws(() => as(23, ['a', 18, 98]), { code: 'HARDWARE_UNSUPPORTED' });
});

test('a broken chat template is refused and not repaired', () => {
  const broken = (b: number): Buffer => Buffer.concat([u64(3), Buffer.from([0x61, b, 0x62])]);
  for (const b of [0xff, 0xfe]) assert.throws(() => read(gguf({ entries: { 'tokenizer.chat_template': ['raw', 8, broken(b)] } })), { code: 'UNTRUSTED_FORMAT' });
});
