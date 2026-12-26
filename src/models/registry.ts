// Model candidates as metadata. No file here is a model, and nothing here can
// fetch one. Every fact says where it came from, or that nobody knows.
import { readFileSync } from 'node:fs';
import { digestJson, GIT_SHA, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';

/**
 * `published`: the publisher says so. That is a lead, not evidence.
 * `verified`: checked here against the bytes, by someone who can be named.
 */
export type Fact<T> =
  | { readonly status: 'published'; readonly value: T; readonly source: string }
  | { readonly status: 'verified'; readonly value: T; readonly source: string; readonly verifiedBy: string }
  | { readonly status: 'unknown'; readonly reason: string };

export const ROLES = ['code', 'structured-tools', 'visual-reasoning', 'long-context', 'spatial-math', 'embedding', 'reranking', 'hosted-comparison'] as const;
export type Role = (typeof ROLES)[number];
/** Models that make media or geometry. Recorded as metadata only: no role asks for one, and routing refuses them all. */
export const GENERATOR_KINDS = ['image', 'video', '3d', 'upscaler', 'audio', 'speech'] as const;
export const CANDIDATE_KINDS = ['chat', 'embedding', 'reranker', ...GENERATOR_KINDS] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];
export const isGenerator = (kind: CandidateKind): boolean => (GENERATOR_KINDS as readonly string[]).includes(kind);
export const DATA_CLASSES = ['synthetic', 'public', 'private'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
export type Modality = 'text' | 'image' | 'video' | 'audio';
export type Platform = 'cuda' | 'metal' | 'cpu';

export interface FileFact { readonly name: string; readonly bytes: number; readonly sha256: string }
export interface License {
  readonly name: string;
  /** Digest of the license text itself, or null when it was not read. */
  readonly textSha256: string | null;
  /** Who read the text and its obligations, or null. */
  readonly reviewedBy: string | null;
}

export interface Build {
  readonly id: string;
  /** A conversion or quantization is a new work with its own maker, files and license. */
  readonly origin: 'original' | 'conversion';
  readonly madeBy: string;
  readonly repository: string;
  readonly revision: Fact<string>;
  readonly format: 'safetensors' | 'gguf' | 'mlx';
  readonly quantization: string;
  readonly bitsPerWeight: Fact<number>;
  readonly files: Fact<readonly FileFact[]>;
  readonly license: Fact<License>;
  readonly tokenizerSha256: Fact<string>;
  readonly chatTemplateSha256: Fact<string>;
  /** The image or audio preprocessor. Null for a text-only model. */
  readonly processorSha256: Fact<string> | null;
  /** Memory for the weights, cache and buffers at the full `contextTokens` below. */
  readonly memoryBytes: Fact<number>;
  /** Input each runtime can really feed this build, which can be less than the model accepts. */
  readonly runtimes: Fact<readonly { readonly name: string; readonly platform: Platform; readonly modalities: readonly Modality[] }[]>;
}

export interface Candidate {
  readonly id: string;
  readonly publisher: string;
  readonly status: 'current' | 'historical';
  readonly kind: CandidateKind;
  readonly architecture: Fact<'dense' | 'moe'>;
  /** Everything that must be stored. This decides memory. */
  readonly totalParameters: Fact<number>;
  /** What one token passes through. This affects speed and never memory. */
  readonly activeParameters: Fact<number>;
  readonly contextTokens: Fact<number>;
  readonly modalities: Fact<readonly Modality[]>;
  readonly toolCallParser: Fact<string>;
  readonly processorSha256: Fact<string> | null;
  /** Decided per task by a person. Empty means that nothing is allowed. */
  readonly permittedUses: readonly { readonly role: Role; readonly data: DataClass; readonly decidedBy: string }[];
  readonly admission: { readonly status: 'pending' | 'approved'; readonly generation: string | null };
  readonly builds: readonly Build[];
}

export const REGISTRY_SCHEMA = 'sceno.model.candidate-registry/v1';

export interface Registry {
  readonly schema: typeof REGISTRY_SCHEMA;
  /** A `real` registry routes nothing while the product cannot admit a checkpoint. */
  readonly kind: 'real' | 'synthetic';
  readonly sources: readonly { readonly id: string; readonly url: string; readonly readOn: string; readonly sha256: string }[];
  readonly roles: Readonly<Record<Role, readonly string[]>>;
  readonly candidates: readonly Candidate[];
}

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const list = (items: unknown, maxItems: number) => ({ type: 'array', maxItems, items });
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$' };
const text = { type: 'string', minLength: 1, maxLength: 500 };
const sha = { type: 'string', pattern: HEX64.source };
const count = { type: 'integer', minimum: 1 };
const nullable = (schema: unknown) => ({ anyOf: [{ type: 'null' }, schema] });
const fact = (value: unknown) => ({ oneOf: [
  closed({ status: { const: 'published' }, value, source: id }),
  closed({ status: { const: 'verified' }, value, source: id, verifiedBy: id }),
  closed({ status: { const: 'unknown' }, reason: text }),
] });
const modalities = { ...list({ enum: ['text', 'image', 'video', 'audio'] }, 4), minItems: 1, uniqueItems: true };

export const REGISTRY_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: REGISTRY_SCHEMA,
  ...closed({
    schema: { const: REGISTRY_SCHEMA },
    kind: { enum: ['real', 'synthetic'] },
    sources: list(closed({ id, url: { type: 'string', pattern: '^https://[^\\s]{1,300}$' }, readOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, sha256: sha }), 200),
    roles: closed(Object.fromEntries(ROLES.map((r) => [r, { ...list(id, 32), uniqueItems: true }]))),
    candidates: list(closed({
      id, publisher: id, status: { enum: ['current', 'historical'] }, kind: { enum: [...CANDIDATE_KINDS] },
      architecture: fact({ enum: ['dense', 'moe'] }), totalParameters: fact(count), activeParameters: fact(count), contextTokens: fact(count), modalities: fact(modalities),
      toolCallParser: fact(text), processorSha256: nullable(fact(sha)),
      permittedUses: list(closed({ role: { enum: [...ROLES] }, data: { enum: [...DATA_CLASSES] }, decidedBy: id }), 64),
      admission: closed({ status: { enum: ['pending', 'approved'] }, generation: nullable(id) }),
      builds: list(closed({
        id, origin: { enum: ['original', 'conversion'] }, madeBy: id, repository: { type: 'string', pattern: '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' }, revision: fact({ type: 'string', pattern: GIT_SHA.source }),
        format: { enum: ['safetensors', 'gguf', 'mlx'] }, quantization: id, bitsPerWeight: fact({ type: 'number', exclusiveMinimum: 0, maximum: 64 }),
        files: fact({ ...list(closed({ name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$' }, bytes: count, sha256: sha }), 500), minItems: 1 }),
        license: fact(closed({ name: id, textSha256: nullable(sha), reviewedBy: nullable(id) })),
        tokenizerSha256: fact(sha), chatTemplateSha256: fact(sha), processorSha256: nullable(fact(sha)), memoryBytes: fact(count),
        runtimes: fact(list(closed({ name: id, platform: { enum: ['cuda', 'metal', 'cpu'] }, modalities }), 16)),
      }), 32),
    }), 64),
  }),
};

export const valueOf = <T>(f: Fact<T>): T | null => (f.status === 'unknown' ? null : f.value);
/** Weights only, from every stored parameter. Real use needs more. */
export const weightBytes = (totalParameters: number, bitsPerWeight: number): number => Math.ceil((totalParameters * bitsPerWeight) / 8);

/** Every way a registry contradicts itself. The schema has already passed. */
function contradictions(registry: Registry): string[] {
  const out: string[] = [];
  const sources = new Set(registry.sources.map((s) => s.id));
  if (sources.size !== registry.sources.length) out.push('a source id is used twice');
  const candidates = new Set(registry.candidates.map((c) => c.id));
  if (candidates.size !== registry.candidates.length) out.push('a candidate id is used twice');
  for (const role of ROLES) for (const c of registry.roles[role]) if (!candidates.has(c)) out.push(`${role} names ${c}, which is not in the registry`);
  // Otherwise the facts of a real model could be marked as made up, and be routed.
  if (registry.kind === 'synthetic') for (const s of registry.sources) if (!new URL(s.url).hostname.endsWith('.invalid')) out.push(`source ${s.id} is a real address, and the registry says that it is made up`);
  const buildIds = new Set<string>();
  const cited = (where: string, holder: object): void => {
    for (const [key, f] of Object.entries(holder)) if (f !== null && typeof f === 'object' && 'source' in f && !sources.has(String(f.source))) out.push(`${where}.${key} cites an unlisted source`);
  };
  for (const c of registry.candidates) {
    cited(c.id, c);
    const total = valueOf(c.totalParameters);
    const active = valueOf(c.activeParameters);
    if (total !== null && active !== null) {
      if (active > total) out.push(`${c.id} uses more parameters than it has`);
      if (valueOf(c.architecture) === 'dense' && active !== total) out.push(`${c.id} is dense, so it uses every parameter`);
    }
    if ((c.admission.status === 'approved') !== (c.admission.generation !== null)) out.push(`${c.id} needs a generation exactly when it is approved`);
    if (c.processorSha256 === null && valueOf(c.modalities)?.some((m) => m !== 'text')) out.push(`${c.id} takes more than text, so it has a processor`);
    if (isGenerator(c.kind) && c.admission.status !== 'pending') out.push(`${c.id} cannot be approved: no evaluation for a ${c.kind} model exists yet`);
    else if (registry.kind === 'real' && c.admission.status !== 'pending') out.push(`${c.id} cannot be approved: the product has no way to admit a checkpoint`);
    for (const b of c.builds) {
      cited(`${c.id}/${b.id}`, b);
      if (buildIds.has(b.id)) out.push(`build ${b.id} is listed twice`);
      buildIds.add(b.id);
      const files = valueOf(b.files) ?? [];
      if (new Set(files.map((f) => f.name)).size !== files.length) out.push(`${b.id} lists a file twice`);
      const runtimes = valueOf(b.runtimes) ?? [];
      if (new Set(runtimes.map((x) => `${x.name} ${x.platform}`)).size !== runtimes.length) out.push(`${b.id} lists a runtime twice`);
      const bits = valueOf(b.bitsPerWeight);
      // A tenth of slack, because a conversion can leave out parts and bits are rounded.
      if (files.length && total !== null && bits !== null && files.reduce((sum, f) => sum + f.bytes, 0) < 0.9 * weightBytes(total, bits)) out.push(`${b.id} has files too small for its parameters`);
      if (b.origin === 'original' && b.madeBy !== c.publisher) out.push(`${b.id} is not an original of ${c.publisher}`);
      if ((b.processorSha256 === null) !== (c.processorSha256 === null)) out.push(`${b.id} and ${c.id} disagree on having a processor`);
    }
  }
  return out;
}

export interface SealedRegistry { readonly registry: Registry; readonly digest: string }

const sealed = new WeakSet<object>();
/** Whether this came from `sealRegistry`. It is frozen, so it is still what was checked. */
export const isSealed = (r: SealedRegistry): boolean => sealed.has(r);
const freeze = <T>(value: T): T => { if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };

export function sealRegistry(given: unknown): SealedRegistry {
  const { valid, errors } = validate(REGISTRY_JSON_SCHEMA, given);
  if (!valid) throw new Refusal('INVALID_REGISTRY', errors.slice(0, 20).map((e) => `${e.path || '/'} ${e.message}`));
  const registry = structuredClone(given) as Registry;
  const problems = contradictions(registry);
  if (problems.length) throw new Refusal('INVALID_REGISTRY', problems);
  const out = freeze({ registry, digest: digestJson(registry) });
  sealed.add(out);
  return out;
}

/** What a result was measured on: this exact candidate entry with this exact build. */
export const buildDigest = (candidate: Candidate, build: Build): string => {
  const { builds: _builds, permittedUses: _uses, admission: _admission, ...facts } = candidate;
  return digestJson({ candidate: facts, build });
};

/** The candidates this repository really follows. */
export const loadRegistry = (): SealedRegistry => sealRegistry(JSON.parse(readFileSync(new URL('../../contracts/model-candidate/registry.json', import.meta.url), 'utf8')));
