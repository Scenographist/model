// What the catalogue of #73 shows for releases and rollbacks. A frontend deploy
// is missing on purpose: it uploads files first, so a person runs the product's
// own command and this issue only observes the result.
import { sha256 } from '../../../core/digest.ts';
import { type Evidence, type Fragment, FRAGMENT_SCHEMA } from '../../architecture/catalog/index.ts';
import { applySpec, type Templates } from '../planner/index.ts';

const PROPOSED: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 99', readOn: '2026-12-24', sha256: sha256('H release.promote or worker.rollback {planRef,grantRef,knownGoodRef}, simulate POST W/deployments using Workers Scripts Write') };
export const TEMPLATES = {
  'release.promote/traffic': { strategy: 'percentage', versions: [{ version_id: '{id of desired.versions.versionRef}', percentage: '{desired.versions.percentage}' }], annotations: { 'workers/message': '{idempotency digest}' } },
  'worker.rollback/default': { strategy: 'percentage', versions: [{ version_id: '{id of desired.versions.versionRef}', percentage: 100 }], annotations: { 'workers/message': '{idempotency digest}' } },
  // The path says everything.
  'release.promote/pages-rollback': {},
} as const satisfies Templates;
const script = { account_id: 'account.id' as const, script_name: 'target.name' as const };
const shared = { discriminator: 'change', evidence: PROPOSED, refs: ['knownGoodRef'] };

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'recovery', issue: 99, seed: false, extends: [],
  operations: [
    applySpec({ ...shared, kind: 'worker.deployment', action: 'deploy', released: true, description: 'Send the approved share of traffic to one Worker version. Pending until health is proven.', template: TEMPLATES['release.promote/traffic'], params: script }),
    applySpec({ ...shared, kind: 'worker.deployment', action: 'rollback', description: 'Send all traffic to a verified earlier version. It restores no database and no frontend.', template: TEMPLATES['worker.rollback/default'], params: script }),
    applySpec({ ...shared, kind: 'pages.deployment', action: 'rollback', description: 'Bring back a verified earlier frontend. It does not touch the Worker.', template: TEMPLATES['release.promote/pages-rollback'], params: { account_id: 'account.id', project_name: 'target.name', deployment_id: 'target.id' } }),
  ],
};
export default fragment;
