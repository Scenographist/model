import { deepFreeze } from '../policy/index.ts';

/** The nine domains of the product's roles document. */
export type Domain = 'geometry' | 'cad' | 'rendering' | 'gpu' | 'physics' | 'audio' | 'interop' | 'frontend' | 'security';
export type Tool = 'read_repo' | 'search_repo' | 'read_receipt' | 'run_tests' | 'propose_patch';

export interface TeamFunction {
  readonly id: string;
  readonly kind: 'oversight' | 'research' | 'engineering' | 'evidence';
  /** Product domains whose measured role may carry this function out. Empty: it never writes. */
  readonly writes: readonly Domain[];
  /** Domains that must review its patches, besides the role's own reviewers. */
  readonly reviewedBy: readonly Domain[];
  /** The most this function may use. A role's own tools can only narrow it. */
  readonly tools: readonly Tool[];
  /** Who has the last word on its output. */
  readonly decidedBy: 'human' | 'independent-reviewer' | 'supervisor';
  readonly expertise: string;
  /** A bounded configuration of a shared model, or `none` for plain code. */
  readonly modelClass: 'none' | 'shared-text' | 'shared-text-image';
  readonly inputs: readonly string[];
  readonly context: 'pinned-commit' | 'admitted-research' | 'receipts' | 'patch-and-base';
  readonly output: string;
  readonly environment: 'no-execution' | 'strict-sandbox';
  readonly dependsOn: readonly string[];
  readonly metric: string;
}

const READ: readonly Tool[] = ['read_repo', 'search_repo', 'read_receipt'];
const WRITE: readonly Tool[] = [...READ, 'run_tests', 'propose_patch'];

const engineer = (id: string, writes: readonly Domain[], reviewedBy: readonly Domain[], expertise: string, more: Partial<TeamFunction> = {}): TeamFunction => ({
  id, kind: 'engineering', writes, reviewedBy, tools: WRITE, decidedBy: 'independent-reviewer', expertise, modelClass: 'shared-text',
  inputs: ['subtask', 'owned paths', 'cited context'], context: 'pinned-commit', output: 'candidate patch and regression test', environment: 'strict-sandbox',
  dependsOn: ['architect', 'repository-intelligence'], metric: 'verified patches over independent trials', ...more,
});
const reader = (id: string, kind: 'oversight' | 'research' | 'evidence', expertise: string, more: Partial<TeamFunction>): TeamFunction => ({
  id, kind, writes: [], reviewedBy: [], tools: READ, decidedBy: 'human', expertise, modelClass: 'shared-text', inputs: ['task'], context: 'pinned-commit',
  output: 'cited note', environment: 'no-execution', dependsOn: [], metric: 'supported statements over all statements', ...more,
});

/**
 * The 18 responsibilities of the programme. A function is a label and a limit:
 * it holds no permission that the product role behind it does not also hold.
 */
export const FUNCTIONS: readonly TeamFunction[] = deepFreeze([
  reader('orchestrator', 'oversight', 'triage and task order', { modelClass: 'none', decidedBy: 'supervisor', output: 'team plan', metric: 'plans accepted without a conflict' }),
  reader('architect', 'oversight', 'interfaces and path ownership', { output: 'decomposition and interface owners', dependsOn: ['orchestrator'], metric: 'subtasks that did not need a second split' }),
  reader('repository-intelligence', 'research', 'code and history at the pinned commit', { output: 'cited code context', dependsOn: ['orchestrator'], metric: 'citations that resolve at the commit' }),
  reader('spatial-design-research', 'research', 'spatial design literature', { modelClass: 'shared-text-image', context: 'admitted-research', output: 'cited design context', dependsOn: ['orchestrator'], metric: 'citations that resolve in the admitted source' }),
  engineer('scene-graph', ['geometry'], [], 'scene structure, transforms and identity'),
  engineer('geometry', ['geometry'], [], 'units, bounds, meshes and tolerance'),
  engineer('viewport', ['frontend'], ['rendering'], 'interactive view and camera'),
  engineer('offline-rendering', ['rendering'], ['gpu'], 'offline image synthesis'),
  engineer('cad-bim', ['cad'], ['interop'], 'solids, parts and building exchange'),
  engineer('simulation', ['physics'], [], 'motion, collision and numerical stability'),
  engineer('lighting-acoustics', ['rendering', 'audio'], [], 'light and room sound, one domain for each subtask'),
  engineer('cue-reasoning', ['audio'], ['frontend'], 'cue timing and order'),
  reader('sensor-contracts', 'evidence', 'sensor data formats and calibration', { reviewedBy: ['security', 'physics'], output: 'contract proposal, without access to a device', metric: 'contract fields with a stated unit and source' }),
  reader('asset-rights', 'evidence', 'licence and provenance records', { context: 'admitted-research', output: 'evidence for a person who decides', metric: 'assets with a complete record' }),
  reader('testing', 'evidence', 'withheld references and negative controls', { modelClass: 'none', tools: [...READ, 'run_tests'], context: 'receipts', output: 'test receipts', environment: 'strict-sandbox', decidedBy: 'independent-reviewer', metric: 'negative controls detected' }),
  reader('independent-review', 'oversight', 'replay and challenge of a patch', { context: 'patch-and-base', tools: [...READ, 'run_tests'], environment: 'strict-sandbox', output: 'verdict bound to patch and base', decidedBy: 'independent-reviewer', dependsOn: ['testing'], metric: 'defects found before a person did' }),
  reader('infrastructure-security', 'oversight', 'trust boundaries, isolation and dependencies', { reviewedBy: ['security'], output: 'findings', metric: 'confirmed findings over reported findings' }),
  reader('documentation', 'evidence', 'evidence records', { modelClass: 'none', context: 'receipts', output: 'redacted packet', dependsOn: ['independent-review'], metric: 'claims with a receipt' }),
]);

const BY_ID = new Map(FUNCTIONS.map((f) => [f.id, f]));
export const functionOf = (id: string): TeamFunction | undefined => BY_ID.get(id);
