// Reads the header of a GGUF file: what the model is, before any runtime sees
// it. Our own reader, because upstream's is C++ inside the program that is to
// be judged. It reads no weights. Layout: ggml/include/gguf.h at the revision
// in runtimes/llama-cpp/runtime.v1.json.
import { createHash } from 'node:crypto';
import { fstatSync, readSync } from 'node:fs';
import { digestJson, sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';

export const MAX_HEADER_BYTES = 64 * 1024 ** 2;
const MAX_KV = 4096, MAX_TENSORS = 65_536, MAX_STRING = 1024 ** 2, MAX_ITEMS = 2 ** 22, MAX_KEY = 256, CHUNK = 1024 ** 2;

/** Architectures with plain full attention, so that the size of the cache follows from the header. Others need their own arithmetic first. */
export const SUPPORTED_ARCHITECTURES: readonly string[] = ['llama', 'qwen2', 'qwen2moe', 'qwen3', 'qwen3moe'];

/** general.file_type, from LlamaFileType. IQ3_XS and IQ3_XXS are left out, because upstream puts much of them into smaller types than the name says. */
const FILE_TYPES: Readonly<Record<number, string>> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K',
  19: 'IQ2_XXS', 20: 'IQ2_XS', 21: 'Q2_K_S', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M', 28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M', 32: 'BF16',
};
/** ggml type: values in a block and bytes of a block, from GGML_QUANT_SIZES. */
const TENSOR_TYPES: Readonly<Record<number, readonly [string, number, number]>> = {
  0: ['F32', 1, 4], 1: ['F16', 1, 2], 2: ['Q4_0', 32, 18], 3: ['Q4_1', 32, 20], 6: ['Q5_0', 32, 22], 7: ['Q5_1', 32, 24], 8: ['Q8_0', 32, 34],
  10: ['Q2_K', 256, 84], 11: ['Q3_K', 256, 110], 12: ['Q4_K', 256, 144], 13: ['Q5_K', 256, 176], 14: ['Q6_K', 256, 210],
  16: ['IQ2_XXS', 256, 66], 17: ['IQ2_XS', 256, 74], 18: ['IQ3_XXS', 256, 98], 19: ['IQ1_S', 256, 50], 20: ['IQ4_NL', 32, 18], 21: ['IQ3_S', 256, 110], 22: ['IQ2_S', 256, 82], 23: ['IQ4_XS', 256, 136], 29: ['IQ1_M', 256, 56], 30: ['BF16', 1, 2],
};
/** The tensor type that a file type is made of, as llama-quant.cpp chooses it. Some tensors get more bits, and none gets fewer. */
const mainType = (quantization: string): string => ({ IQ2_S: 'IQ2_XS', IQ2_M: 'IQ2_S', IQ3_M: 'IQ3_S' } as Readonly<Record<string, string>>)[quantization] ?? quantization.replace(/^(Q\d_K)_[SML]$/, '$1');
const bitsOf = (label: string): number => { const [, block, bytes] = Object.values(TENSOR_TYPES).find(([l]) => l === label)!; return (bytes * 8) / block; };

/** Bytes of a fixed-size value. 8 is a string and 9 an array. */
const SIZES: Readonly<Record<number, number>> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const INTEGERS = [0, 1, 2, 3, 4, 5, 10, 11];

export interface GgufFacts {
  readonly architecture: string;
  readonly quantization: string;
  /** Stored bytes of each tensor type. */
  readonly tensorBytes: Readonly<Record<string, number>>;
  readonly weightsBytes: number;
  readonly contextTokens: number;
  readonly vocabulary: number;
  readonly chatTemplateDigest: string;
  /** Over everything below `tokenizer.` but the chat template. */
  readonly tokenizerDigest: string;
  readonly kvBytesPerToken: number;
}

const bad = (reason: string): Refusal => new Refusal('UNTRUSTED_FORMAT', `the GGUF header is not usable: ${reason}`);
const unsupported = (reason: string): Refusal => new Refusal('HARDWARE_UNSUPPORTED', reason);

const utf8 = (bytes: Buffer, what: string): string => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw bad(`${what} is not UTF-8`); } };

