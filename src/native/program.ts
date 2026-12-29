// The operations of `sceno-native` over the native channel. docs/native/interface.md
// says what the numbered sections of each one mean.
import { createHash } from 'node:crypto';
import { type Dtype, type Request, type SchemaRef } from './protocol.ts';
import { tensor, type Tensor } from './frame.ts';
import { type Ask, NativeWorker, type Reply, type WorkerSpec } from './worker.ts';

const DTYPE = { text: 'u8', bytes: 'u8', f64: 'f64', f32: 'f32', u32: 'u32', u64: 'u64' } as const satisfies Record<string, Dtype>;
export type SectionKind = keyof typeof DTYPE;
export interface Section { readonly tag: number; readonly kind: SectionKind; readonly data: ArrayBufferView }
export const text = (tag: number, s: string): Section => ({ tag, kind: 'text', data: new TextEncoder().encode(s) });

/** Number of each operation, as the program lists it. */
export const OPERATIONS = ['native.describe', 'mesh.digest', 'mesh.topology', 'mesh.solid', 'scene.ask', 'boxes.ask', 'layout.solve', 'layout.confirm', 'glb.read', 'buffer.keep', 'buffer.drop', 'buffer.withdraw'] as const;
export type OperationName = (typeof OPERATIONS)[number];

export const sectionTensor = (s: Section): Tensor => {
  const dtype = DTYPE[s.kind], size = 'BYTES_PER_ELEMENT' in s.data ? s.data.BYTES_PER_ELEMENT as number : 1;
  return tensor(`${s.kind === 'text' || s.kind === 'bytes' ? s.kind : 'data'}_${s.tag}`, dtype, [s.data.byteLength / size], s.data);
};
/** What came back, by number of the section. */
export function sectionsOf(tensors: readonly Tensor[]): Map<number, { readonly kind: SectionKind; readonly bytes: Buffer }> {
  return new Map(tensors.map((t) => {
    const [form, tag] = t.name.split('_'), kind = (form === 'data' ? t.dtype : form) as SectionKind;
    if (!(kind in DTYPE) || DTYPE[kind] !== t.dtype || !/^[1-9]\d*$/.test(tag ?? '')) throw new Error(`${t.name} is no section`);
    return [Number(tag), { kind, bytes: Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength) }];
  }));
}

/**
 * The memory of one request stays for the next one, up to 64 MB. Otherwise a mesh of 100,000 faces spends a sixth of its time on
 * asking the system for pages again. Only glibc reads this; elsewhere it does nothing.
 */
const KEEP = { GLIBC_TUNABLES: 'glibc.malloc.trim_threshold=67108864:glibc.malloc.mmap_threshold=67108864' };
export const nativeSpec = (command: string, cwd: string, operations: readonly OperationName[] = OPERATIONS): WorkerSpec => ({
  command, args: [], cwd, env: KEEP, runtime: { name: 'sceno-native', version: '0.1.0' }, evidence: ['computed'], capabilities: operations.map((name) => ({ name, version: 1 })),
});

const ref = (schemaId: string): SchemaRef => ({ schemaId, schemaSha256: createHash('sha256').update(schemaId).digest('hex') });
/** An answer, or a refusal with its code in section 1 and a sentence in section 2. */
export interface Answer { readonly what: 0 | 1; readonly steps: number; readonly sections: ReadonlyMap<number, { readonly kind: SectionKind; readonly bytes: Buffer }> }
export interface Call { readonly op: OperationName; readonly sections: readonly Section[]; readonly steps?: number }
export const callAsk = (c: Call, budget: Partial<Request['budget']> = {}): Ask => ({
  caller: { accountId: 'local', projectId: null }, scene: null, capability: { name: c.op, version: 1 }, profile: { id: 'none', revision: '1', sha256: '0'.repeat(64) },
  budget: { maxWallMs: 120_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 29, ...budget }, input: { ...ref('sceno-native.steps'), text: JSON.stringify({ steps: c.steps ?? 0 }) }, output: ref('sceno-native.steps'), tensors: c.sections.map(sectionTensor),
});
export function answerOf({ response: r, tensors }: Reply): Answer {
  if (r.status === 'completed') return { what: 0, steps: (JSON.parse(r.output!.text) as { steps: number }).steps, sections: sectionsOf(tensors) };
  const said = (s: string) => ({ kind: 'text' as const, bytes: Buffer.from(s) });
  return { what: 1, steps: 0, sections: new Map([[1, said(r.error!.code)], [2, said(r.error!.message)]]) };
}
/** Starts the program, asks everything in order, and ends it. For tests and measurements; the service keeps a process in `route.ts`. */
export async function callNative(program: string, calls: readonly Call[], signal?: AbortSignal): Promise<Answer[]> {
  const worker = await NativeWorker.start(nativeSpec(program, '/')), out: Answer[] = [];
  try { for (const c of calls) out.push(answerOf(await worker.ask({ ...callAsk(c), ...(signal && { signal }) }))); } finally { await worker.close(); }
  return out;
}
