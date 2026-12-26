// The machine-readable half of the handbook, in files that stay small. A manifest
// names each file with its digest and its operations, and `readShards` puts the
// index together again, so that nothing is lost or left out on the way.
import { digestJson, sha256 } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, type JsonObject, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { HandbookIndex, IndexedOperation } from './handbook.ts';

export const MANIFEST_SCHEMA = 'sceno.model.cloudflare.handbook-manifest/v1';
export const SHARD_SCHEMA = 'sceno.model.cloudflare.handbook-shard/v1';
/** Half of what the repository allows for one tracked file (`scripts/check-tracked.ts`). A larger part is split, and never cut. */
export const MAX_SHARD_BYTES = 262_144;
/** The only names that the generator makes in this folder. */
export const SHARD_FILE = /^operations\/[a-z][a-zA-Z0-9-]*\.(v1\.json|md)$/;

export interface Shard { readonly file: string; readonly bytes: number; readonly sha256: string; readonly operations: readonly string[] }
export interface Manifest extends Omit<HandbookIndex, 'operations' | 'schema'> {
  readonly schema: typeof MANIFEST_SCHEMA;
  /** Of everything else in the manifest. It finds a damaged one. Whoever writes a new one can write a new digest, and only `--check` finds that. */
  readonly digest: string;
  readonly maxShardBytes: number;
  readonly operationCount: number;
  /** The output schemas without what the operation answers. `{"$data":true}` stands where that belongs. */
  readonly envelopes: Readonly<Record<string, Schema>>;
  readonly shards: readonly Shard[];
}
const HOLE = Object.freeze({ $data: true });

interface Packed { readonly envelope: string; readonly template: Schema; readonly data: Schema }
/** Every answer of #62 has the same frame. Only `data` differs, so the frame is kept once. */
export function pack(output: Schema): Packed {
  const branches = output['oneOf'] as readonly Schema[], dataOf = (b: Schema): Schema | undefined => (b['properties'] as JsonObject | undefined)?.['data'] as Schema | undefined;
  const ok = branches.find((b) => ((b['properties'] as JsonObject)['status'] as JsonObject)['const'] === 'ok'), data = ok && dataOf(ok);
  if (!data) throw new Refusal('INVALID_CATALOG', 'an output schema has no answer');
  const same = digestJson(data);
  const template = { ...output, oneOf: branches.map((b) => (dataOf(b) && digestJson(dataOf(b)) === same ? { ...b, properties: { ...(b['properties'] as JsonObject), data: HOLE } } : b)) } as Schema;
  return { envelope: digestJson(template), template, data };
}
export function unpack(template: Schema, data: Schema): Schema {
  return { ...template, oneOf: (template['oneOf'] as readonly Schema[]).map((b) => { const p = b['properties'] as JsonObject; return canonicalJson(p['data'] ?? null) === canonicalJson(HOLE) ? { ...b, properties: { ...p, data } } : b; }) } as Schema;
}

