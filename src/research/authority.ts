// Connects the ports to the policy engine (#5) and the admission reader (#6). Only
// their shapes are declared here, so this side compiles and tests without them.
import type { AdmissionPort, Operation, PolicyPort } from './ports.ts';

interface EngineRequest {
  readonly principal: string; readonly project: string; readonly purpose: 'retrieval' | 'evaluation' | 'repair-guidance' | 'training' | 'inspection';
  readonly operation: 'source-read' | 'file-parse' | 'model-input' | 'asset-process'; readonly destination: 'host-local' | 'isolated-process';
  readonly assets: readonly string[]; readonly instructionOrigin: 'operator' | 'content';
}
export interface PolicyEngineLike {
  decide(request: EngineRequest): { readonly allow: boolean; readonly reason: string; readonly id?: string };
  recheck?(decision: { readonly id: string }): { readonly ok: boolean };
}

const STEP: Readonly<Partial<Record<Operation, Pick<EngineRequest, 'operation' | 'destination'>>>> = Object.freeze({
  read: { operation: 'source-read', destination: 'host-local' }, index: { operation: 'source-read', destination: 'host-local' },
  parse: { operation: 'file-parse', destination: 'isolated-process' }, decode: { operation: 'asset-process', destination: 'isolated-process' },
  // Whatever is retrieved may end up in front of a model, so the stricter rule applies.
  retrieve: { operation: 'model-input', destination: 'host-local' },
  // `export` is left out on purpose. It needs a named target and a person's approval of one exact request, and this port has neither.
});

/**
 * The engine goes by its own record of the asset. The class and origin in the port's
 * request are not passed on, because a caller may not describe its own asset.
 * `instructedBy` says who asked: text that was found in a document is `content`.
 */
export function policyFrom(engine: PolicyEngineLike, instructedBy: 'operator' | 'content'): PolicyPort {
  return { decide(r) {
    const step = Object.hasOwn(STEP, r.operation) ? STEP[r.operation] : undefined;
    if (!step) return { allow: false, reason: 'operation-not-connected' };
    const { allow, reason, id } = engine.decide({ principal: r.principal, project: r.project, purpose: r.purpose === 'reconciliation' ? 'inspection' : r.purpose, ...step, assets: [r.subject], instructionOrigin: instructedBy });
    return { allow, reason, ...(allow && id !== undefined && engine.recheck ? { still: () => engine.recheck!({ id }).ok } : {}) };
  } };
}

interface Scope { readonly project: string; readonly purpose: string; readonly testedSha: string; readonly consumer: string }
export interface KnowledgeReaderLike {
  epoch(): number;
  read(scope: Scope): unknown;
  check(request: Scope & { readonly subjectDigest: string }): { readonly granted: boolean; readonly epoch: number; readonly reason: string };
}
/** Research claims have no kind in admission/v1. The reader refuses them, and nothing here dresses them up as something else. */
export function admissionFrom(reader: KnowledgeReaderLike, scope: Omit<Scope, 'purpose'>): AdmissionPort {
  return {
    // The reader reports the last epoch it saw. Reading first makes it look again, so a revocation is noticed before any cached answer is used.
    epoch() { reader.read({ ...scope, purpose: 'retrieval' }); return reader.epoch(); },
    check({ subjectDigest, project, purpose }) { const { granted, epoch, reason } = reader.check({ ...scope, project, purpose, subjectDigest }); return { granted, epoch, reason }; },
  };
}
