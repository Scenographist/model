// Stand-in until #89 publishes its own planner fragment. A plan is local work:
// it sends nothing, and it does not allow anything.
import { sha256 } from '../../../../core/digest.ts';
import { exampleRef, pair, request } from '../examples.ts';
import { oneOf, PLAN, REF, type Risk } from '../primitives.ts';
import { LOCAL } from '../sources.ts';
import { type Fragment, FRAGMENT_SCHEMA, operation } from '../spec.ts';

const plan = (action: string, risk: Risk) => ({
  ref: exampleRef('plan'), action, scopeRef: exampleRef('worker'), beforeDigest: sha256('before'), afterDigest: sha256(`after ${action}`), preconditions: ['state-unchanged'], risk,
  expiry: '2026-01-01T01:00:00.000Z', rollbackRef: exampleRef('rollback'), policyRevision: 'policy-1',
});
const planned = (action: 'deploy' | 'rollback', description: string) => operation({
  tool: 'change.plan', variant: action, discriminator: 'action', description,
  input: { properties: { kind: oneOf('worker'), desiredRef: REF, snapshotRef: REF, ownerRef: REF } }, data: PLAN,
  projection: { collection: null, fields: [], supplied: Object.keys(PLAN['properties'] as object).sort() },
  provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['worker'] }, effect: 'none', paging: null,
  budget: { rateClass: 'local-plan', deadlineMs: 5_000, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null }, source: LOCAL,
  examples: pair(request('worker', { action, kind: 'worker', desiredRef: exampleRef('desired'), snapshotRef: exampleRef('snapshot'), ownerRef: exampleRef('owner') }), plan(action, 'D')),
});

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'change-seed', issue: 73, seed: true, extends: [],
  operations: [planned('deploy', 'Plan a deployment of one Worker. It changes nothing.'), planned('rollback', 'Plan the return of one Worker to an earlier version. It changes nothing.')],
};
export default fragment;
