// health.inspect and logs.query in the operation catalogue (#73).
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import { type Fragment, FRAGMENT_SCHEMA, oneOf, operation, pair, REF, request } from '../../architecture/catalog/index.ts';
import { TEMPLATE_IDS, TEMPLATES } from './logs.ts';
import { HEALTH_DATA, HEALTH_OPERATION, LOGS_DATA, LOGS_OPERATION } from './tools.ts';

const window = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T02:00:00.000Z' };
const exampleRef = (name: string): string => `ref_${`example-${name}`.padEnd(20, '0')}`;
const health = HEALTH_OPERATION.variants[0]!, logs = LOGS_OPERATION.variants[0]!;
const item = ((LOGS_DATA['properties'] as JsonObject)['items'] as JsonObject)['items'] as Schema;
const source = { kind: 'synthetic', source: 'Scenographist/model issue 92', readOn: '2026-12-24', sha256: '9c1560a6f3ba14ed8492f7dc91501e95b2d35c032a07b95f90810bc526b07c89' } as const;

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'incident-evidence', issue: 92, seed: false, extends: [],
  operations: [
    operation({
      tool: 'health.inspect', variant: 'default', discriminator: null, description: health.description, input: { properties: { releaseRef: REF } }, data: HEALTH_DATA,
      projection: { collection: null, fields: [], supplied: Object.keys(HEALTH_DATA['properties'] as JsonObject).sort() },
      // Put together from facts that other adapters read. It sends nothing itself.
      provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['project'] },
      effect: 'none', atLeast: { development: 'R', preview: 'R', production: 'R' }, paging: null, windowHours: health.windowHours,
      budget: { rateClass: 'local-health', deadlineMs: health.deadlineMs, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null }, source,
      examples: pair(request('project', { releaseRef: exampleRef('release'), window }), {
        componentStates: [{ component: 'worker', resourceRef: exampleRef('worker'), state: 'unknown', reason: 'no-data' }], signals: [], releasePair: { state: 'unknown', reasons: [] }, possibleCauses: [], missingEvidence: ['logs-not-permitted'],
      }),
    }),
    operation({
      tool: 'logs.query', variant: 'default', discriminator: null, description: logs.description,
      input: { properties: { resourceRef: REF, templateId: oneOf(...TEMPLATE_IDS), correlationRef: REF }, optional: ['correlationRef'] }, data: LOGS_DATA,
      // The adapter gives the id of a row as `id`, since a pointer here cannot hold the provider's name for it.
      projection: { collection: '/events/events', fields: [{ from: '/id', to: 'ref', transform: 'ref' }], supplied: Object.keys(item['properties'] as JsonObject).filter((k) => k !== 'ref').sort() },
      provider: {
        kind: 'rest', method: 'POST', path: '/accounts/{account_id}/workers/observability/telemetry/query', params: { account_id: 'account.id' }, query: {},
        body: { templateId: 'telemetry-events', templateSha256: digestJson(TEMPLATES), values: { template: 'request.enum.templateId', from: 'request.window.from', to: 'request.window.to' } },
      },
      // The provider's API description also lists `Workers Observability Read`. Nobody has checked with a token whether it is enough, so the group that can also write stands here.
      permissions: { auth: 'account-token', candidates: [{ group: 'Workers Observability Write', scope: 'account' }], evidence: null }, scope: { boundary: 'account', targets: ['project'] },
      effect: 'read', paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/id' }, windowHours: logs.windowHours,
      budget: { rateClass: 'telemetry', deadlineMs: logs.deadlineMs, calls: 3, responseBytes: 1_048_576 },
      feature: { state: 'disabled', reason: 'The provider lists groups that only read beside ones that also write. Nobody has verified which one is enough, or granted it.' }, source, examples: [],
    }),
  ],
};
export default fragment;
