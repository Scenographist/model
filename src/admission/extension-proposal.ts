import { closed, HEX64, recordDigest } from '../policy/index.ts';
import { ADMISSION_PURPOSES, UNSUPPORTED_KINDS } from './contracts.ts';
import type { UnsupportedKind } from './contracts.ts';

/**
 * A description of admission kinds this repository would like the product to
 * add. The namespace is not a product schema, so product validators refuse it,
 * and nothing in this repository accepts it as authority.
 */
export const PROPOSAL_SCHEMA = 'sceno.model.proposal/admission-extension/v0';

export const PROPOSED_OPERATIONS = ['cite', 'index', 'evaluate-with', 'load', 'convert', 'execute', 'tokenize'] as const;
export type ProposedOperation = (typeof PROPOSED_OPERATIONS)[number];

/** What a decision would have to bind for each kind, and the operations it could ever name. */
export const PROPOSED_KINDS: Readonly<Record<UnsupportedKind, { readonly bindings: readonly string[]; readonly operations: readonly ProposedOperation[] }>> = Object.freeze({
  'research-claim': { bindings: ['source', 'claim', 'rights-record'], operations: ['cite', 'index'] },
  'dataset-split': { bindings: ['members', 'split-manifest', 'rights-record', 'overlap-report'], operations: ['evaluate-with'] },
  checkpoint: { bindings: ['weights', 'config', 'tokenizer', 'license-record'], operations: ['load', 'convert'] },
  'conversion-lineage': { bindings: ['input-checkpoint', 'converter', 'arguments', 'output-checkpoint'], operations: ['load'] },
  'runtime-binary': { bindings: ['binary', 'source-revision', 'build-record', 'license-record'], operations: ['execute'] },
  tokenizer: { bindings: ['vocabulary', 'config', 'license-record'], operations: ['tokenize'] },
});

export interface ExtensionProposal {
  readonly schema: typeof PROPOSAL_SCHEMA;
  readonly status: 'proposed';
  /** Always false. A document that says otherwise is not a proposal. */
  readonly authorizes: false;
  readonly kind: UnsupportedKind;
  /** Exact digests for every binding of the kind. */
  readonly artifacts: Readonly<Record<string, string>>;
  readonly operations: readonly ProposedOperation[];
  readonly purposes: readonly ('retrieval' | 'evaluation' | 'repair-guidance')[];
  readonly withdrawal: { readonly invalidatesDescendants: true; readonly epoch: 'product-revocation-epoch' };
  readonly compatibility: { readonly extends: 'sceno.intelligence.admission/v1'; readonly requires: 'new-schema-version'; readonly v1ReaderBehaviour: 'refuse' };
}

export type ProposalProblem = 'shape' | 'schema' | 'claims-authority' | 'kind' | 'bindings' | 'operations' | 'purposes' | 'withdrawal' | 'compatibility';

const distinctFrom = (v: unknown, allowed: readonly string[]): boolean => Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && v.every((x) => allowed.includes(x as string));

/** Lists what is wrong with a proposal. An empty list means well formed. It does not mean allowed. */
export function proposalProblems(doc: unknown): ProposalProblem[] {
  if (!closed(doc, ['schema', 'status', 'authorizes', 'kind', 'artifacts', 'operations', 'purposes', 'withdrawal', 'compatibility'])) return ['shape'];
  const out: ProposalProblem[] = [];
  if (doc['schema'] !== PROPOSAL_SCHEMA) out.push('schema');
  if (doc['authorizes'] !== false || doc['status'] !== 'proposed') out.push('claims-authority');
  const kind = UNSUPPORTED_KINDS.find((k) => k === doc['kind']);
  if (!kind) return [...out, 'kind'];
  const spec = PROPOSED_KINDS[kind];
  const artifacts = doc['artifacts'];
  if (!closed(artifacts, spec.bindings) || !Object.values(artifacts).every((d) => typeof d === 'string' && HEX64.test(d))) out.push('bindings');
  if (!distinctFrom(doc['operations'], spec.operations)) out.push('operations');
  if (!distinctFrom(doc['purposes'], ADMISSION_PURPOSES.filter((p) => p !== 'training'))) out.push('purposes');
  if (recordDigest(doc['withdrawal']) !== recordDigest({ invalidatesDescendants: true, epoch: 'product-revocation-epoch' })) out.push('withdrawal');
  if (recordDigest(doc['compatibility']) !== recordDigest({ extends: 'sceno.intelligence.admission/v1', requires: 'new-schema-version', v1ReaderBehaviour: 'refuse' })) out.push('compatibility');
  return out;
}
