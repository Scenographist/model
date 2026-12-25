// identity.inspect for the operation catalogue (#75). Its output is the contract
// in contracts/cloudflare/identity/profile/identity-inspect.v1.schema.json.
// It is not registered yet. That takes three things together: this file as
// fragment.ts, review records, and expectations in the conformance suite (#105)
// written by somebody else than the author of this file.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import { type Fragment, FRAGMENT_SCHEMA, operation, pair, request } from '../../architecture/catalog/index.ts';
import { SCHEMAS } from './contract.ts';

/** The catalogue takes no pattern with a repeated group. The contract itself stays strict about hyphens. */
const STRICT_ALIAS = '^[a-z][a-z0-9]*(-[a-z0-9]+)*$';
const CATALOG_ALIAS = '^[a-z][a-z0-9-]*$';

/** One alternative of the contract, with its named definitions written out, as a catalogue schema must be. */
function dataFor(view: string): Schema {
  const defs = SCHEMAS.inspect['$defs'] as Readonly<Record<string, Schema>>;
  const inline = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(inline);
    if (v === null || typeof v !== 'object') return v;
    const ref = (v as JsonObject)['$ref'];
    if (typeof ref === 'string') return inline(defs[ref.slice('#/$defs/'.length)]);
    return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'description').map(([k, x]) => [k, k === 'pattern' && x === STRICT_ALIAS ? CATALOG_ALIAS : inline(x)]));
  };
  const found = (SCHEMAS.inspect['oneOf'] as readonly Schema[]).find((s) => ((s['properties'] as JsonObject)['view'] as JsonObject)['const'] === view)!;
  return inline(found) as Schema;
}

const base = { view: 'profile', aliases: [{ alias: 'alpha-stage', kind: 'project' }], active: true, expiresAt: '2026-01-01T01:00:00.000Z', verifiedGrants: [], unknownGrants: [], blockedReasons: [] };
const examples: Readonly<Record<string, JsonObject>> = {
  profile: base,
  tokenHealth: { ...base, view: 'tokenHealth', slots: [{ slot: 'read', state: 'active', checkedAt: '2026-01-01T00:00:00.000Z' }] },
  permissions: { ...base, view: 'permissions', verifiedGrants: [{ slot: 'read', permissionGroup: 'Workers Scripts Read', scopeAlias: 'main', expiresAt: '2026-01-11T00:00:00.000Z' }] },
};
const about: Readonly<Record<string, string>> = {
  profile: 'Show what the installed project profile assigns, and whether reading is ready.',
  tokenHealth: 'Show whether each credential slot works. This says nothing about permissions.',
  permissions: 'Show which attested permissions may be relied on, and why the others may not.',
};

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'identity', issue: 75, seed: false, extends: [],
  operations: Object.keys(about).map((variant) => {
    const data = dataFor(variant);
    const floor = variant === 'profile' ? 'R' as const : 'S' as const;
    return operation({
      tool: 'identity.inspect', variant, discriminator: 'view', description: about[variant]!, data,
      projection: { collection: null, fields: [], supplied: Object.keys(data['properties'] as JsonObject).sort() },
      provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['project'] },
      effect: 'none', atLeast: { development: floor, preview: floor, production: floor }, paging: null,
      budget: { rateClass: 'local-identity', deadlineMs: 1_000, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null },
      source: { kind: 'synthetic', source: 'Scenographist/model issue 75', readOn: '2026-12-24', sha256: 'ca5de3775c813c4be19619ed64cf38f90673edf19ecfbe9189871902f40b7910' },
      examples: pair(request('project', { view: variant }), examples[variant]!),
    });
  }),
};
export default fragment;
