// The internal protocol between this control plane and the Python, Rust and GPU
// processes that compute for it. The contract and the shared vectors are files:
// ml/src/scenographist_ml/protocol and native/crates/sceno-protocol run the same
// ones. The external contract with the product, contracts/model-service, is a
// different document and does not change with this one.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sha256 } from '../core/digest.ts';
import { canonicalJson, validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { parseStrictJson } from '../runtime/strict-json.ts';

const file = (name: string): string => readFileSync(new URL(`../../contracts/native-compute/${name}`, import.meta.url), 'utf8');
export const protocolText = (): string => file('protocol.v1.json');
export const vectorsText = (): string => file('vectors.v1.json');

export type Kind = 'request' | 'response' | 'cancel' | 'ready';
export type Dtype = 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'u64' | 'i64' | 'f16' | 'f32' | 'f64';
interface Contract {
  readonly protocol: string;
  readonly limits: { readonly controlBytes: number; readonly buffers: number; readonly payloadBytes: number; readonly jsonDepth: number };
  readonly dtypes: Readonly<Record<Dtype, number>>;
  readonly schemas: Readonly<Record<Kind, unknown>>;
}
const contract = JSON.parse(protocolText()) as Contract;
export const PROTOCOL = 'scenographist.native-compute/v1';
export const LIMITS = contract.limits;
export const DTYPES = contract.dtypes;

export interface BufferInfo {
  readonly name: string; readonly dtype: Dtype; readonly shape: readonly number[]; readonly strides: readonly number[];
  readonly byteOrder: 'little'; readonly offset: number; readonly byteLength: number; readonly sha256: string;
}
export interface Capability { readonly name: string; readonly version: number }
export interface Device { readonly kind: 'cpu' | 'software-gpu' | 'gpu'; readonly name: string }
export interface SchemaRef { readonly schemaId: string; readonly schemaSha256: string }
export interface Request {
  readonly protocol: typeof PROTOCOL; readonly kind: 'request'; readonly requestId: string; readonly cancellationId: string;
  readonly caller: { readonly accountId: string; readonly projectId: string | null };
  readonly scene: { readonly sceneId: string; readonly baseRevision: number; readonly snapshotSha256: string } | null;
  readonly capability: Capability;
  readonly profile: { readonly id: string; readonly revision: string; readonly sha256: string };
  readonly budget: { readonly maxWallMs: number; readonly maxMemoryBytes: number; readonly maxOutputBytes: number };
  readonly input: SchemaRef & { readonly text: string };
  readonly output: SchemaRef;
  readonly buffers: readonly BufferInfo[];
}
export interface Response {
  readonly protocol: typeof PROTOCOL; readonly kind: 'response'; readonly requestId: string; readonly requestSha256: string;
  readonly status: 'completed' | 'refused' | 'cancelled' | 'failed';
  readonly output: (SchemaRef & { readonly text: string }) | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly buffers: readonly BufferInfo[];
  readonly usage: { readonly wallMs: number; readonly peakMemoryBytes: number | null };
  readonly evidence: {
    /** `fixture`: a script answered. `computed`: an algorithm ran, no model. */
    readonly kind: 'fixture' | 'computed' | 'model';
    readonly runtime: { readonly name: string; readonly version: string }; readonly build: string;
    readonly device: Device; readonly profileSha256: string;
  };
}
export interface Cancel { readonly protocol: typeof PROTOCOL; readonly kind: 'cancel'; readonly cancellationId: string }
export interface Ready {
  readonly protocol: typeof PROTOCOL; readonly kind: 'ready'; readonly runtime: { readonly name: string; readonly version: string }; readonly build: string;
  readonly capabilities: readonly Capability[];
  readonly devices: readonly (Device & { readonly available: boolean; readonly reason: string | null })[];
  readonly maxPayloadBytes: number;
}
export type Control = Request | Response | Cancel | Ready;

const wellFormed = (v: unknown): boolean => {
  if (typeof v === 'string') return v.isWellFormed();
  if (Array.isArray(v)) return v.every(wellFormed);
  return v === null || typeof v !== 'object' || Object.entries(v).every(([k, x]) => k.isWellFormed() && wellFormed(x));
};

/** Canonical JSON that all three languages can write: no half of a surrogate pair. */
export function canonical(value: unknown): string {
  if (!wellFormed(value)) throw new Refusal('MALFORMED_JSON', 'a text holds half of a surrogate pair');
  return canonicalJson(value);
}
/** Strict JSON in, value out. Repeated keys, large numbers, depth and lone surrogates are refused. */
export function parseJson(text: string): unknown {
  const value = parseStrictJson(text, { maxDepth: LIMITS.jsonDepth });
  if (!wellFormed(value)) throw new Refusal('MALFORMED_JSON', 'a text holds half of a surrogate pair');
  return value;
}

export function checkControl(kind: Kind, value: unknown): Control {
  const { valid, errors } = validate(contract.schemas[kind], value);
  if (!valid) throw new Refusal('CONTRACT_VIOLATION', errors.slice(0, 5).map((e) => `${e.path || '/'} fails ${e.keyword}`));
  if (kind === 'ready' && (value as Ready).devices.some((d) => d.available !== (d.reason === null))) throw new Refusal('CONTRACT_VIOLATION', 'a device gives a reason exactly when it is not available');
  return value as Control;
}
export function readControl(kind: Kind, bytes: Uint8Array): Control {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Refusal('MALFORMED_JSON', 'not UTF-8'); }
  const value = parseJson(text);
  if (canonicalJson(value) !== text) throw new Refusal('NOT_CANONICAL', 'the document is not in its one canonical form');
  return checkControl(kind, value);
}

