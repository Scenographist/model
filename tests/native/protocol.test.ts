import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { vectors } from '../../scripts/native-vectors.ts';
import { checkSchema } from '../../src/core/json-schema.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { elements, encodeFrame, type Frame, FrameReader, tensor } from '../../src/native/frame.ts';
import { canonical, type Control, DTYPES, type Kind, layout, LIMITS, parseJson, PROTOCOL, protocolText, readControl, vectorsText } from '../../src/native/protocol.ts';

interface Vectors {
  protocol: string; key: string;
  json: { name: string; text?: string; base64?: string; canonical?: string; code?: string }[];
  control: { name: string; kind: Kind; text: string; code: string | null; repeat?: [string, number] }[];
  frames: { name: string; base64: string; frames: { kind: Kind }[]; code: string | null }[];
}
const v = JSON.parse(vectorsText()) as Vectors;
const key = Buffer.from(v.key, 'hex');
const code = (run: () => unknown): string | null => {
  try { run(); return null; } catch (error) { if (error instanceof Refusal) return error.code; throw error; }
};
/** Every frame of a stream, and the code that ended it. The chunks are cut in every size, as a pipe cuts them. */
function readAll(bytes: Buffer, chunk: number): { frames: Frame[]; code: string | null } {
  const reader = new FrameReader(key), frames: Frame[] = [];
  const end = code(() => {
    for (let i = 0; i < bytes.length; i += chunk) frames.push(...reader.push(bytes.subarray(i, i + chunk)));
    reader.end();
  });
  return { frames, code: end };
}

test('the contract is closed, and Python holds the same bytes', () => {
  const contract = JSON.parse(protocolText()) as { protocol: string; schemas: Record<string, never> };
  assert.equal(contract.protocol, PROTOCOL);
  for (const schema of Object.values(contract.schemas)) checkSchema(schema);
  assert.equal(readFileSync(new URL('../../ml/src/scenographist_ml/protocol/protocol.v1.json', import.meta.url), 'utf8'), protocolText());
  assert.equal(vectorsText(), vectors(), 'run: node bin/run.mjs scripts/native-vectors.ts --write');
});

test('JSON has one canonical text, or is refused', () => {
  for (const c of v.json) {
    if (c.base64 !== undefined) assert.equal(code(() => readControl('cancel', Buffer.from(c.base64 as string, 'base64'))), c.code, c.name);
    else if (c.code !== undefined) assert.equal(code(() => parseJson(c.text as string)), c.code, c.name);
    else assert.equal(canonical(parseJson(c.text as string)), c.canonical, c.name);
  }
});

test('a control document is exactly what the contract says', () => {
  for (const c of v.control) {
    const text = c.repeat ? c.text.replace('<long>', c.repeat[0].repeat(c.repeat[1])) : c.text;
    assert.equal(code(() => readControl(c.kind, Buffer.from(text))), c.code, c.name);
  }
});

test('frames are read the same however they are cut, and are written again byte for byte', () => {
  for (const c of v.frames) {
    const bytes = Buffer.from(c.base64, 'base64');
    for (const chunk of [1, 63, 64, 1000, 1 << 20]) {
      const read = readAll(bytes, chunk);
      // A reader may see the end of a stream together with its last whole frame.
      if (chunk === 1 || c.code === null) assert.deepEqual(read.frames.map((f) => f.kind), c.frames.map((f) => f.kind), `${c.name}, ${chunk}`);
      assert.equal(read.code, c.code, `${c.name}, ${chunk}`);
      if (c.code === null) assert.ok(Buffer.concat(read.frames.flatMap((f, i) => encodeFrame(f.control, f.tensors, key, i + 1).parts)).equals(bytes), c.name);
    }
  }
});

test('every single changed bit is noticed', () => {
  const bytes = Buffer.from(v.frames.find((f) => f.name === 'a request with two buffers')?.base64 as string, 'base64');
  let accepted = 0;
  for (let i = 0; i < bytes.length * 8; i++) {
    const changed = Buffer.from(bytes);
    changed[i >> 3] = (changed[i >> 3] as number) ^ (1 << (i & 7));
    if (readAll(changed, changed.length).code === null) accepted++;
  }
  assert.equal(accepted, 0, `of ${bytes.length * 8} changes`);
});

test('a finished channel stays finished, and a wrong key or limit is refused', () => {
  const good = Buffer.from(v.frames[1]?.base64 as string, 'base64'), reader = new FrameReader(key);
  assert.equal(code(() => reader.push(Buffer.alloc(64))), 'BAD_MAGIC');
  assert.equal(code(() => reader.push(good)), 'CHANNEL_CLOSED');
  assert.equal(code(() => new FrameReader(Buffer.alloc(16))), 'BAD_KEY');
  assert.equal(code(() => new FrameReader(key, 64).push(good)), 'FRAME_TOO_LARGE');
  assert.equal(code(() => new FrameReader(Buffer.alloc(32)).push(good)), 'MAC_MISMATCH');
});

test('a tensor fits its shape and gives its elements back', () => {
  const t = tensor('x', 'f64', [2, 2], new Float64Array([1, 2, 3, 4]));
  assert.deepEqual([...elements(t, 'f64')], [1, 2, 3, 4]);
  assert.equal(code(() => elements(t, 'f32')), 'BUFFER_MISMATCH');
  assert.equal(code(() => tensor('x', 'f64', [3], new Float64Array(4))), 'BUFFER_MISMATCH');
  assert.equal(code(() => tensor('x', 'f32', [2], new Float64Array(1))), 'BUFFER_MISMATCH');
  assert.deepEqual(layout('f32', [2, 3, 4]), { strides: [48, 16, 4], byteLength: 96 });
  assert.equal(layout('u8', [2 ** 40, 2]), null);
  // Elements read from a frame lie on their own boundary.
  const all = readAll(Buffer.from(v.frames[2]?.base64 as string, 'base64'), 7).frames[0] as Frame;
  assert.deepEqual([...elements(all.tensors[2] as never, 'i64')].slice(0, 3), [-1n, 2n, -3n]);
  assert.ok(Number.isNaN(elements(all.tensors[4] as never, 'f64')[0]) && Object.is(elements(all.tensors[4] as never, 'f64')[1], -0));
  assert.equal(Object.keys(DTYPES).length, 11);
});

test('the writer refuses what the reader would refuse', () => {
  const control = readAll(Buffer.from(v.frames[1]?.base64 as string, 'base64'), 1 << 20).frames[0] as Frame;
  assert.equal(code(() => encodeFrame(control.control, [], key, 1)), 'BUFFER_MISMATCH');
  assert.equal(code(() => encodeFrame({ ...control.control, requestId: 'x' } as Control, control.tensors, key, 1)), 'CONTRACT_VIOLATION');
  assert.equal(code(() => canonical({ a: '\ud800' })), 'MALFORMED_JSON');
  assert.equal(LIMITS.controlBytes, 2 * 1024 * 1024);
});
