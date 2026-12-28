// Opens the files of an approved model, and nothing else (#219). Permission is
// asked first: without it no file is opened. Every file is then hashed through
// an open descriptor, which is also what the runtime is given, so that a path
// that changes afterwards changes nothing.
import { createHash } from 'node:crypto';
import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { Refusal } from '../core/refusal.ts';
import { parseStrictJson } from '../runtime/strict-json.ts';
import { type ArtifactFile, type Denial, filesDigest } from './native-grant.ts';

export interface OpenArtifact extends ArtifactFile { readonly fd: number; /** Where it was opened. For a sandbox that cannot take descriptors. */ readonly location: string }
export interface Artifacts {
  readonly files: readonly OpenArtifact[];
  /** False once any file was written to, replaced in place or had its rights changed. */
  unchanged(): boolean;
  close(): void;
}

/** Formats that hold or can hold a program. Loading one can run it. */
const EXECUTABLE = /\.(?:py|pyc|pyd|so(?:\.\d+)*|dylib|dll|exe|sh|bin|pt|pth|ckpt|pkl|pickle|joblib|npy|npz|h5|keras|mlmodelc?|onnx|zip|tar|gz|whl|js|mjs|cjs|node|wasm)$/i;
/** Settings that make a loader import code from the model's own folder, or a module the model names. */
const CODE_KEYS = ['auto_map', 'model_file', 'trust_remote_code', 'custom_pipelines', 'chat_template_type', 'tool_parser_type', 'custom_generate'];
const ACCEPTED: Readonly<Record<ArtifactFile['role'], RegExp>> = {
  weights: /\.(?:gguf|safetensors)$/, config: /\.json$/, tokenizer: /\.(?:json|model|txt)$/, template: /\.(?:jinja|json)$/,
};
const MAX_CONFIG_BYTES = 4 * 1024 ** 2, MAX_TOKENIZER_BYTES = 64 * 1024 ** 2, MAX_HEADER_BYTES = 64 * 1024 ** 2;
const DTYPE_BITS: Readonly<Record<string, number>> = { BOOL: 8, U8: 8, I8: 8, F8_E4M3: 8, F8_E5M2: 8, I16: 16, U16: 16, F16: 16, BF16: 16, I32: 32, U32: 32, F32: 32, I64: 64, U64: 64, F64: 64 };

function readAt(fd: number, length: number, position: number): Buffer {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, out, done, length - done, position + done);
    if (n === 0) return out.subarray(0, done);
    done += n;
  }
  return out;
}

const same = (a: BigIntStats, b: BigIntStats): boolean => a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function hash(fd: number, signal: AbortSignal | undefined): Promise<string> {
  const digest = createHash('sha256'), chunk = Buffer.allocUnsafe(8 * 1024 ** 2);
  for (let at = 0; ;) {
    signal?.throwIfAborted();
    const n = readSync(fd, chunk, 0, chunk.length, at);
    if (n === 0) return digest.digest('hex');
    digest.update(chunk.subarray(0, n));
    at += n;
    await new Promise<void>((r) => setImmediate(r)); // a large file must not stop the deadline
  }
}

export interface Tensor { readonly name: string; readonly dtype: string; readonly shape: readonly number[] }
/** Checks that a safetensors file is exactly a header and the tensors it names, and returns those. */
export function checkSafetensors(read: (length: number, position: number) => Buffer, size: number): readonly Tensor[] {
  const bad = (why: string): Refusal => new Refusal('UNTRUSTED_FORMAT', `safetensors: ${why}`);
  const first = read(8, 0);
  if (first.length < 8) throw bad('too short');
  const length = first.readBigUInt64LE();
  if (length < 2n || length > BigInt(MAX_HEADER_BYTES) || Number(length) + 8 > size) throw bad('header length');
  let header: unknown;
  // Not the strict parser: it refuses the large offsets that are normal here.
  try { header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read(Number(length), 8))); } catch { throw bad('header'); }
  if (header === null || typeof header !== 'object' || Array.isArray(header)) throw bad('header');
  const spans: [number, number][] = [], tensors: Tensor[] = [];
  for (const [name, t] of Object.entries(header as Record<string, unknown>)) {
    if (name === '__metadata__') continue;
    const { dtype, shape, data_offsets: at } = (t ?? {}) as { dtype?: unknown; shape?: unknown; data_offsets?: unknown };
    const natural = (v: unknown): v is number[] => Array.isArray(v) && v.every((n) => Number.isSafeInteger(n) && (n as number) >= 0);
    if (typeof dtype !== 'string' || !Object.hasOwn(DTYPE_BITS, dtype) || !natural(shape) || !natural(at) || at.length !== 2) throw bad('tensor');
    const bytes = shape.reduce((a, b) => a * b, 1) * DTYPE_BITS[dtype]! / 8;
    if (at[1]! - at[0]! !== bytes) throw bad('tensor size');
    spans.push([at[0]!, at[1]!]);
    tensors.push({ name, dtype, shape });
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let end = 0;
  for (const [from, to] of spans) { if (from !== end) throw bad('a gap or an overlap'); end = to; }
  if (end !== size - 8 - Number(length)) throw bad('bytes that no tensor names');
  return tensors;
}
/** The tensors of an open safetensors file. */
export const tensorsOf = (file: Pick<OpenArtifact, 'fd' | 'bytes'>): readonly Tensor[] => checkSafetensors((length, at) => readAt(file.fd, length, at), file.bytes);

