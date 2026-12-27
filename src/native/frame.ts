// Frames of the internal protocol: a 64-byte header, one canonical JSON document
// and the dense buffers it describes. Layout: docs/native-migration/protocol.md.
import { Refusal } from '../core/refusal.ts';
import { ALIGN, type BufferInfo, canonical, checkBuffers, checkControl, type Control, digestBytes, type Dtype, DTYPES, type Kind, layout, LIMITS, mac, padded, readControl, sameMac } from './protocol.ts';

export const HEADER_BYTES = 64;
export const KEY_BYTES = 32;
const TYPES: readonly Kind[] = ['request', 'response', 'cancel', 'ready'];

/** A dense array, row-major and little-endian. */
export interface Tensor { readonly name: string; readonly dtype: Dtype; readonly shape: readonly number[]; readonly data: Uint8Array }
export interface Frame { readonly kind: Kind; readonly control: Control; readonly controlSha256: string; readonly tensors: readonly Tensor[] }

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const VIEWS = {
  u8: Uint8Array, i8: Int8Array, u16: Uint16Array, i16: Int16Array, u32: Uint32Array, i32: Int32Array, u64: BigUint64Array, i64: BigInt64Array, f32: Float32Array, f64: Float64Array,
} as const;
type View<D extends keyof typeof VIEWS> = InstanceType<(typeof VIEWS)[D]>;

export function tensor(name: string, dtype: Dtype, shape: readonly number[], source: ArrayBufferView): Tensor {
  if (!littleEndian) throw new Refusal('UNSUPPORTED_HOST', 'this machine is not little-endian');
  if ('BYTES_PER_ELEMENT' in source && source.BYTES_PER_ELEMENT !== 1 && source.BYTES_PER_ELEMENT !== DTYPES[dtype]) throw new Refusal('BUFFER_MISMATCH', `${name}: the array has another element size`);
  const data = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  if (layout(dtype, shape)?.byteLength !== data.length) throw new Refusal('BUFFER_MISMATCH', `${name}: the shape does not fit the data`);
  return { name, dtype, shape, data };
}
/** The elements as a typed array. It shares memory with the tensor, whose data is aligned. There is no array type for f16. */
export function elements<D extends keyof typeof VIEWS>(t: Tensor, dtype: D): View<D> {
  if (t.dtype !== dtype) throw new Refusal('BUFFER_MISMATCH', `${t.name} holds ${t.dtype}, not ${dtype}`);
  return new VIEWS[dtype](t.data.buffer as ArrayBuffer, t.data.byteOffset, t.data.byteLength / DTYPES[dtype]) as View<D>;
}

export function describe(tensors: readonly Tensor[]): BufferInfo[] {
  let offset = 0;
  return tensors.map((t) => {
    const fit = layout(t.dtype, t.shape);
    if (!fit || fit.byteLength !== t.data.length) throw new Refusal('BUFFER_MISMATCH', `${t.name}: the shape does not fit the data`);
    const info: BufferInfo = { name: t.name, dtype: t.dtype, shape: [...t.shape], strides: fit.strides, byteOrder: 'little', offset, byteLength: fit.byteLength, sha256: digestBytes(t.data) };
    offset += padded(fit.byteLength);
    return info;
  });
}

const ZEROS = Buffer.alloc(ALIGN);
const zeros = (n: number): Buffer => ZEROS.subarray(0, padded(n) - n);

/** The parts to write, in order. Buffers are not copied; do not change them until they are written. */
export function encodeFrame(control: Control, tensors: readonly Tensor[], key: Uint8Array, sequence: number): { parts: Uint8Array[]; controlSha256: string } {
  checkControl(control.kind, control);
  const infos = 'buffers' in control ? control.buffers : [];
  if (infos.length !== tensors.length) throw new Refusal('BUFFER_MISMATCH', 'the document describes another number of buffers');
  const payload = tensors.reduce((n, t) => n + padded(t.data.length), 0);
  checkBuffers(infos, payload);
  const bytes = Buffer.from(canonical(control), 'utf8');
  if (bytes.length > LIMITS.controlBytes || payload > LIMITS.payloadBytes) throw new Refusal('FRAME_TOO_LARGE', 'the frame is over the limit');
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('SNC1', 0, 'latin1');
  header[4] = TYPES.indexOf(control.kind) + 1;
  header.writeUInt16LE(1, 6);
  header.writeUInt32LE(bytes.length, 8);
  header.writeUInt32LE(tensors.length, 12);
  header.writeBigUInt64LE(BigInt(payload), 16);
  header.writeBigUInt64LE(BigInt(sequence), 24);
  mac(key, header, bytes).copy(header, 32);
  const parts: Uint8Array[] = [header, bytes, zeros(bytes.length)];
  for (const t of tensors) parts.push(t.data, zeros(t.data.length));
  return { parts: parts.filter((p) => p.length), controlSha256: digestBytes(bytes) };
}