class Reader {
  #at = 0;
  #start = 0;
  #buffer: Buffer = Buffer.alloc(0);
  readonly #fd: number;
  readonly size: number;
  constructor(fd: number) { this.#fd = fd; this.size = fstatSync(fd).size; }
  get at(): number { return this.#at; }
  take(n: number): Buffer {
    if (this.#at + n > Math.min(this.size, MAX_HEADER_BYTES)) throw bad('it ends too early or is too long');
    const from = this.#at - this.#start;
    if (from + n > this.#buffer.length) {
      const next = Buffer.alloc(Math.min(Math.max(CHUNK, n), this.size - this.#at));
      let got = 0;
      while (got < next.length) { const r = readSync(this.#fd, next, got, next.length - got, this.#at + got); if (r === 0) throw bad('it changed while it was read'); got += r; }
      this.#buffer = next;
      this.#start = this.#at;
      this.#at += n;
      return next.subarray(0, n);
    }
    this.#at += n;
    return this.#buffer.subarray(from, from + n);
  }
  u32(): number { return this.take(4).readUInt32LE(); }
  count(max: number, what: string): number {
    const n = this.take(8).readBigUInt64LE();
    if (n > BigInt(max)) throw bad(`${what} is too large`);
    return Number(n);
  }
  text(max: number, what: string): string {
    return utf8(this.take(this.count(max, what)), what);
  }
}

type Value = string | number | bigint | boolean | readonly (string | number | bigint | boolean)[] | { readonly length: number };

/** Reads one value and gives its bytes to `hash`. Of an array only the length is kept. */
function readValue(r: Reader, type: number, hash: (b: Buffer) => void): Value {
  const text = (): Buffer => { const n = r.take(8), length = n.readBigUInt64LE(); hash(n); if (length > BigInt(MAX_STRING)) throw bad('a text is too long'); const b = r.take(Number(length)); hash(b); return b; };
  const fixed = (t: number): string | number | bigint | boolean => {
    // Two different broken texts must not become the same one.
    if (t === 8) return utf8(text(), 'a text');
    const size = SIZES[t];
    if (size === undefined) throw bad(`value type ${t} is unknown`);
    const b = r.take(size);
    hash(b);
    if (t === 7) { if (b[0]! > 1) throw bad('a truth value is neither'); return b[0] === 1; }
    if (t === 10) return b.readBigUInt64LE();
    if (t === 11) return b.readBigInt64LE();
    if (t === 6) return b.readFloatLE();
    if (t === 12) return b.readDoubleLE();
    return t % 2 === 1 ? b.readIntLE(0, size) : b.readUIntLE(0, size);
  };
  if (type !== 9) return fixed(type);
  const head = r.take(12), item = head.readUInt32LE(0), length = head.readBigUInt64LE(4);
  hash(head);
  if (length > BigInt(MAX_ITEMS)) throw bad('a list is too long');
  if (item === 9) throw bad('a list holds lists');
  const size = SIZES[item];
  if (size !== undefined) for (let left = Number(length) * size; left > 0;) { const n = Math.min(left, CHUNK); hash(r.take(n)); left -= n; }
  // Single tokens may be parts of a character.
  else if (item === 8) for (let i = 0; i < Number(length); i++) text();
  else throw bad(`value type ${item} is unknown`);
  return { length: Number(length) };
}

/** Reads the header at the start of an open file. It throws a Refusal for anything that is not one whole, plain model of a known architecture. */
export function readGguf(fd: number): GgufFacts {
  const r = new Reader(fd);
  if (r.take(4).toString('latin1') !== 'GGUF') throw bad('the mark is missing');
  const version = r.u32();
  if (version !== 3) throw bad(`version ${version} is not 3`); // a big-endian file shows up here
  const tensors = r.count(MAX_TENSORS, 'the number of tensors'), entries = r.count(MAX_KV, 'the number of entries');

  const values = new Map<string, Value>(), types = new Map<string, number>(), tokenizer: Record<string, string> = {};
  let template: string | null = null;
  for (let i = 0; i < entries; i++) {
    const key = r.text(MAX_KEY, 'a key');
    if (!/^[\x21-\x7e]+$/.test(key) || values.has(key)) throw bad('a key is malformed or there twice');
    const type = r.u32(), hash = createHash('sha256').update(String(type));
    const value = readValue(r, type, (b) => hash.update(b));
    values.set(key, value);
    types.set(key, type);
    if (key === 'tokenizer.chat_template') { if (typeof value !== 'string') throw bad('the chat template is not a text'); template = value; }
    // Upstream would choose one of these by itself for some requests.
    else if (key.startsWith('tokenizer.chat_template')) throw unsupported('a file with several chat templates is not supported');
    else if (key.startsWith('tokenizer.')) tokenizer[key] = hash.digest('hex');
  }
  const integer = (key: string, fallback?: number): number => {
    const v = values.get(key);
    if (v === undefined && fallback !== undefined) return fallback;
    const n = INTEGERS.includes(types.get(key) ?? -1) ? Number(v) : NaN;
    if (!Number.isSafeInteger(n) || n < 1 || n > 2 ** 31) throw typeof v === 'object' ? unsupported(`${key} differs by layer`) : bad(`${key} is missing or not a positive number`);
    return n;
  };

  const architecture = values.get('general.architecture');
  if (typeof architecture !== 'string' || !SUPPORTED_ARCHITECTURES.includes(architecture)) throw unsupported('the architecture of this model is not supported');
  if ((values.get('general.type') ?? 'model') !== 'model') throw unsupported('the file is not a whole model');
  if ([...values.keys()].some((k) => k.startsWith('split.') || k.startsWith('adapter.') || k.startsWith('clip.'))) throw unsupported('a split file, an adapter or a vision part is not supported');
  if (values.has(`${architecture}.attention.sliding_window`)) throw unsupported('a sliding window is not supported');
  const fileType = values.get('general.file_type'), quantization = typeof fileType === 'number' ? FILE_TYPES[fileType] : undefined;
  if (!quantization) throw unsupported('the quantization is unknown');
  if (template === null || template === '') throw bad('there is no chat template');
  const tokens = values.get('tokenizer.ggml.tokens');
  if (typeof tokens !== 'object' || !('length' in tokens) || tokens.length < 1) throw bad('there is no vocabulary');

  const alignment = integer('general.alignment', 32);
  if (alignment % 8 !== 0 || alignment > 2 ** 16) throw bad('the alignment is not usable');
  const pad = (n: number): number => Math.ceil(n / alignment) * alignment;
  const names = new Set<string>(), tensorBytes: Record<string, number> = {}, matrices = new Map<string, number>();
  let end = 0, padded = 0;
  for (let i = 0; i < tensors; i++) {
    const name = r.text(MAX_KEY, 'a tensor name');
    if (name === '' || names.has(name)) throw bad('a tensor name is empty or there twice');
    names.add(name);
    const dims = r.u32();
    if (dims < 1 || dims > 4) throw bad('a tensor has an impossible shape');
    const shape = Array.from({ length: dims }, () => r.count(2 ** 40, 'a tensor')), type = r.u32(), offset = r.count(Number.MAX_SAFE_INTEGER, 'an offset');
    const [label, block, bytes] = TENSOR_TYPES[type] ?? [];
    if (!label || !block || !bytes) throw unsupported(`tensor type ${type} is not supported`);
    const elements = shape.reduce((a, b) => a * b, 1), size = (elements / block) * bytes;
    if (elements < 1 || shape[0]! % block !== 0 || !Number.isSafeInteger(size)) throw bad('a tensor has an impossible shape');
    // No gap and no overlap, as upstream demands.
    if (offset !== padded) throw bad('the tensors do not lie one after the other');
    end = offset + size;
    padded = pad(end);
    if (!Number.isSafeInteger(padded)) throw bad('the tensors are too large');
    tensorBytes[label] = (tensorBytes[label] ?? 0) + size;
    // Norms and the like have one dimension and are never quantized.
    if (dims > 1) matrices.set(label, (matrices.get(label) ?? 0) + elements);
  }
  if (tensors === 0) throw bad('there are no tensors');
  // The file names its own type, so the tensors must agree.
  const main = mainType(quantization), most = [...matrices].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (most !== main || [...matrices.keys()].some((l) => bitsOf(l) < bitsOf(main))) throw bad(`it calls itself ${quantization}, and its tensors are something else`);
  const start = pad(r.at);
  if (r.size < start + end || r.size > start + padded) throw bad('the size of the file does not fit its tensors');

  const heads = integer(`${architecture}.attention.head_count`), kvHeads = integer(`${architecture}.attention.head_count_kv`, heads), layers = integer(`${architecture}.block_count`);
  const width = Math.floor(integer(`${architecture}.embedding_length`) / heads);
  const kvBytesPerToken = layers * kvHeads * (integer(`${architecture}.attention.key_length`, width) + integer(`${architecture}.attention.value_length`, width)) * 2; // both as F16
  if (!Number.isSafeInteger(kvBytesPerToken) || kvBytesPerToken < 1) throw bad('the size of the cache cannot be computed');
  return Object.freeze({
    architecture, quantization, tensorBytes: Object.freeze(tensorBytes), weightsBytes: r.size - start, contextTokens: integer(`${architecture}.context_length`), vocabulary: tokens.length,
    chatTemplateDigest: sha256(template), tokenizerDigest: digestJson(tokenizer), kvBytesPerToken,
  });
}
