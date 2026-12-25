// A digest of deployed source, computed without running, storing or showing it.
import { sha256 } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';

export interface SourceSummary {
  /** Over the kind, name digest and content digest of every module, in a fixed order. */
  readonly digest: string;
  readonly bytes: number;
  readonly modules: readonly { readonly kind: string; readonly count: number; readonly bytes: number }[];
}

const KINDS: Readonly<Record<string, string>> = {
  'application/javascript+module': 'esm', 'application/javascript': 'script', 'text/javascript': 'script', 'text/javascript+module': 'esm', 'application/wasm': 'wasm',
  'application/source-map': 'source-map', 'application/json': 'json', 'text/plain': 'text', 'text/x-python': 'python', 'application/octet-stream': 'data',
};
export const MAX_SOURCE_BYTES = 1_048_576;
const MAX_PARTS = 1_000;
const kindOf = (type: string): string => { const t = type.split(';')[0]!.trim().toLowerCase(); return Object.hasOwn(KINDS, t) ? KINDS[t]! : 'other'; };
const malformed = (): Refusal => new Refusal('MALFORMED_SOURCE', 'the source could not be separated into modules');

interface Part { readonly name: string; readonly kind: string; readonly body: Uint8Array }

function split(body: Buffer, boundary: string): Part[] {
  const mark = Buffer.from(`--${boundary}`);
  const parts: Part[] = [];
  let at = body.indexOf(mark);
  // Only an empty line may come before the first boundary.
  if (at < 0 || body.subarray(0, at).toString('latin1').trim() !== '') throw malformed();
  for (;;) {
    at += mark.length;
    if (body.subarray(at, at + 2).toString('latin1') === '--') break;
    if (body.subarray(at, at + 2).toString('latin1') !== '\r\n') throw malformed();
    const headEnd = body.indexOf('\r\n\r\n', at);
    // A boundary inside a module only counts at the start of a line.
    const end = headEnd < 0 ? -1 : body.indexOf(Buffer.concat([Buffer.from('\r\n'), mark]), headEnd + 2);
    if (headEnd < 0 || end < 0 || headEnd - at > 4_096 || parts.length >= MAX_PARTS) throw malformed();
    const head = body.subarray(at + 2, headEnd).toString('utf8');
    const name = /^content-disposition:\s*form-data;[^\r\n]*?\bname="([^"\r\n]*)"/im.exec(head)?.[1];
    if (name === undefined || parts.some((p) => p.name === name)) throw malformed();
    parts.push({ name, kind: kindOf(/^content-type:\s*([^\r\n]+)/im.exec(head)?.[1] ?? ''), body: body.subarray(headEnd + 4, Math.max(headEnd + 4, end)) });
    at = end + 2;
  }
  return parts;
}

/** `content` is what the transport passes on: the content type and the bytes. */
export function summarizeSource(content: unknown): SourceSummary {
  if (!isPlainObject(content) || typeof content['contentType'] !== 'string' || !((content['body'] as unknown) instanceof Uint8Array)) throw malformed();
  const type = content['contentType'];
  const body = Buffer.from(content['body'] as unknown as Uint8Array);
  if (body.byteLength > MAX_SOURCE_BYTES) throw new Refusal('SOURCE_TOO_LARGE', 'the source is larger than the limit');
  const boundary = /^multipart\/form-data;.*\bboundary="?([A-Za-z0-9'()+_,./:=? -]{1,70})"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && !boundary) throw malformed();
  // An error page is not the code of a Worker.
  if (!boundary && !['esm', 'script'].includes(kindOf(type))) throw malformed();
  const parts = boundary ? split(body, boundary) : [{ name: '', kind: kindOf(type), body }];
  if (!parts.length) throw malformed();
  // Sorted, so that neither the order of the parts nor the random boundary matters.
  const identity = parts.map((p) => [p.kind, sha256(p.name), sha256(p.body)]).sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1));
  const kinds = new Map<string, { kind: string; count: number; bytes: number }>();
  for (const p of parts) {
    const k = kinds.get(p.kind) ?? { kind: p.kind, count: 0, bytes: 0 };
    kinds.set(p.kind, { kind: p.kind, count: k.count + 1, bytes: k.bytes + p.body.byteLength });
  }
  return { digest: sha256(canonicalJson(identity)), bytes: parts.reduce((n, p) => n + p.body.byteLength, 0), modules: [...kinds.values()].sort((a, b) => (a.kind < b.kind ? -1 : 1)) };
}
