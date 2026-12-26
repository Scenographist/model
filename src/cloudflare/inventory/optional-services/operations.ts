// capability.inspect (#88) and its provider reads. All of them read
// descriptions. None runs a model, fetches a vector or starts anything.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  CODE, type Evidence, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationSpec, pair, REF, request, type ResourceKind, text, UTC,
} from '../../architecture/catalog/index.ts';
import { composed, exampleItem, internalRead, ITEM, localBudget, OPENAPI, readGroups } from '../graph/index.ts';

export const CAPABILITIES = ['vectorize', 'workersAI', 'aiGateway', 'workflows', 'containers'] as const;
export type Capability = (typeof CAPABILITIES)[number];
/** The kind of resource that a project holds of each. A model belongs to the provider, so no project holds one. */
export const KIND_OF = { vectorize: 'vectorize', workersAI: 'ai-model', aiGateway: 'ai-gateway', workflows: 'workflow', containers: 'container' } as const satisfies Readonly<Record<Capability, ResourceKind>>;

const account = { account_id: 'account.id' } as const;
const onProject = { scope: { boundary: 'account', targets: ['project'] } } as const;
const A = '/accounts/{account_id}';

export const INDEXES = internalRead({
  ...onProject, tool: 'capability.read-vectorize', description: 'Read the Vectorize indexes of one account.', path: `${A}/vectorize/v2/indexes`, params: account, permissions: readGroups('account', ['Vectorize Read']),
  codec: 'single', stableId: '/name', rateClass: 'vectorize-read',
});
export const MODELS = internalRead({
  ...onProject, tool: 'capability.read-models', description: 'Read the public list of Workers AI models.', path: `${A}/ai/models/search`, params: account, permissions: readGroups('account', ['Workers AI Metadata Read', 'Workers AI Read']),
  codec: 'page', stableId: '/name', rateClass: 'ai-read',
});
export const GATEWAYS = internalRead({
  ...onProject, tool: 'capability.read-gateways', description: 'Read the policy of the AI gateways of one account.', path: `${A}/ai-gateway/gateways`, params: account,
  permissions: readGroups('account', ['AI Gateway Metadata Read', 'AI Gateway Read']), codec: 'page', stableId: '/id', rateClass: 'ai-read',
});
const scripts = readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']);
export const WORKFLOWS = internalRead({
  ...onProject, tool: 'capability.read-workflows', description: 'Read the workflows of one account.', path: `${A}/workflows`, params: account, permissions: scripts, codec: 'page', stableId: '/name', rateClass: 'workers-read',
});
export const WORKFLOW_VERSIONS = internalRead({
  tool: 'capability.read-workflow-versions', description: 'Read the versions of one workflow.', path: `${A}/workflows/{workflow_name}/versions`, params: { ...account, workflow_name: 'target.name' }, permissions: scripts,
  scope: { boundary: 'account', targets: ['workflow'] }, codec: 'page', stableId: '/id', rateClass: 'workers-read',
});
const containers = { rateClass: 'containers-read', scope: { boundary: 'account', targets: ['container'] } } as const;
/** One application by its id. The description names a permission group for this read. */
export const CONTAINER = internalRead({
  ...containers, tool: 'capability.read-container', description: 'Read the summary of one assigned container application.', path: `${A}/containers/applications/{application_id}`, params: { ...account, application_id: 'target.id' },
  permissions: readGroups('account', ['Workers Containers Read']), codec: 'single', one: true, stableId: '/id',
});
/**
 * The listing of container applications. The description names no permission
 * group for it, so it is not in the fragment and `collect` refuses it. With
 * evidence from the provider it can be turned on without other changes.
 */
export const containerListing = (evidence: Evidence | null): OperationSpec => {
  const listed = internalRead({
    ...containers, ...onProject, tool: 'capability.read-containers', description: 'Read the container applications of one account.', path: `${A}/containers/applications`, params: account,
    permissions: readGroups('account', ['Workers Containers Read'], evidence ?? OPENAPI), codec: 'page_token', stableId: '/id',
  });
  return evidence ? listed : { ...listed, permissions: { ...listed.permissions, evidence: null }, feature: { state: 'disabled', reason: 'the provider names no permission group for this listing' } };
};

