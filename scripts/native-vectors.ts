// Writes contracts/native-compute/vectors.v1.json, the cases that TypeScript,
// Python and Rust all run. Without --write it only compares.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../src/core/json-schema.ts';
import { describe, encodeFrame, tensor, type Tensor } from '../src/native/frame.ts';
import { type Cancel, mac, padded, PROTOCOL, type Ready, type Request, type Response } from '../src/native/protocol.ts';

const sha = (c: string): string => c.repeat(64);
const key = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 255));
const at = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const positions = (): Tensor => tensor('positions', 'f32', [3, 3], new Float32Array([0, 0, 0, 1.5, 0, 0, 0, -2.25, 1e-3]));
export const request = (tensors: readonly Tensor[], change: Partial<Request> = {}): Request => ({
  protocol: PROTOCOL, kind: 'request', requestId: at(1), cancellationId: at(2),
  caller: { accountId: 'account-1', projectId: 'project-1' }, scene: { sceneId: 'scene-1', baseRevision: 7, snapshotSha256: sha('a') },
  capability: { name: 'test.echo', version: 1 }, profile: { id: 'fixture', revision: '1', sha256: sha('b') },
  budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 },
  input: { schemaId: 'test.echo.input', schemaSha256: sha('c'), text: '{"note":"Bühne 舞台 🎭"}' }, output: { schemaId: 'test.echo.output', schemaSha256: sha('d') },
  buffers: describe(tensors), ...change,
});
const response = (tensors: readonly Tensor[], change: Partial<Response> = {}): Response => ({
  protocol: PROTOCOL, kind: 'response', requestId: at(1), requestSha256: sha('e'), status: 'completed',
  output: { schemaId: 'test.echo.output', schemaSha256: sha('d'), text: '{"ok":true}' }, error: null, buffers: describe(tensors),
  usage: { wallMs: 12, peakMemoryBytes: null },
  evidence: { kind: 'fixture', runtime: { name: 'fixture', version: '1' }, build: 'test', device: { kind: 'cpu', name: 'cpu' }, profileSha256: sha('b') }, ...change,
});
const cancel: Cancel = { protocol: PROTOCOL, kind: 'cancel', cancellationId: at(2) };
const ready: Ready = {
  protocol: PROTOCOL, kind: 'ready', runtime: { name: 'fixture', version: '1' }, build: 'test', capabilities: [{ name: 'test.echo', version: 1 }],
  devices: [{ kind: 'cpu', name: 'cpu', available: true, reason: null }, { kind: 'gpu', name: 'none', available: false, reason: 'no accelerator on this machine' }], maxPayloadBytes: 2 ** 30,
};
const bytesOf = (control: Parameters<typeof encodeFrame>[0], tensors: readonly Tensor[], sequence = 1): Buffer => Buffer.concat(encodeFrame(control, tensors, key, sequence).parts);

