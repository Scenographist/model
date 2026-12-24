// What the catalogue of #73 shows for the planner. It replaces the seed there.
import { sha256 } from '../../../core/digest.ts';
import type { Schema } from '../../../core/json-schema.ts';
import { type Evidence, type Fragment, FRAGMENT_SCHEMA, operation, type OperationSpec, pair, request, type ResourceKind } from '../../architecture/catalog/index.ts';
import { KINDS } from './kinds.ts';
import { ACTIONS, handle, type Action } from './primitives.ts';
import { inputFor, kindsWith, PLAN_DATA, VALIDATE_DATA } from './tools.ts';

const LOCAL: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 89', readOn: '2026-12-24', sha256: sha256('A plan is local work and sends nothing.') };
const example = (name: string): string => handle(name, sha256(`example ${name}`));

const risks: Readonly<Record<Action, string>> = { create: 'D', configure: 'D', update: 'D', deploy: 'D', rollback: 'D', delete: 'X' };
const plan = (action: Action) => ({
  ref: example('plan'), action, scopeRef: example('acct'), beforeDigest: sha256('before'), afterDigest: sha256(`after ${action}`), preconditions: ['state-digest', 'owner-claim', 'policy-revision', 'price-revision'], risk: risks[action],
  estimatedCost: { currency: 'USD', amount: '0.00' }, expiry: '2026-01-01T00:15:00.000Z', rollbackRef: example('snap'), policyRevision: sha256('policy'),
  kind: kindsWith(action)[0] as string, status: 'change', planDigest: sha256('plan'), changeDigest: sha256('change'), dispatch: 'executor', approvals: action === 'delete' ? 2 : 1,
  reasons: action === 'delete' ? ['deletion'] : ['kind-d'], changeCount: 1, changes: [{ at: action === 'create' || action === 'delete' ? '' : '/name', change: action === 'create' ? 'add' : action === 'delete' ? 'remove' : 'replace' }],
});

const spec = (tool: string, action: Action, description: string, data: Schema, answer: Readonly<Record<string, unknown>>): OperationSpec => operation({
  tool, variant: action, discriminator: 'action', description, input: inputFor(action), data,
  projection: { collection: null, fields: [], supplied: Object.keys(data['properties'] as object).sort() },
  provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null },
  scope: { boundary: 'project', targets: [...new Set(kindsWith(action).map((k): ResourceKind => KINDS[k].resource))].sort() },
  effect: 'none', paging: null, budget: { rateClass: 'local-plan', deadlineMs: 5_000, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null }, source: LOCAL,
  errors: ['DENIED', 'INVALID', 'STALE', 'UNAVAILABLE'],
  examples: pair(request('target', { action, kind: kindsWith(action)[0] as string, desiredRef: example('want'), snapshotRef: example('snap'), ownerRef: example('owner') }), answer),
});

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'change-planner', issue: 89, seed: false, extends: [],
  operations: ACTIONS.flatMap((a) => [
    spec('change.validate', a, `Say whether a plan to ${a} a resource would be made, and why not. It changes nothing.`, VALIDATE_DATA, { valid: true, problems: [] }),
    spec('change.plan', a, `Plan to ${a} one resource. The plan changes nothing and allows nothing.`, PLAN_DATA, plan(a)),
  ]),
};
export default fragment;
