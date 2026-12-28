// Writes tiny safetensors files for tests. The tensors are zeros.
const BYTES: Readonly<Record<string, number>> = { U8: 1, F16: 2, BF16: 2, F32: 4, I32: 4, U32: 4 };
export type TensorSpec = readonly [name: string, dtype: string, shape: readonly number[]];

export function safetensors(tensors: readonly TensorSpec[]): Buffer {
  let at = 0;
  const entries = tensors.map(([name, dtype, shape]) => { const from = at; at += shape.reduce((a, b) => a * b, BYTES[dtype]!); return [name, { dtype, shape, data_offsets: [from, at] }]; });
  const head = Buffer.from(JSON.stringify(Object.fromEntries(entries))), length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(head.length));
  return Buffer.concat([length, head, Buffer.alloc(at)]);
}