export const AVAILABILITY = [
  /** The project profile does not turn it on. Nothing was read. */
  'disabled',
  /** It is on, but the project holds no resource of this kind. Nothing was read. */
  'not-configured',
  /** The profile states that the account has not bought it. Nothing was read. */
  'not-entitled',
  /** This session may not read it: no verified grant, no approval, or a read that is not allowed. Nothing was read. */
  'no-permission',
  /** The provider refused or did not answer. */
  'unavailable',
  /** Some of it was read. */
  'partial',
  'available',
] as const;
export type Availability = (typeof AVAILABILITY)[number];
const YES_NO = oneOf('yes', 'no', 'unknown');
const bool = { type: 'boolean' } as const;
/** A provider may mean "no limit" with the largest number it knows. */
const amount = int(0, Number.MAX_SAFE_INTEGER);
/** Each question on its own, so that one answer is never taken for another. */
const LEVELS = {
  availability: oneOf(...AVAILABILITY), reasons: list(CODE, 10), documented: bool, enabled: bool, configured: YES_NO, entitled: YES_NO, permission: oneOf('verified', 'missing', 'refused', 'unknown'), observed: YES_NO,
  bindingsKnown: bool, verifiedAt: UTC,
} as const satisfies Readonly<Record<string, Schema>>;
const BOUND = list(object({ ref: REF, state: oneOf('matched', 'drifted', 'undeclared', 'unknown') }), 20);
const ITEM_FIELDS = ITEM['properties'] as Readonly<Record<string, Schema>>;
const CLASS = text('^[A-Za-z_$][A-Za-z0-9_$]*$', 63);

const DETAILS = {
  vectorize: { createdAt: UTC, dimensions: amount, metric: CODE },
  aiGateway: {
    createdAt: UTC, authentication: bool, collectLogs: bool, cacheSeconds: amount, rateLimit: amount, rateWindowSeconds: amount, rateTechnique: CODE, dlp: bool, spendLimits: bool, zeroRetention: bool, logpush: bool,
  },
  workflows: { createdAt: UTC, className: CLASS, workerRef: REF, workerState: oneOf('assigned', 'not-assigned', 'unknown'), versions: amount, latestVersionAt: UTC },
  containers: { createdAt: UTC, health: CODE, instances: amount, maxInstances: amount, activeInstances: amount, scheduling: CODE, revisionNumber: amount, logs: bool, objectRef: REF, objectState: oneOf('assigned', 'not-assigned', 'none', 'unknown') },
} as const satisfies Readonly<Record<Exclude<Capability, 'workersAI'>, Readonly<Record<string, Schema>>>>;

const example = (data: JsonObject): JsonObject => ({
  items: [], availability: 'available', reasons: [], documented: true, enabled: true, configured: 'yes', entitled: 'unknown', permission: 'verified', observed: 'yes', bindingsKnown: true, verifiedAt: '2026-01-01T00:00:00.000Z', ...data,
});
const variant = (capability: Capability, description: string, parts: readonly OperationSpec[], item: Schema, items: readonly JsonObject[]): OperationSpec => {
  const data = object({ items: list(item, 100), ...LEVELS }, ['verifiedAt']);
  return operation({
    ...composed(parts), tool: 'capability.inspect', discriminator: 'kind', variant: capability, description, data, scope: { boundary: 'project', targets: ['project'] }, source: OPENAPI, budget: localBudget,
    feature: { state: 'offline', reason: null }, projection: { collection: null, fields: [], supplied: Object.keys(item['properties'] as object), beside: Object.keys(LEVELS) },
    paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/ref' }, examples: pair(request('project', { kind: capability }), example({ items: [...items] })),
  });
};
const held = (capability: keyof typeof DETAILS, description: string, parts: readonly OperationSpec[], details: JsonObject): OperationSpec =>
  variant(capability, description, parts, object({ ...ITEM_FIELDS, details: object(DETAILS[capability], Object.keys(DETAILS[capability])), boundBy: BOUND }, ['revision']), [{ ...exampleItem(KIND_OF[capability]), details, boundBy: [] }]);

export const CAPABILITY_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'capability', issue: 88, seed: false, extends: [],
  operations: [
    INDEXES, MODELS, GATEWAYS, WORKFLOWS, WORKFLOW_VERSIONS, CONTAINER,
    held('vectorize', 'Say whether Vectorize is usable in this project, and describe its assigned indexes. Reads no vectors.', [INDEXES], { dimensions: 768, metric: 'cosine' }),
    held('aiGateway', 'Say whether AI Gateway is usable in this project, and show the policy flags of its assigned gateways. Reads no logs or prompts.', [GATEWAYS], { authentication: true, collectLogs: false }),
    held('workflows', 'Say whether Workflows is usable in this project, and describe its assigned workflows. Starts none.', [WORKFLOWS, WORKFLOW_VERSIONS], { className: 'Build', workerState: 'assigned', versions: 2 }),
    held('containers', 'Say whether Containers is usable in this project, and summarise its assigned applications. Starts none.', [CONTAINER], { health: 'healthy', instances: 1, objectState: 'none' }),
    variant(
      'workersAI', 'Say whether Workers AI is usable in this project, and list the models the provider offers. Runs none.', [MODELS],
      object({ ref: REF, model: text('^@[a-z]+/[A-Za-z0-9._/-]+$', 120), task: CODE }, ['task']), [{ ref: request('ai-model')['target'] as string, model: '@cf/example/small-model', task: 'text-generation' }],
    ),
  ],
};