function jsonCases(): { name: string; text?: string; base64?: string; canonical?: string; code?: string }[] {
  const ok = (name: string, text: string) => ({ name, text, canonical: canonicalJson(JSON.parse(text)) });
  const no = (name: string, text: string) => ({ name, text, code: 'MALFORMED_JSON' });
  const raw = (name: string, bytes: number[]) => ({ name, base64: Buffer.from(bytes).toString('base64'), code: 'MALFORMED_JSON' });
  const numbers = ['0', '-0', '1.0', '1e2', '100000000000000', '0.1', '0.000001', '0.0000001', '1.5e-7', '-1.25E+3', '5e-324', '2.2250738585072014e-308', '9007199254740991', '-9007199254740991', '0.30000000000000004', '123456789.125', '1e-400', '4.35', '0.00001234'];
  // A fixed sequence, so that the file is the same each time.
  let seed = 20261227;
  const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  while (numbers.length < 300) {
    const view = new DataView(new ArrayBuffer(8));
    view.setUint32(0, next()); view.setUint32(4, next());
    const x = view.getFloat64(0);
    if (Math.abs(x) <= Number.MAX_SAFE_INTEGER) numbers.push(numbers.length % 3 ? String(x) : x.toExponential(3 + (next() >>> 8) % 14));
    else numbers.push(String((next() % 2e6 - 1e6) / 10 ** ((next() >>> 8) % 9)));
  }
  return [
    ok('keys sort by UTF-16 unit, not by code point', '{"\uffff":1,"\u{10000}":2,"b":3,"B":4,"":5,"10":6,"9":7}'),
    ok('escapes', '"\\u0000\\u001f\\u007f\\u2028\\/\\"\\\\\\b\\f\\n\\r\\t\\u00e9\\ud83c\\udfad"'),
    ok('text outside the first plane stays as it is', '"é 舞台 🎭 \u2028"'),
    ok('nothing is normalised', '["\\u00e9","e\\u0301"]'),
    ok('spaces go', ' { "b" : [ 1 , 2 , { } , [ ] ] , "a" : null } '),
    ok('a key like __proto__ is a key', '{"__proto__":1,"constructor":2}'),
    ok('32 levels', `${'['.repeat(32)}${']'.repeat(32)}`),
    ok('numbers', `[${numbers.join(',')}]`),
    // The value lies exactly between two texts of the shortest length. The last digit has to be even.
    ok('numbers half way between two texts', `[${ties().join(',')}]`),
    no('33 levels', `${'['.repeat(33)}${']'.repeat(33)}`),
    no('a repeated key', '{"a":1,"a":1}'), no('a repeated key in two spellings', '{"a":1,"\\u0061":2}'), no('a repeated key deep inside', '[{"x":{"b":1,"c":2,"b":3}}]'),
    no('half a pair, first', '"\\ud83c"'), no('half a pair, second', '"\\udfad"'), no('half a pair as a key', '{"\\ud800":1}'), no('two first halves', '"\\ud83c\\ud83c"'),
    no('one more than is exact', '9007199254740992'), no('a long number', `1${'0'.repeat(400)}`), no('beyond the largest', '1e999'), no('a large fraction', '1e16'),
    no('NaN', 'NaN'), no('Infinity', '-Infinity'), no('a leading zero', '01'), no('a leading plus', '+1'), no('no digit after the point', '1.'), no('no digit before the point', '.5'), no('hexadecimal', '0x10'),
    no('a comma at the end', '[1,]'), no('single quotes', "{'a':1}"), no('a comment', '[1/*x*/]'), no('a raw line break in a text', '"a\nb"'), no('two documents', '1 2'), no('nothing', ''), no('only spaces', '  '), no('not closed', '{"a":[1'), no('an unknown escape', '"\\x41"'), no('a short escape', '"\\u12"'), no('digits of another script', '\u0661'), no('a no-break space', '\u00a01'), no('a byte order mark', '\ufeff1'),
    raw('a wrong UTF-8 byte', [0x22, 0xff, 0x22]), raw('an overlong slash', [0x22, 0xc0, 0xaf, 0x22]), raw('a surrogate in UTF-8', [0x22, 0xed, 0xa0, 0x80, 0x22]), raw('a cut character', [0x22, 0xf0, 0x9f, 0x8e, 0x22]), raw('beyond the last character', [0x22, 0xf4, 0x90, 0x80, 0x80, 0x22]),
  ];
}