/** Consecutive parts that each fit. One item that does not fit alone is an error, not a cut. */
export function split<T>(items: readonly T[], sizeOf: (items: readonly T[]) => number, limit = MAX_SHARD_BYTES): T[][] {
  const parts: T[][] = [];
  for (const item of items) {
    const last = parts.at(-1);
    if (last && sizeOf([...last, item]) <= limit) { last.push(item); continue; }
    if (sizeOf([item]) > limit) throw new Refusal('SHARD_TOO_LARGE', 'one operation alone is larger than a file may be');
    parts.push([item]);
  }
  return parts;
}
export const bytesOf = (s: string): number => Buffer.byteLength(s);
export const domainOf = (o: Pick<IndexedOperation, 'tool'>): string => o.tool.split('.')[0]!;
export const partName = (domain: string, n: number, end: string): string => `operations/${domain}${n ? `-${n + 1}` : ''}.${end}`;
/** By the first word of the tool, so that a change of one issue touches the files of its own tools. */
export function domains(operations: readonly IndexedOperation[]): ReadonlyMap<string, readonly IndexedOperation[]> {
  const out = new Map<string, IndexedOperation[]>();
  for (const o of operations) { const d = domainOf(o); out.set(d, [...(out.get(d) ?? []), o]); }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const lines = (head: Readonly<Record<string, unknown>>, name: string, items: readonly unknown[]): string =>
  `{\n${[...Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${canonicalJson(v)}`), `  ${JSON.stringify(name)}: [\n${items.map((o) => `    ${canonicalJson(o)}`).join(',\n')}\n  ]`].join(',\n')}\n}\n`;

export function shardIndex(index: HandbookIndex, pages: Readonly<Record<string, string>>, pageOperations: Readonly<Record<string, readonly string[]>>, limit = MAX_SHARD_BYTES): Readonly<Record<string, string>> {
  const envelopes = new Map<string, Schema>(), files: Record<string, string> = {}, shards: Shard[] = [];
  const add = (file: string, content: string, operations: readonly string[]): void => { files[file] = content; shards.push({ file, bytes: bytesOf(content), sha256: sha256(content), operations }); };
  for (const [domain, own] of domains(index.operations)) {
    const packed = own.map((o) => { const { envelope, template, data } = pack(o.outputSchema), { outputSchema: _, ...rest } = o; envelopes.set(envelope, template); return { ...rest, output: { envelope, data } }; });
    const textOf = (part: readonly unknown[]): string => lines({ schema: SHARD_SCHEMA, domain }, 'operations', part);
    split(packed, (p) => bytesOf(textOf(p)), limit).forEach((part, n) => add(partName(domain, n, 'v1.json'), textOf(part), part.map((o) => o.operation)));
  }
  for (const [file, content] of Object.entries(pages)) add(file, content, pageOperations[file]!);
  shards.sort((a, b) => (a.file < b.file ? -1 : 1));
  const { operations, schema: _schema, ...rest } = index;
  const manifest: Omit<Manifest, 'shards' | 'digest'> = { schema: MANIFEST_SCHEMA, ...rest, maxShardBytes: limit, operationCount: operations.length, envelopes: Object.fromEntries([...envelopes].sort(([a], [b]) => (a < b ? -1 : 1))) };
  files['manifest.v1.json'] = lines({ digest: digestJson({ ...manifest, shards }), ...manifest }, 'shards', shards);
  if (bytesOf(files['manifest.v1.json']) > limit) throw new Refusal('SHARD_TOO_LARGE', 'the manifest is larger than a file may be');
  return files;
}

export function readManifest(text: string): Manifest {
  let m: unknown;
  try { m = JSON.parse(text); } catch { throw new Refusal('INVALID_HANDBOOK', 'the manifest cannot be read'); }
  const shards = isPlainObject(m) ? m['shards'] : null;
  if (!isPlainObject(m) || m['schema'] !== MANIFEST_SCHEMA || !Array.isArray(shards) || !isPlainObject(m['envelopes']) || !shards.every((s) => isPlainObject(s) && typeof s['file'] === 'string' && SHARD_FILE.test(s['file']) && Array.isArray(s['operations']))) throw new Refusal('INVALID_HANDBOOK', 'this is not a manifest of the handbook');
  const { digest, ...body } = m;
  if (digest !== digestJson(body)) throw new Refusal('INVALID_HANDBOOK', 'the manifest is damaged');
  return m as unknown as Manifest;
}
/** The whole index, with full schemas. Refuses a file that is missing, changed or does not hold what the manifest says. */
export function readShards(read: (file: string) => string | null, schema: HandbookIndex['schema']): HandbookIndex {
  const bad = (file: string): Refusal => new Refusal('INVALID_HANDBOOK', `${file} is not what the manifest says`);
  const { shards, envelopes, operationCount, maxShardBytes, schema: _s, digest: _d, ...rest } = readManifest(read('manifest.v1.json') ?? '');
  for (const [name, template] of Object.entries(envelopes)) if (digestJson(template) !== name) throw bad('a frame of the answers');
  const operations = shards.flatMap(({ file, bytes, sha256: digest, operations: ids }): IndexedOperation[] => {
    const text = read(file);
    if (text === null || sha256(text) !== digest || bytesOf(text) !== bytes || bytes > maxShardBytes) throw bad(file);
    if (!file.endsWith('.json')) return [];
    const { operations: own } = JSON.parse(text) as { operations: (Omit<IndexedOperation, 'outputSchema'> & { output: { envelope: string; data: Schema } })[] };
    if (canonicalJson(own.map((o) => o.operation)) !== canonicalJson(ids)) throw bad(file);
    return own.map(({ output, ...o }) => {
      const template = Object.hasOwn(envelopes, output.envelope) ? envelopes[output.envelope]! : null;
      if (!template) throw bad(file);
      return { ...o, outputSchema: unpack(template, output.data) } as IndexedOperation;
    });
  }).sort((a, b) => (a.operation < b.operation ? -1 : 1));
  // The page for people has to describe the same operations, each once.
  const described = shards.filter((s) => s.file.endsWith('.md')).flatMap((s) => s.operations).sort();
  if (canonicalJson(described) !== canonicalJson(operations.map((o) => o.operation).sort())) throw bad('the set of pages');
  if (operations.length !== operationCount || new Set(operations.map((o) => o.operation)).size !== operationCount) throw bad('the index');
  return { schema, ...rest, operations };
}
