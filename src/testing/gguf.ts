// Writes tiny GGUF files for tests of the reader. The tensors are zeros and far
// too small to be a model. No runtime is ever given one.
export type GgufValue = readonly ['u32' | 'u64' | 'i32' | 'f32' | 'bool' | 'str', string | number | boolean] | readonly ['strs' | 'u32s', readonly (string | number)[]] | readonly ['raw', number, Buffer];
export interface GgufTensor { readonly name: string; readonly shape: readonly number[]; readonly type: number; readonly offset?: number; readonly bytes: number }

const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export const u64 = (n: number | bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string): Buffer => { const b = Buffer.from(s); return Buffer.concat([u64(b.length), b]); };

function encode(v: GgufValue): Buffer {
  switch (v[0]) {
    case 'u32': return Buffer.concat([u32(4), u32(v[1] as number)]);
    case 'i32': { const b = Buffer.alloc(4); b.writeInt32LE(v[1] as number); return Buffer.concat([u32(5), b]); }
    case 'f32': { const b = Buffer.alloc(4); b.writeFloatLE(v[1] as number); return Buffer.concat([u32(6), b]); }
    case 'bool': return Buffer.concat([u32(7), Buffer.from([v[1] ? 1 : 0])]);
    case 'str': return Buffer.concat([u32(8), str(v[1] as string)]);
    case 'u64': return Buffer.concat([u32(10), u64(v[1] as number)]);
    case 'strs': return Buffer.concat([u32(9), u32(8), u64(v[1].length), ...(v[1] as string[]).map(str)]);
    case 'u32s': return Buffer.concat([u32(9), u32(4), u64(v[1].length), ...(v[1] as number[]).map(u32)]);
    case 'raw': return Buffer.concat([u32(v[1]), v[2]]);
  }
}

export const TEMPLATE = '{{ fixture template }}';
export const ENTRIES: Readonly<Record<string, GgufValue>> = {
  'general.architecture': ['str', 'llama'], 'general.type': ['str', 'model'], 'general.file_type': ['u32', 15], 'general.name': ['str', 'fixture'],
  'llama.context_length': ['u32', 4096], 'llama.embedding_length': ['u32', 256], 'llama.block_count': ['u32', 2], 'llama.attention.head_count': ['u32', 8], 'llama.attention.head_count_kv': ['u32', 2],
  'tokenizer.ggml.model': ['str', 'gpt2'], 'tokenizer.ggml.tokens': ['strs', ['a', 'b', 'é']], 'tokenizer.ggml.token_type': ['u32s', [1, 1, 1]], 'tokenizer.ggml.bos_token_id': ['u32', 0], 'tokenizer.ggml.add_bos_token': ['bool', true],
  'tokenizer.chat_template': ['str', TEMPLATE],
};
export const TENSORS: readonly GgufTensor[] = [{ name: 'token_embd.weight', shape: [256, 1], type: 12, bytes: 144 }, { name: 'output_norm.weight', shape: [8], type: 0, bytes: 32 }];

export interface GgufOptions {
  readonly version?: number;
  /** Null removes an entry. */
  readonly entries?: Readonly<Record<string, GgufValue | null>>;
  readonly twice?: string;
  readonly tensors?: readonly GgufTensor[];
  readonly counts?: { readonly tensors?: number | bigint; readonly entries?: number | bigint };
  readonly tail?: number;
}
export function gguf({ version = 3, entries = {}, twice, tensors = TENSORS, counts = {}, tail = 0 }: GgufOptions = {}): Buffer {
  const all = Object.entries({ ...ENTRIES, ...entries }).filter((e): e is [string, GgufValue] => e[1] !== null);
  if (twice) all.push([twice, ENTRIES[twice]!]);
  const pad = (n: number): number => Math.ceil(n / 32) * 32;
  let at = 0;
  const infos = tensors.map((t) => { const offset = t.offset ?? at; at = pad(offset + t.bytes); return Buffer.concat([str(t.name), u32(t.shape.length), ...t.shape.map(u64), u32(t.type), u64(offset)]); });
  const head = Buffer.concat([Buffer.from('GGUF'), u32(version), u64(counts.tensors ?? tensors.length), u64(counts.entries ?? all.length), ...all.flatMap(([k, v]) => [str(k), encode(v)]), ...infos]);
  return Buffer.concat([head, Buffer.alloc(pad(head.length) - head.length + at + tail)]);
}