export const ALIGN = 64;
export const padded = (n: number): number => Math.ceil(n / ALIGN) * ALIGN;

/** Row-major strides in bytes, and the size. Null when it is larger than a payload may be. */
export function layout(dtype: Dtype, shape: readonly number[]): { strides: number[]; byteLength: number } | null {
  const strides: number[] = [];
  let step = DTYPES[dtype];
  for (let i = shape.length - 1; i >= 0; i--) {
    strides.unshift(step);
    step *= shape[i] as number;
    if (step > 2 ** 40) return null;
  }
  return { strides, byteLength: step };
}
/** Whether the descriptors describe exactly this payload: no gap, no overlap, no repeated name. */
export function checkBuffers(buffers: readonly BufferInfo[], payloadBytes: number): void {
  const bad = (why: string): never => { throw new Refusal('BUFFER_MISMATCH', why); };
  if (new Set(buffers.map((b) => b.name)).size !== buffers.length) bad('a buffer name is repeated');
  let at = 0;
  for (const b of buffers) {
    const fit = layout(b.dtype, b.shape);
    if (!fit || fit.byteLength !== b.byteLength || fit.strides.length !== b.strides.length || fit.strides.some((s, i) => s !== b.strides[i])) bad(`${b.name}: shape, strides and length disagree`);
    if (b.offset !== at) bad(`${b.name}: wrong offset`);
    at += padded(b.byteLength);
  }
  if (at !== payloadBytes) bad('the payload has another size');
}

/** Whether an answer belongs to this request and says one thing. */
export function responseProblem(r: Response, request: Request, requestSha256: string): string | null {
  if (r.requestId !== request.requestId || r.requestSha256 !== requestSha256) return 'RESPONSE_FOR_ANOTHER_REQUEST';
  if ((r.status === 'completed') !== (r.output !== null) || (r.status === 'completed') !== (r.error === null)) return 'STATUS_MISMATCH';
  if (r.status !== 'completed' && r.buffers.length) return 'STATUS_MISMATCH';
  if (r.evidence.profileSha256 !== request.profile.sha256) return 'PROFILE_MISMATCH';
  if (r.output && (r.output.schemaId !== request.output.schemaId || r.output.schemaSha256 !== request.output.schemaSha256)) return 'OUTPUT_SCHEMA_MISMATCH';
  if (outputBytes(r) > request.budget.maxOutputBytes) return 'OUTPUT_TOO_LARGE';
  return null;
}
export const outputBytes = (r: Response): number => Buffer.byteLength(r.output?.text ?? '') + r.buffers.reduce((n, b) => n + b.byteLength, 0);

export { sha256 };
export const digestBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const mac = (key: Uint8Array, header: Uint8Array, control: Uint8Array): Buffer => createHmac('sha256', key).update(header.subarray(0, 32)).update(control).digest();
export const sameMac = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);