/**
 * Takes bytes as they arrive and gives whole, checked frames. Every length is
 * checked before memory is taken for it. After an error the channel is finished.
 */
export class FrameReader {
  readonly #key: Uint8Array;
  readonly #maxPayload: number;
  readonly #check: (kind: Kind, control: Control) => void;
  #sequence = 0;
  #want: Uint8Array = Buffer.alloc(HEADER_BYTES);
  #have = 0;
  #header: Buffer | null = null;
  #control: { kind: Kind; value: Control; infos: readonly BufferInfo[]; sha256: string } | null = null;
  #failed = false;

  /** `check` sees each document before memory is taken for its buffers, and may throw. */
  constructor(key: Uint8Array, maxPayloadBytes = LIMITS.payloadBytes, check: (kind: Kind, control: Control) => void = () => undefined) {
    if (key.length !== KEY_BYTES) throw new Refusal('BAD_KEY', `a key has ${KEY_BYTES} bytes`);
    this.#key = key;
    this.#maxPayload = maxPayloadBytes;
    this.#check = check;
  }

  push(chunk: Uint8Array): Frame[] {
    if (this.#failed) throw new Refusal('CHANNEL_CLOSED', 'an earlier frame was broken');
    const frames: Frame[] = [];
    try {
      for (let at = 0; ;) {
        const n = Math.min(chunk.length - at, this.#want.length - this.#have);
        this.#want.set(chunk.subarray(at, at + n), this.#have);
        at += n;
        this.#have += n;
        if (this.#have < this.#want.length) return frames;
        const frame = this.#step(this.#want);
        if (frame) frames.push(frame);
        if (at === chunk.length && this.#want.length) return frames;
      }
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }
  /** Call at the end of the input. */
  end(): void {
    if (!this.#failed && (this.#have || this.#header)) throw new Refusal('TRUNCATED_FRAME', 'the input ended inside a frame');
  }

  #next(size: number): void { this.#want = new Uint8Array(size); this.#have = 0; }

  #step(bytes: Uint8Array): Frame | null {
    if (!this.#header) {
      const h = Buffer.from(bytes);
      if (h.toString('latin1', 0, 4) !== 'SNC1') throw new Refusal('BAD_MAGIC', 'not a frame of this protocol');
      if (h.readUInt16LE(6) !== 1) throw new Refusal('UNSUPPORTED_VERSION', 'only version 1 is known');
      const control = h.readUInt32LE(8), payload = h.readBigUInt64LE(16);
      if (!TYPES[(h[4] as number) - 1] || h[5] !== 0 || control === 0 || payload % BigInt(ALIGN) !== 0n) throw new Refusal('BAD_FRAME', 'the header contradicts itself');
      if (control > LIMITS.controlBytes || h.readUInt32LE(12) > LIMITS.buffers || payload > BigInt(this.#maxPayload)) throw new Refusal('FRAME_TOO_LARGE', 'the frame is over the limit');
      this.#header = h;
      this.#next(padded(control));
      return null;
    }
    const h = this.#header;
    if (!this.#control) {
      const size = h.readUInt32LE(8), text = bytes.subarray(0, size);
      if (!sameMac(mac(this.#key, h, text), h.subarray(32))) throw new Refusal('MAC_MISMATCH', 'the frame was not made with this key');
      if (h.readBigUInt64LE(24) !== BigInt(this.#sequence + 1)) throw new Refusal('SEQUENCE_MISMATCH', 'a frame was repeated, lost or moved');
      if (bytes.subarray(size).some((b) => b !== 0)) throw new Refusal('BAD_FRAME', 'the padding is not zero');
      const kind = TYPES[(h[4] as number) - 1] as Kind, value = readControl(kind, text);
      const infos = 'buffers' in value ? value.buffers : [], payload = Number(h.readBigUInt64LE(16));
      if (infos.length !== h.readUInt32LE(12)) throw new Refusal('BUFFER_MISMATCH', 'the header counts another number of buffers');
      checkBuffers(infos, payload);
      this.#check(kind, value);
      this.#sequence += 1;
      this.#control = { kind, value, infos, sha256: digestBytes(text) };
      this.#next(payload);
      if (payload) return null;
      bytes = this.#want;
    }
    const { kind, value, infos, sha256 } = this.#control;
    const tensors = infos.map((b): Tensor => {
      const data = bytes.subarray(b.offset, b.offset + b.byteLength);
      if (bytes.subarray(b.offset + b.byteLength, b.offset + padded(b.byteLength)).some((x) => x !== 0)) throw new Refusal('BAD_FRAME', 'the padding is not zero');
      if (digestBytes(data) !== b.sha256) throw new Refusal('BUFFER_DIGEST_MISMATCH', `${b.name} is not what was described`);
      return { name: b.name, dtype: b.dtype, shape: b.shape, data };
    });
    this.#header = this.#control = null;
    this.#next(HEADER_BYTES);
    return { kind, control: value, controlSha256: sha256, tensors };
  }
}