function ties(): string[] {
  const all = ['9007199254740993e-1', '80615882451968.62', '31189300846686.562', '-9007199254740993e-1'];
  let seed = 20261228;
  const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  while (all.length < 200) {
    const odd = (2n ** 52n + BigInt(next()) * 2n ** 20n + BigInt(next() >>> 12)) | 1n, bits = 2 + all.length % 6;
    all.push((BigInt(5 ** bits) * odd).toString().replace(new RegExp(`(\\d{${bits}})$`), '.$1'));
  }
  return all;
}
type Doc = Record<string, unknown>;
function controlCases(): { name: string; kind: string; text: string; code: string | null; repeat?: readonly [string, number] }[] {
  const p = [positions()];
  const base: Record<string, Doc> = { request: request(p) as unknown as Doc, response: response(p) as unknown as Doc, cancel: cancel as unknown as Doc, ready: ready as unknown as Doc };
  const set = (doc: Doc, path: string, value: unknown): Doc => {
    const copy = structuredClone(doc), keys = path.split('/');
    let node = copy as Record<string, Doc>;
    for (const k of keys.slice(0, -1)) node = node[k] as Record<string, Doc>;
    const last = keys.at(-1) as string;
    if (value === undefined) delete node[last]; else (node as Doc)[last] = value;
    return copy;
  };
  const change = (kind: string, path: string, value: unknown, code: string | null = 'CONTRACT_VIOLATION') =>
    ({ name: `${kind}: ${path} = ${value === undefined ? 'missing' : JSON.stringify(value).slice(0, 40)}`, kind, text: canonicalJson(set(base[kind] as Doc, path, value)), code });
  const long = 'x'.repeat(129);
  return [
    ...Object.keys(base).map((kind) => change(kind, 'kind', kind, null)),
    change('request', 'kind', 'response'), change('request', 'protocol', 'scenographist.native-compute/v2'), change('request', 'extra', 1), change('request', 'scene', undefined),
    change('request', 'scene', null, null), change('request', 'caller/projectId', null, null), change('request', 'caller/projectId', ''), change('request', 'caller/accountId', long), change('request', 'caller/accountId', long.slice(1), null), change('request', 'caller/accountId', 'a\n'), change('request', 'caller/accountId', '-a'),
    change('request', 'requestId', at(1).toUpperCase().replace('0', 'A')), change('request', 'requestId', `${at(1)}\n`), change('request', 'requestId', at(1).replaceAll('-', '')),
    change('request', 'scene/baseRevision', -1), change('request', 'scene/baseRevision', 1.5), change('request', 'scene/baseRevision', '7'), change('request', 'scene/baseRevision', true), change('request', 'scene/baseRevision', Number.MAX_SAFE_INTEGER, null),
    change('request', 'capability/name', 'echo'), change('request', 'capability/name', 'a.b.c.d', null), change('request', 'capability/name', 'a.b.c.d.e'), change('request', 'capability/name', 'a..b'), change('request', 'capability/name', 'A.b'), change('request', 'capability/name', `a.${'b'.repeat(33)}`), change('request', 'capability/version', 0),
    change('request', 'budget/maxWallMs', 0), change('request', 'budget/maxWallMs', 3_600_001), change('request', 'budget/maxOutputBytes', 2 ** 30 + 1), change('request', 'profile/sha256', sha('G')), change('request', 'profile/sha256', sha('a').slice(1)),
    { ...change('request', 'input/text', '<long>', null), repeat: ['🎭', 500_000] as const }, { ...change('request', 'input/text', '<long>'), name: 'request: input/text of 1,000,001', repeat: ['x', 1_000_001] as const },
    change('request', 'buffers/0/dtype', 'f128'), change('request', 'buffers/0/byteOrder', 'big'), change('request', 'buffers/0/shape', []), change('request', 'buffers/0/shape', Array(9).fill(1)), change('request', 'buffers/0/name', '1a'), change('request', 'buffers/0/offset', -64), change('request', 'buffers/0/extra', 0), change('request', 'buffers', {}),
    change('response', 'status', 'done'), change('response', 'output', null, null), change('response', 'error', { code: 'low', message: '' }), change('response', 'error', { code: 'E_1', message: '' }, null), change('response', 'usage/peakMemoryBytes', 2 ** 40, null), change('response', 'usage/peakMemoryBytes', 2 ** 40 + 1), change('response', 'evidence/device/kind', 'tpu'), change('response', 'evidence/device/name', ''), change('response', 'evidence/kind', 'real'),
    change('ready', 'devices', []), change('ready', 'devices/1/reason', null), change('ready', 'devices/0/reason', 'broken'), change('ready', 'capabilities', [], null),
    { name: 'request: a list', kind: 'request', text: '[]', code: 'CONTRACT_VIOLATION' }, { name: 'cancel: keys in another order', kind: 'cancel', text: JSON.stringify(cancel), code: 'NOT_CANONICAL' },
    { name: 'cancel: a space', kind: 'cancel', text: `${canonicalJson(cancel)} `, code: 'NOT_CANONICAL' }, { name: 'cancel: a repeated key', kind: 'cancel', text: `{"kind":"cancel",${canonicalJson(cancel).slice(1)}`, code: 'MALFORMED_JSON' },
  ];
}

