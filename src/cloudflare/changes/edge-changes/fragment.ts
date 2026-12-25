// What the catalogue of #73 shows for the network edge. Everything here is class
// H. New routes are missing on purpose: the planner makes a packet for a person.
import { sha256 } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { type Evidence, type Fragment, FRAGMENT_SCHEMA, type ScopeValue } from '../../architecture/catalog/index.ts';
import { applySpec, type Action, type Templates } from '../planner/index.ts';
import type { EdgeKind } from './adapter.ts';

const PROPOSED: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 98', readOn: '2026-12-24', sha256: sha256('Require exact DNS Write, Workers Routes Write, Zone Settings Write, Zone WAF Write, Access policy Write or Workers Scripts Write scope.') };
const record: JsonObject = { type: '{desired.type}', name: '{desired.name}', content: '{desired.content or text of desired.textRef}', ttl: '{desired.ttlSeconds, 1 for auto}', proxied: '{desired.proxied}', '[priority]': '{desired.priority}' };
const rule: JsonObject = { action: '{desired.action}', expression: '{expression of desired.conditions}', enabled: '{desired.enabled}', position: { index: '{desired.position}' } };
/** Fields in brackets are left out when the plan has none. */
export const TEMPLATES = {
  'edge.configure/dns-create': { ...record, comment: '{mark of the target}' },
  'edge.configure/dns-edit': record,
  'edge.configure/route-edit': { pattern: '{desired.pattern}', '[script]': '{desired.worker}' },
  'edge.configure/tls-setting': { value: '{desired.value}' },
  'edge.configure/waf-create': { ...rule, ref: '{mark of the target}' },
  'edge.configure/waf-edit': { ...rule, ref: '{as read}', '[description]': '{as read}' },
  'edge.configure/access-policy': { name: '{desired.name}', decision: '{desired.decision}', include: '{desired.include}', exclude: '{desired.exclude}', require: '{desired.require}', session_duration: '{desired.sessionMinutes}m' },
  'edge.configure/worker-settings': { settings: { compatibility_date: '{desired.compatibilityDate}', compatibility_flags: '{desired.compatibilityFlags}', bindings: '{desired.bindings, inherit where unchanged}', observability: { enabled: '{desired.observability}' } } },
  'edge.configure/worker-secret': { name: '{target.alias}', type: 'secret_text', text_from: { ref: '{desired.secretRef}', version: '{desired.secretVersion}' } },
} as const satisfies Templates;

const spec = (kind: EdgeKind, action: Action, id: keyof typeof TEMPLATES, description: string, params: Readonly<Record<string, ScopeValue>>) =>
  applySpec({ kind, action, discriminator: 'change', description, template: TEMPLATES[id], params, evidence: PROPOSED });
const zone = { zone_id: 'zone.id' as const };
const script = { account_id: 'account.id' as const, script_name: 'target.name' as const };

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'edge-changes', issue: 98, seed: false, extends: [],
  operations: [
    spec('dns.record', 'create', 'edge.configure/dns-create', 'Add one DNS record inside a known zone. Pending until resolvers can see it.', zone),
    spec('dns.record', 'update', 'edge.configure/dns-edit', 'Change one DNS record. Pending until the old TTL has run out.', { ...zone, dns_record_id: 'target.id' }),
    spec('worker.route', 'update', 'edge.configure/route-edit', 'Change the path or Worker of one route on the same host.', { ...zone, route_id: 'target.id' }),
    spec('zone.setting', 'configure', 'edge.configure/tls-setting', 'Change one TLS setting of a whole zone.', { ...zone, setting_id: 'target.id' }),
    spec('waf.rule', 'create', 'edge.configure/waf-create', 'Add one rule to a known ruleset at a fixed place.', { ...zone, ruleset_id: 'parent.id' }),
    spec('waf.rule', 'update', 'edge.configure/waf-edit', 'Change one rule of a ruleset, or its place.', { ...zone, ruleset_id: 'parent.id', rule_id: 'target.id' }),
    spec('access.policy', 'update', 'edge.configure/access-policy', 'Change who may enter through one Access policy.', { account_id: 'account.id', policy_id: 'target.id' }),
    spec('worker.settings', 'configure', 'edge.configure/worker-settings', 'Change bindings or runtime date of one Worker. It serves at once.', script),
    spec('worker.secret', 'configure', 'edge.configure/worker-secret', 'Point one Worker secret at another stored version. No value is shown.', script),
  ],
};
export default fragment;