function namesCode(value: unknown, deep: boolean): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (!Array.isArray(value) && CODE_KEYS.some((k) => Object.hasOwn(value, k))) return true;
  return deep && Object.values(value).some((v) => namesCode(v, true));
}

function checkContent(file: ArtifactFile, fd: number): void {
  const head = readAt(fd, 4, 0);
  if (file.path.endsWith('.gguf')) {
    if (head.toString('latin1') !== 'GGUF') throw new Refusal('UNTRUSTED_FORMAT', `${file.path} is not a GGUF file`);
  } else if (file.path.endsWith('.safetensors')) checkSafetensors((length, at) => readAt(fd, length, at), file.bytes);
  else {
    const config = file.role === 'config' || file.role === 'template';
    if (file.bytes > (config ? MAX_CONFIG_BYTES : MAX_TOKENIZER_BYTES)) throw new Refusal('UNTRUSTED_FORMAT', `${file.path} is too large`);
    if (!file.path.endsWith('.json')) return;
    let value: unknown;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(readAt(fd, file.bytes, 0));
      value = config ? parseStrictJson(text) : JSON.parse(text);
    } catch { throw new Refusal('UNTRUSTED_FORMAT', `${file.path} is not JSON`); }
    // A vocabulary may hold any word as a key, so only its top level is a setting.
    if (namesCode(value, config || /config/.test(file.path))) throw new Refusal('REMOTE_CODE', `${file.path} asks for code from the model's folder`);
  }
}

export interface OpenOptions { readonly signal?: AbortSignal }

/** `authorize` is asked before anything is opened and once more after hashing, which can take minutes. */
export async function openArtifacts(directory: string, files: readonly ArtifactFile[], authorize: () => readonly Denial[], { signal }: OpenOptions = {}): Promise<Artifacts> {
  const permitted = (): void => {
    const denials = authorize();
    if (denials[0]) throw new Refusal(denials[0].code, denials.map((d) => `${d.code}: ${d.reason}`));
  };
  permitted();
  if (!files.length) throw new Refusal('ARTIFACT_MISSING', 'the grant names no files');
  for (const f of files) {
    if (EXECUTABLE.test(f.path)) throw new Refusal('EXECUTABLE_FORMAT', `${f.path} can hold a program`);
    if (!ACCEPTED[f.role].test(f.path)) throw new Refusal('UNTRUSTED_FORMAT', `${f.path} is not a format for ${f.role}`);
  }
  const open: { file: OpenArtifact; stat: BigIntStats }[] = [];
  const close = (): void => { for (const { file } of open.splice(0)) closeSync(file.fd); };
  try {
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal('ARTIFACT_MISSING', 'the model folder is missing or is a link');
    // Loaders search the folder. A file nobody approved must not be there, even unused.
    for (const name of readdirSync(directory)) {
      if (files.some((f) => f.path === name)) continue;
      throw EXECUTABLE.test(name) ? new Refusal('EXECUTABLE_FORMAT', 'the model folder holds a file that can be a program') : new Refusal('ARTIFACT_UNEXPECTED', 'the model folder holds a file that is not in the grant');
    }
    for (const f of files) {
      signal?.throwIfAborted();
      const location = join(directory, f.path);
      let fd: number;
      try { fd = openSync(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw new Refusal('ARTIFACT_MISSING', `${f.path} is missing, a link or not readable`); }
      const stat = fstatSync(fd, { bigint: true });
      open.push({ file: Object.freeze({ path: f.path, role: f.role, bytes: f.bytes, sha256: f.sha256, fd, location }), stat });
      if (!stat.isFile()) throw new Refusal('ARTIFACT_MISMATCH', `${f.path} is not a regular file`);
      if (stat.mode & 0o022n) throw new Refusal('ARTIFACT_MISMATCH', `others can write to ${f.path}`);
      if (stat.size !== BigInt(f.bytes)) throw new Refusal('ARTIFACT_MISMATCH', `${f.path} has another size`);
      if (await hash(fd, signal) !== f.sha256) throw new Refusal('ARTIFACT_MISMATCH', `${f.path} is not the approved file`);
      checkContent(f, fd);
    }
    const unchanged = (): boolean => open.length === files.length && open.every(({ file, stat }) => same(stat, fstatSync(file.fd, { bigint: true })));
    if (!unchanged()) throw new Refusal('ARTIFACT_MISMATCH', 'a file changed while it was read');
    permitted();
    return { files: open.map((o) => o.file), unchanged, close };
  } catch (error) {
    close();
    throw error;
  }
}

/** The digest of the files with one role, by the rule that the grant uses. */
export const roleDigest = (files: readonly ArtifactFile[], role: ArtifactFile['role']): string => filesDigest(files.filter((f) => f.role === role));
