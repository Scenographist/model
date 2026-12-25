// What the catalogue of #73 shows for a development release.
import { digestJson, sha256 } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { type Evidence, type Fragment, FRAGMENT_SCHEMA, object, oneOf, operation, type OperationSpec, pair, REF, request, type ResourceKind, type ScopeValue } from '../../architecture/catalog/index.ts';
import { handle, KINDS, type Operation } from '../planner/index.ts';
import { PHASES } from './release.ts';

const READ_ON = '2026-12-24';
const PROPOSED: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 96', readOn: READ_ON, sha256: sha256('Workers CI Write for a build, Workers Scripts Write for versions and deployments.') };

/** The bodies that may be sent. Words in braces come from the approved plan or the stored artifact; everything else is fixed. */
export const TEMPLATES = {
  build: { branch: '{trigger.branch}', commit_hash: '{desired.sourceCommit}' },
  upload: {
    metadata: {
      main_module: '{artifact.main}', compatibility_date: '{desired.compatibilityDate}', compatibility_flags: '{desired.compatibilityFlags}', bindings: '{desired.bindings}', keep_bindings: ['secret_text'], keep_assets: '{keep_assets}',
      annotations: { 'workers/tag': '{desired.sourceCommit}', 'workers/message': 'artifact={desired.artifactDigest}' },
    },
    modules: '{artifact.modules}',
  },
  traffic: { strategy: 'percentage', versions: '{desired.versions}', annotations: { 'workers/message': '{idempotencyDigest}' } },
} as const satisfies Record<string, JsonObject>;

export const RELEASE_DATA = object({ releaseRef: REF, phase: oneOf(...PHASES), state: oneOf('ready', 'waiting', 'held', 'failed', 'done'), receiptRef: REF }, ['receiptRef']);
const example = (name: string): string => handle(name, sha256(`example ${name}`));

const spec = (own: Operation | undefined, description: string, template: keyof typeof TEMPLATES, params: Readonly<Record<string, ScopeValue>>, target: ResourceKind, phase: (typeof PHASES)[number]): OperationSpec => {
  if (!own) throw new Error('the planner no longer has this operation');
  const [tool = '', variant = ''] = own.id.split('/');
  return operation({
    tool, variant, discriminator: 'step', description, input: { properties: { releaseRef: REF, planRef: REF, grantRef: REF } }, data: RELEASE_DATA,
    projection: { collection: null, fields: [], supplied: Object.keys(RELEASE_DATA['properties'] as object).sort() },
    provider: { kind: 'rest', method: own.method, path: own.path, params, query: {}, body: { templateId: `dev-release-${template}`, templateSha256: digestJson(TEMPLATES[template]), values: { desired: 'plan.desired', ...(template === 'upload' ? { artifact: 'plan.artifact' as const } : {}) } } },
    permissions: { auth: 'account-token', candidates: [{ group: own.permission, scope: 'account' }], evidence: PROPOSED },
    scope: { boundary: 'account', targets: [target] }, effect: 'write', paging: null, budget: { rateClass: 'workers-write', deadlineMs: 30_000, calls: 1, responseBytes: 65_536 }, feature: { state: 'offline', reason: null }, source: PROPOSED,
    examples: pair(request(target, { step: variant, releaseRef: example('release'), planRef: example('plan'), grantRef: example('grant') }), { releaseRef: example('release'), phase, state: 'ready' }),
  });
};

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'dev-release', issue: 96, seed: false, extends: [],
  operations: [
    spec(KINDS['worker.build'].operations.update, 'Start one approved build of one commit. The trigger may stage a version and nothing else.', 'build', { account_id: 'account.id', trigger_uuid: 'target.id' }, 'worker-build', 'build-initiated'),
    spec(KINDS['worker.version'].operations.update, 'Upload one approved artifact as a staged version. It serves no traffic.', 'upload', { account_id: 'account.id', script_name: 'target.name' }, 'worker-version', 'version-uploaded'),
    spec(KINDS['worker.deployment'].operations.deploy, 'Send all traffic of one development Worker to one verified version.', 'traffic', { account_id: 'account.id', script_name: 'target.name' }, 'worker-deployment', 'traffic-deployed'),
  ],
};
export default fragment;
