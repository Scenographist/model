// A small llama-shaped GGUF file whose weights are random numbers. It was
// trained on nothing and holds nobody's work, so it shows that a runtime loads,
// answers and stops, and nothing about any model. The bytes are always the same.

export const RANDOM_GGUF = Object.freeze({ name: 'random.gguf', bytes: 5_625_248, sha256: 'f512366808f0b4291982fbe8fd72aed3d54dc37fd9246e4f4de5b41bc926596f', contextTokens: 2048 });
const WIDTH = 256, HEADS = 8, LAYERS = 4, INNER = 512;
/** Every byte, and every printable character by itself, so that the tokens of a text can be worked out by hand. */
const BYTES = 3, CHARACTERS = BYTES + 256;
const TOKENS = ['<unk>', '<s>', '</s>', ...Array.from({ length: 256 }, (_, i) => `<0x${i.toString(16).toUpperCase().padStart(2, '0')}>`), '▁', ...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))];

export const RANDOM_TEMPLATE = "{% for m in messages %}{{ m['role'] }}: {{ m['content'] }}\n{% endfor %}assistant: ";
/** What the server must count for one user message of plain text, with the token that starts a text. */
export const randomPromptTokens = (prompt: string): number => 1 + Buffer.byteLength(`user: ${prompt}\nassistant: `);
export const randomTokensOf = (text: string): number[] => [...text].flatMap((c) => (c === ' ' ? [CHARACTERS] : c > ' ' && c <= '~' ? [CHARACTERS + c.charCodeAt(0) - 32] : [...Buffer.from(c)].map((b) => BYTES + b)));

const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, f32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }, text = (s: string): Buffer => { const b = Buffer.from(s); return Buffer.concat([u64(b.length), b]); };
/** Value types of the format: u32 4, i32 5, f32 6, bool 7, text 8, list 9. */
const int = (n: number): Buffer => Buffer.concat([u32(4), u32(n)]), words = (s: string): Buffer => Buffer.concat([u32(8), text(s)]), yes = (v: boolean): Buffer => Buffer.concat([u32(7), Buffer.from([v ? 1 : 0])]);
const list = (type: number, items: readonly Buffer[]): Buffer => Buffer.concat([u32(9), u32(type), u64(items.length), ...items]);
const padded = (b: Buffer): Buffer => Buffer.concat([b, Buffer.alloc((32 - (b.length % 32)) % 32)]);
/** The nearest 16-bit number. */
function half(v: number): number {
  const a = Math.abs(v), sign = v < 0 ? 0x8000 : 0;
  if (a < 2 ** -14) return sign | Math.round(a * 2 ** 24);
  const e = Math.floor(Math.log2(a));
  return sign | (((e + 15) << 10) + Math.round((a / 2 ** e - 1) * 1024));
}

export function randomGguf(seed = 1): Buffer {
  let x = Math.imul(seed, 0x9e3779b1) >>> 0 || 1;
  const next = (): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return (x + 0.5) / 2 ** 32; };
  const normal = (): number => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
  type Tensor = readonly [shape: readonly number[], type: number, data: Buffer];
  const matrix = (...shape: number[]): Tensor => { const n = shape.reduce((a, b) => a * b, 1), b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeUInt16LE(half(normal() * 0.05), i * 2); return [shape, 1, b]; };
  const ones = (): Tensor => [[WIDTH], 0, Buffer.concat(Array.from({ length: WIDTH }, () => f32(1)))];

  const entries: Record<string, Buffer> = {
    'general.architecture': words('llama'), 'general.name': words('random numbers, no model'), 'general.file_type': int(1), 'llama.context_length': int(RANDOM_GGUF.contextTokens), 'llama.embedding_length': int(WIDTH), 'llama.block_count': int(LAYERS),
    'llama.feed_forward_length': int(INNER), 'llama.attention.head_count': int(HEADS), 'llama.attention.head_count_kv': int(HEADS), 'llama.rope.dimension_count': int(WIDTH / HEADS), 'llama.attention.layer_norm_rms_epsilon': Buffer.concat([u32(6), f32(1e-5)]), 'llama.vocab_size': int(TOKENS.length),
    'tokenizer.ggml.model': words('llama'), 'tokenizer.ggml.tokens': list(8, TOKENS.map(text)), 'tokenizer.ggml.scores': list(6, TOKENS.map(() => f32(0))),
    // Unknown, control, byte and normal.
    'tokenizer.ggml.token_type': list(5, TOKENS.map((_, i) => u32(i === 0 ? 2 : i < BYTES ? 3 : i < CHARACTERS ? 6 : 1))),
    'tokenizer.ggml.bos_token_id': int(1), 'tokenizer.ggml.eos_token_id': int(2), 'tokenizer.ggml.unknown_token_id': int(0), 'tokenizer.ggml.add_bos_token': yes(true), 'tokenizer.ggml.add_space_prefix': yes(false),
    'tokenizer.chat_template': words(RANDOM_TEMPLATE),
  };
  const tensors: (readonly [string, Tensor])[] = [['token_embd.weight', matrix(WIDTH, TOKENS.length)], ['output_norm.weight', ones()], ['output.weight', matrix(WIDTH, TOKENS.length)]];
  for (let i = 0; i < LAYERS; i++) {
    const add = (name: string, t: Tensor): void => { tensors.push([`blk.${i}.${name}.weight`, t]); };
    add('attn_norm', ones());
    for (const k of ['attn_q', 'attn_k', 'attn_v', 'attn_output']) add(k, matrix(WIDTH, WIDTH));
    add('ffn_norm', ones()); add('ffn_gate', matrix(WIDTH, INNER)); add('ffn_up', matrix(WIDTH, INNER)); add('ffn_down', matrix(INNER, WIDTH));
  }
  let at = 0;
  const names: Buffer[] = [], data: Buffer[] = [];
  for (const [name, [shape, type, bytes]] of tensors) { names.push(text(name), u32(shape.length), ...shape.map(u64), u32(type), u64(at)); const p = padded(bytes); data.push(p); at += p.length; }
  const head = [Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(Object.keys(entries).length), ...Object.entries(entries).flatMap(([k, v]) => [text(k), v]), ...names];
  return Buffer.concat([padded(Buffer.concat(head)), ...data]);
}