function frameCases(): { name: string; base64: string; frames: { kind: string; controlSha256?: string }[]; code: string | null }[] {
  const two = [positions(), tensor('indices', 'u32', [1, 3], new Uint32Array([0, 1, 2]))];
  const every = [
    tensor('empty', 'f64', [0, 3], new Float64Array(0)), tensor('one_byte', 'u8', [1], new Uint8Array([255])), tensor('exactly_64', 'i64', [2, 2, 2], new BigInt64Array([-1n, 2n, -3n, 4n, 5n, 6n, 7n, 2n ** 62n])),
    tensor('halves', 'f16', [2], new Uint16Array([0x3c00, 0xc000])), tensor('not_a_number', 'f64', [2], new Float64Array([Number.NaN, -0])),
  ];
  const good = bytesOf(request(two), two);
  const resign = (frame: Buffer): Buffer => { mac(key, frame, frame.subarray(64, 64 + frame.readUInt32LE(8))).copy(frame, 32); return frame; };
  const edit = (change: (b: Buffer) => void, sign = true): Buffer => { const copy = Buffer.from(good); change(copy); return sign ? resign(copy) : copy; };
  /** A frame around any document, so that the reader and not the writer has to refuse it. */
  const around = (control: unknown, payload: Buffer, count: number): Buffer => {
    const text = Buffer.from(typeof control === 'string' ? control : canonicalJson(control)), head = Buffer.alloc(64);
    good.copy(head, 0, 0, 32);
    head.writeUInt32LE(text.length, 8); head.writeUInt32LE(count, 12); head.writeBigUInt64LE(BigInt(payload.length), 16);
    return resign(Buffer.concat([head, text, Buffer.alloc(padded(text.length) - text.length), payload]));
  };
  const start = 64 + padded(good.readUInt32LE(8)), payload = good.subarray(start);
  const withBuffer = (change: object, extra: Partial<Request> = {}): Request => { const r = request(two, extra); return { ...r, buffers: [{ ...(r.buffers[0] as Request['buffers'][0]), ...change }, r.buffers[1] as Request['buffers'][0]] }; };
  const yes = (name: string, list: { bytes: Buffer; kind: string }[]) => ({ name, base64: Buffer.concat(list.map((f) => f.bytes)).toString('base64'), frames: list.map((f) => ({ kind: f.kind })), code: null });
  const no = (name: string, bytes: Buffer, code: string, before: string[] = []) => ({ name, base64: bytes.toString('base64'), frames: before.map((kind) => ({ kind })), code });
  return [
    yes('nothing at all', []), yes('a request with two buffers', [{ bytes: good, kind: 'request' }]), yes('every edge of a buffer', [{ bytes: bytesOf(response(every), every), kind: 'response' }]),
    yes('four frames in order', [{ bytes: bytesOf(ready, [], 1), kind: 'ready' }, { bytes: bytesOf(request([]), [], 2), kind: 'request' }, { bytes: bytesOf(cancel, [], 3), kind: 'cancel' }, { bytes: bytesOf(response([], { status: 'cancelled', output: null, error: { code: 'CANCELLED', message: 'the caller cancelled' } }), [], 4), kind: 'response' }]),
    no('another protocol', edit((b) => { b[0] = 0x73; }), 'BAD_MAGIC'), no('version 2', edit((b) => { b[6] = 2; }), 'UNSUPPORTED_VERSION'), no('an unknown type', edit((b) => { b[4] = 5; }), 'BAD_FRAME'), no('type 0', edit((b) => { b[4] = 0; }), 'BAD_FRAME'), no('the spare byte', edit((b) => { b[5] = 1; }), 'BAD_FRAME'),
    no('no document', edit((b) => { b.writeUInt32LE(0, 8); }), 'BAD_FRAME'), no('a document over the limit', edit((b) => { b.writeUInt32LE(2 ** 21 + 1, 8); }), 'FRAME_TOO_LARGE'), no('65 buffers', edit((b) => { b.writeUInt32LE(65, 12); }), 'FRAME_TOO_LARGE'),
    no('a payload over the limit', edit((b) => { b.writeBigUInt64LE(2n ** 30n + 64n, 16); }), 'FRAME_TOO_LARGE'), no('the largest payload there is', edit((b) => { b.writeBigUInt64LE(2n ** 64n - 64n, 16); }), 'FRAME_TOO_LARGE'), no('a payload off the grid', edit((b) => { b.writeBigUInt64LE(65n, 16); }), 'BAD_FRAME'),
    no('another key', edit((b) => { b[40] = (b[40] as number) ^ 1; }, false), 'MAC_MISMATCH'), no('a changed document', edit((b) => { b[70] = (b[70] as number) ^ 1; }, false), 'MAC_MISMATCH'), no('a changed header', edit((b) => { b.writeBigUInt64LE(2n, 24); }, false), 'MAC_MISMATCH'),
    no('it starts at 2', edit((b) => { b.writeBigUInt64LE(2n, 24); }), 'SEQUENCE_MISMATCH'), no('the same frame twice', Buffer.concat([good, good]), 'SEQUENCE_MISMATCH', ['request']), no('a frame is lost', Buffer.concat([bytesOf(ready, [], 1), bytesOf(cancel, [], 3)]), 'SEQUENCE_MISMATCH', ['ready']),
    no('the wrong type for the document', edit((b) => { b[4] = 2; }), 'CONTRACT_VIOLATION'), no('dirty padding after the document', around(`${canonicalJson(request([]))}`, Buffer.alloc(0), 0).map((x, i, all) => (i === all.length - 1 ? 1 : x)) as Buffer, 'BAD_FRAME'),
    no('dirty padding after a buffer', edit((b) => { b[b.length - 1] = 1; }), 'BAD_FRAME'), no('a changed number', edit((b) => { b[start + 13] = (b[start + 13] as number) ^ 1; }), 'BUFFER_DIGEST_MISMATCH'),
    no('the document counts one buffer more', around(request(two), payload, 1), 'BUFFER_MISMATCH'), no('a wrong shape', around(withBuffer({ shape: [3, 4] }), payload, 2), 'BUFFER_MISMATCH'), no('a shape that overflows', around(withBuffer({ shape: [2 ** 40, 2 ** 40, 2 ** 40] , strides: [0, 0, 4] }), payload, 2), 'BUFFER_MISMATCH'),
    no('strides of an interleaved array', around(withBuffer({ strides: [24, 4] }), payload, 2), 'BUFFER_MISMATCH'), no('strides for another rank', around(withBuffer({ strides: [4] }), payload, 2), 'BUFFER_MISMATCH'), no('two buffers in one place', around(withBuffer({ offset: 64 }), payload, 2), 'BUFFER_MISMATCH'),
    no('one name twice', around(withBuffer({ name: 'indices' }), payload, 2), 'BUFFER_MISMATCH'), no('a payload that nothing describes', around(request(two), Buffer.concat([payload, Buffer.alloc(64)]), 2), 'BUFFER_MISMATCH'),
    no('it ends inside the header', good.subarray(0, 63), 'TRUNCATED_FRAME'), no('it ends after the header', good.subarray(0, 64), 'TRUNCATED_FRAME'), no('it ends inside the document', good.subarray(0, 200), 'TRUNCATED_FRAME'), no('it ends before the payload', good.subarray(0, start), 'TRUNCATED_FRAME'), no('it ends one byte early', good.subarray(0, -1), 'TRUNCATED_FRAME'),
    no('a good frame, then rubbish', Buffer.concat([good, Buffer.alloc(64, 7)]), 'BAD_MAGIC', ['request']),
  ];
}

export const vectors = (): string => `${JSON.stringify({
  about: 'Made by scripts/native-vectors.ts. In json: a text and its canonical form, or the code of its refusal. In control: one document; when it has repeat, <long> in its text stands for that many of that text. In frames: a stream, the frames read from it, and the code of the error after them.',
  protocol: PROTOCOL, key: key.toString('hex'), json: jsonCases(), control: controlCases(), frames: frameCases(),
}, null, 1)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL('../contracts/native-compute/vectors.v1.json', import.meta.url);
  const text = vectors();
  if (process.argv.includes('--write')) writeFileSync(path, text);
  else if (readFileSync(path, 'utf8') !== text) { console.error('vectors.v1.json is not what the script writes'); process.exitCode = 1; }
}
