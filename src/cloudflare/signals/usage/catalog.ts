// usage.inspect in the operation catalogue (#73). See mcp/jobs/catalog.ts for
// why this file is not called `fragment.ts` yet.
import type { JsonObject } from '../../../core/json-schema.ts';
import { type Fragment, FRAGMENT_SCHEMA, operation, pair, request } from '../../architecture/catalog/index.ts';
import { USAGE_DATA, USAGE_OPERATION } from './inspect.ts';

const window = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
const about = { usage: { basis: 'measured', attribution: 'resource' }, history: { basis: 'billed', attribution: 'none' }, estimate: { basis: 'estimated', attribution: 'none' }, anomaly: { basis: 'measured', attribution: 'none' } } as const;

/** A cost is for a billing period. #62 sets 24 hours as the default limit, and the catalogue has no way to raise it. */
const PERIODS: ReadonlySet<string> = new Set(['history', 'estimate']);

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'usage', issue: 93, seed: false, extends: [],
  operations: USAGE_OPERATION.variants.map((v) => operation({
    tool: USAGE_OPERATION.name, variant: v.name, discriminator: 'kind', description: v.description, data: USAGE_DATA,
    projection: { collection: null, fields: [], supplied: Object.keys(USAGE_DATA['properties'] as JsonObject).sort() },
    // Worked out from facts that the broker already holds. No provider source of this module is switched on.
    provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['project'] },
    effect: 'none', atLeast: { development: 'S', preview: 'S', production: 'S' }, paging: null, windowHours: 24,
    budget: { rateClass: 'local-usage', deadlineMs: v.deadlineMs, calls: 0, responseBytes: 0 }, feature: PERIODS.has(v.name) ? { state: 'disabled', reason: 'It needs the window of a whole billing period. The catalogue allows 24 hours.' } : { state: 'offline', reason: null },
    source: { kind: 'synthetic', source: 'Scenographist/model issue 93', readOn: '2026-12-24', sha256: '2e0eddf997d19f4d720ecf853c1dd90fc870e9c3bf4d1cad00cde0acdfca785c' },
    // An answer without data, on purpose: unknown is not zero.
    examples: pair(request('project', { kind: v.name, window }), { kind: v.name, period: window, coverage: 'missing', hasUnallocated: false, bound: 'unknown', unknownLines: 1, lines: [], alerts: [], ...about[v.name as keyof typeof about] }),
  })),
};
export default fragment;
