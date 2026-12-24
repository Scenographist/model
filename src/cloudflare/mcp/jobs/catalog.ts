// job.get and job.cancel in the operation catalogue (#73). The loader finds a
// fragment by the file name `fragment.ts`. This file takes that name once the
// conformance suite (#102) has an answer for these operations: it fails on any
// operation without one.
import { type Fragment, FRAGMENT_SCHEMA, JOB, operation, pair, REF, request } from '../../architecture/catalog/index.ts';

const ref = 'ref_example-job000000000';
const base = {
  variant: 'default', discriminator: null, input: { properties: { jobRef: REF } }, data: JOB,
  projection: { collection: null, fields: [], supplied: Object.keys(JOB['properties'] as object).sort() },
  provider: { kind: 'journal' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['job'] }, paging: null,
  budget: { rateClass: 'local-jobs', deadlineMs: 10_000, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null },
  source: { kind: 'synthetic', source: 'Scenographist/model issue 100', readOn: '2026-12-24', sha256: '60cf1fa362531d5ac61d7038de2788d57fb32c1ef8d41f1fc889b316c4bda058' },
} as const;

/** The target is the job itself. */
const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'jobs', issue: 100, seed: false, extends: [],
  operations: [
    operation({ ...base, tool: 'job.get', effect: 'read', description: 'Show the state of a job that this agent started.', examples: pair(request('job', { jobRef: ref }), { ref, state: 'verifying', progress: 75, retryAfterMs: 2_000 }) }),
    // At least a development change, so that it never passes as a read. The job manager asks policy again about the resource.
    operation({ ...base, tool: 'job.cancel', effect: 'write', atLeast: { development: 'D', preview: 'D', production: 'D' }, description: 'Stop a job that was not sent yet. It never undoes a change that was already sent.', examples: pair(request('job', { jobRef: ref }), { ref, state: 'cancelled', progress: 100 }) }),
  ],
};
export default fragment;
