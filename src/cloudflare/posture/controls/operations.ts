// controls.inspect (#90) as catalogue operations, one per view.
//
// The views whose provider answers hold rule expressions or identities are
// sensitive reads (S), although none of that is shown.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  ALIAS, CODE, type Environment, type Evidence, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationSpec, pair, REF, request, type Risk, UTC,
} from '../../architecture/catalog/index.ts';
import { sha256 } from '../../../core/digest.ts';
import { composed, internalRead, localBudget, readGroups } from '../../inventory/graph/index.ts';
import { CONTROL_STATES, type View } from './snapshot.ts';

/** The issue proposes these groups. A grant still has to be proved in the project profile. */
const GROUPS: Evidence = {
  kind: 'synthetic', source: 'Scenographist/model issue 90', readOn: '2026-12-24',
  sha256: sha256('Candidate groups: DNS Read, Zone Settings Read, Zone WAF Read, Access Apps and Policies Read, Domain API Gateway Read, Zero Trust Read.'),
};
const SENSITIVE: Readonly<Record<Environment, Risk>> = { development: 'S', preview: 'S', production: 'S' };
const onZone = { scope: { boundary: 'zone', targets: ['zone'] }, params: { zone_id: 'zone.id' } } as const;
const onAccount = { scope: { boundary: 'account', targets: ['account'] }, params: { account_id: 'account.id' } } as const;
const zoneGroup = (group: string): OperationSpec['permissions'] => readGroups('zone', [group], GROUPS);
const accountGroups = (...groups: string[]): OperationSpec['permissions'] => readGroups('account', groups, GROUPS);

export const DNS_RECORDS = internalRead({
  ...onZone, tool: 'controls.read-dns', description: 'Read the DNS records of one assigned zone.', path: '/zones/{zone_id}/dns_records', codec: 'page', stableId: '/id', rateClass: 'dns-read', permissions: zoneGroup('DNS Read'),
});
const setting = (name: string): OperationSpec => internalRead({
  ...onZone, tool: `controls.read-${name.replaceAll('_', '-')}`, description: `Read the zone setting ${name.replaceAll('_', ' ')}.`, path: `/zones/{zone_id}/settings/${name}`, codec: 'single', stableId: '/id', rateClass: 'zones-read', permissions: zoneGroup('Zone Settings Read'),
});
export const SSL_MODE = setting('ssl');
export const MIN_TLS = setting('min_tls_version');
export const RULESETS = internalRead({
  ...onZone, tool: 'controls.read-rulesets', description: 'Read which rulesets one assigned zone has, without their rules.', path: '/zones/{zone_id}/rulesets', codec: 'cursor', pageSize: 50, stableId: '/id', rateClass: 'rulesets-read',
  permissions: zoneGroup('Zone WAF Read'),
});
export const RULESET = internalRead({
  ...onZone, scope: { boundary: 'zone', targets: ['ruleset'] }, tool: 'controls.read-ruleset', description: 'Read the rules of one assigned ruleset.', path: '/zones/{zone_id}/rulesets/{ruleset_id}', params: { zone_id: 'zone.id', ruleset_id: 'target.id' },
  codec: 'single', stableId: '/id', rateClass: 'rulesets-read', permissions: zoneGroup('Zone WAF Read'), atLeast: SENSITIVE,
});
/** The provider's group is called "Access: Apps and Policies Read". The issue writes it without the colon. */
const accessGroups = accountGroups('Access: Apps and Policies Read', 'Access Apps and Policies Read');
export const ACCESS_APPS = internalRead({
  ...onAccount, tool: 'controls.read-access-apps', description: 'Read the Access applications of one assigned account.', path: '/accounts/{account_id}/access/apps', codec: 'page', stableId: '/id', rateClass: 'access-read', permissions: accessGroups, atLeast: SENSITIVE,
});
export const ACCESS_POLICIES = internalRead({
  ...onAccount, scope: { boundary: 'account', targets: ['access-app'] }, tool: 'controls.read-access-policies', description: 'Read the policies of one assigned Access application.', path: '/accounts/{account_id}/access/apps/{app_id}/policies',
  params: { account_id: 'account.id', app_id: 'target.id' }, codec: 'page', stableId: '/id', rateClass: 'access-read', permissions: accessGroups, atLeast: SENSITIVE,
});
export const API_OPERATIONS = internalRead({
  ...onZone, tool: 'controls.read-api-operations', description: 'Read the API Shield operations of one assigned zone.', path: '/zones/{zone_id}/api_gateway/operations', codec: 'page', stableId: '/operation_id', rateClass: 'api-gateway-read',
  permissions: zoneGroup('Domain API Gateway Read'),
});
export const GATEWAY_RULES = internalRead({
  ...onAccount, tool: 'controls.read-gateway-rules', description: 'Read the Gateway rules of one assigned account.', path: '/accounts/{account_id}/gateway/rules', codec: 'single', stableId: '/id', rateClass: 'gateway-read', permissions: accountGroups('Zero Trust Read'),
  atLeast: SENSITIVE,
});

const POSITION = int(1, 100_000);
const yesNo = oneOf('yes', 'no', 'unknown');
const reach = oneOf('all', 'some', 'unknown');
/** Every action the provider documents for these phases. Any other word is shown as `other`. */
export const RULE_ACTIONS = ['block', 'challenge', 'js_challenge', 'managed_challenge', 'log', 'skip', 'execute', 'rewrite', 'score', 'other', 'unknown'] as const;
export const PHASES = ['http_request_firewall_custom', 'http_request_firewall_managed', 'http_ratelimit'] as const;
export const TLS_MODES = ['off', 'flexible', 'full', 'strict', 'origin_pull'] as const;
export const TLS_VERSIONS = ['1.0', '1.1', '1.2', '1.3'] as const;
export const DNS_TYPES = ['A', 'AAAA', 'CAA', 'CERT', 'CNAME', 'DNSKEY', 'DS', 'HTTPS', 'LOC', 'MX', 'NAPTR', 'NS', 'OPENPGPKEY', 'PTR', 'SMIMEA', 'SRV', 'SSHFP', 'SVCB', 'TLSA', 'TXT', 'URI'] as const;
export const APP_TYPES = ['self_hosted', 'saas', 'ssh', 'vnc', 'app_launcher', 'warp', 'biso', 'bookmark', 'dash_sso', 'infrastructure', 'rdp', 'other'] as const;
export const DECISIONS = ['allow', 'deny', 'non_identity', 'bypass'] as const;
/** What a condition of an Access policy looks at. Who it names is never shown. */
export const AUDIENCES = [
  'everyone', 'email', 'email_domain', 'email_list', 'group', 'ip', 'ip_list', 'geo', 'certificate', 'common_name', 'service_token', 'any_valid_service_token', 'login_method', 'auth_method', 'auth_context',
  'device_posture', 'external_evaluation', 'azureAD', 'github-organization', 'gsuite', 'okta', 'saml', 'oidc', 'other',
] as const;
export const HTTP_METHODS = ['GET', 'POST', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'CONNECT', 'PATCH', 'TRACE'] as const;
export const GATEWAY_ACTIONS = ['on', 'off', 'allow', 'block', 'scan', 'noscan', 'safesearch', 'ytrestricted', 'isolate', 'noisolate', 'override', 'l4_override', 'egress', 'resolve', 'quarantine', 'redirect', 'other'] as const;
export const GATEWAY_FILTERS = ['http', 'dns', 'l4', 'egress', 'dns_resolver', 'other'] as const;
export const CONDITIONS = ['traffic', 'identity', 'device-posture'] as const;

const base = { ref: REF, target: REF, state: oneOf(...CONTROL_STATES), reasons: list(CODE, 20, { uniqueItems: true }) };
/** A fact that was not read is left out. It never has a default. */
const control = (type: string, always: Readonly<Record<string, Schema>>, seen: Readonly<Record<string, Schema>> = {}): Schema => object({ type: { const: type }, ...base, ...always, ...seen }, Object.keys(seen));
const some = (values: readonly string[]): Schema => list(oneOf(...values), values.length, { uniqueItems: true });

export const CONTROLS: Readonly<Record<View, readonly Schema[]>> = {
  dns: [control('dns-record', { alias: ALIAS }, { recordType: oneOf(...DNS_TYPES), proxied: { type: 'boolean' }, changedAt: UTC })],
  tls: [control('tls-mode', {}, { value: oneOf(...TLS_MODES) }), control('tls-minimum', {}, { value: oneOf(...TLS_VERSIONS) }), control('certificate', {})],
  waf: [
    control('waf-phase', { phase: oneOf(...PHASES) }, { rulesetRef: REF, rules: int(0, 100_000) }),
    control('waf-rule', { phase: oneOf(...PHASES), position: POSITION, action: oneOf(...RULE_ACTIONS), enabled: yesNo, matches: reach }, { parent: oneOf('managed', 'assigned', 'unknown'), parentRef: REF }),
  ],
  access: [
    control('access-app', { alias: ALIAS, policyCoverage: oneOf('complete', 'partial', 'unknown') }, { appType: oneOf(...APP_TYPES), policies: int(0, 100_000) }),
    control('access-policy', { position: POSITION, shared: yesNo, admits: some(AUDIENCES), requires: some(AUDIENCES), excludes: some(AUDIENCES) }, { decision: oneOf(...DECISIONS) }),
  ],
  apiShield: [control('api-operation', { alias: ALIAS }, { verb: oneOf(...HTTP_METHODS), changedAt: UTC }), control('api-enforcement', {})],
  gateway: [control('gateway-rule', { alias: ALIAS }, { position: POSITION, action: oneOf(...GATEWAY_ACTIONS), enabled: yesNo, filters: some(GATEWAY_FILTERS), conditions: some(CONDITIONS) })],
};
const propertiesOf = (s: Schema): Readonly<Record<string, Schema>> => s['properties'] as Record<string, Schema>;
/** The catalogue wants one shape for the items of a list. This is the widest one. The exact shape of each type is in CONTROLS. */
function itemOf(view: View): Schema {
  const all = CONTROLS[view], fields: Record<string, Schema> = {};
  for (const s of all) for (const [name, field] of Object.entries(propertiesOf(s))) if (name !== 'type') fields[name] = fields[name]?.['enum'] ? oneOf(...new Set([fields[name]['enum'], field['enum']].flat() as string[])) : field;
  const always = (name: string): boolean => all.every((s) => (s['required'] as string[]).includes(name));
  return object({ type: oneOf(...all.map((s) => propertiesOf(s)['type']!['const'] as string)), ...fields }, Object.keys(fields).filter((name) => !always(name)));
}
const PART = object({ source: CODE, coverage: oneOf('complete', 'partial', 'denied', 'unavailable', 'not-read'), reasons: list(CODE, 20, { uniqueItems: true }), observedAt: UTC });

const DESCRIPTIONS: Readonly<Record<View, string>> = {
  dns: 'Show type and proxy state of the assigned DNS records of one zone. Names and values are left out.',
  tls: 'Show the TLS mode and the lowest TLS version of one zone, and what is not known about its certificate.',
  waf: 'Show the firewall phases of one zone and the rules of assigned rulesets in their order, without expressions.',
  access: 'Show the assigned Access applications of one account and their policies in order, without identities.',
  apiShield: 'Show which assigned API operations one zone has in API Shield.',
  gateway: 'Show the assigned Gateway rules of one account in their order, without expressions.',
};
const PARTS: Readonly<Record<View, readonly OperationSpec[]>> = {
  dns: [DNS_RECORDS], tls: [SSL_MODE, MIN_TLS], waf: [RULESETS, RULESET], access: [ACCESS_APPS, ACCESS_POLICIES], apiShield: [API_OPERATIONS], gateway: [GATEWAY_RULES],
};
const AT = '2026-01-01T00:00:00.000Z';
const refTo = (name: string): string => request(name)['target'] as string;
const seen = { state: 'observed', reasons: [] } as const;
const EXAMPLES: Readonly<Record<View, readonly JsonObject[]>> = {
  dns: [{ type: 'dns-record', ref: refTo('dns-www'), target: refTo('dns-www'), alias: 'www', ...seen, recordType: 'CNAME', proxied: true, changedAt: AT }],
  tls: [
    { type: 'tls-mode', ref: refTo('tls-mode'), target: refTo('zone'), ...seen, value: 'strict' }, { type: 'tls-minimum', ref: refTo('tls-minimum'), target: refTo('zone'), ...seen, value: '1.2' },
    { type: 'certificate', ref: refTo('certificate'), target: refTo('zone'), state: 'unknown', reasons: ['not-read'] },
  ],
  waf: [
    { type: 'waf-phase', ref: refTo('phase'), target: refTo('ruleset'), ...seen, phase: 'http_ratelimit', rulesetRef: refTo('ruleset'), rules: 1 },
    { type: 'waf-rule', ref: refTo('rule'), target: refTo('ruleset'), ...seen, phase: 'http_ratelimit', position: 1, action: 'block', enabled: 'yes', matches: 'some' },
  ],
  access: [
    { type: 'access-app', ref: refTo('access-app'), target: refTo('access-app'), alias: 'admin', ...seen, appType: 'self_hosted', policyCoverage: 'complete', policies: 1 },
    { type: 'access-policy', ref: refTo('access-policy'), target: refTo('access-app'), ...seen, position: 1, shared: 'no', decision: 'allow', admits: ['email_domain'], requires: [], excludes: [] },
  ],
  apiShield: [
    { type: 'api-operation', ref: refTo('api-operation'), target: refTo('api-operation'), alias: 'create-project', ...seen, verb: 'POST', changedAt: AT },
    { type: 'api-enforcement', ref: refTo('api-enforcement'), target: refTo('zone'), state: 'unknown', reasons: ['not-read'] },
  ],
  gateway: [{ type: 'gateway-rule', ref: refTo('gateway-rule'), target: refTo('gateway-rule'), alias: 'block-malware', ...seen, position: 1, action: 'block', enabled: 'yes', filters: ['dns'], conditions: ['traffic'] }],
};
const ACCOUNT_VIEWS: ReadonlySet<View> = new Set<View>(['access', 'gateway']);
/** What a view looks at: a zone, or an account for the products that belong to one. */
export const targetKind = (view: View): 'account' | 'zone' => (ACCOUNT_VIEWS.has(view) ? 'account' : 'zone');

const inspect = (view: View): OperationSpec => operation({
  ...composed(PARTS[view]), tool: 'controls.inspect', variant: view, discriminator: 'view', description: DESCRIPTIONS[view],
  data: object({ snapshotRef: REF, target: REF, parts: list(PART, 10), items: list(itemOf(view), 100) }),
  projection: { collection: null, fields: [], supplied: Object.keys(propertiesOf(itemOf(view))), beside: ['snapshotRef', 'target', 'parts'] },
  scope: { boundary: targetKind(view), targets: [targetKind(view)] }, paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/ref' }, budget: { ...localBudget, rateClass: 'controls' },
  feature: { state: 'offline', reason: null }, source: GROUPS,
  examples: pair(request(targetKind(view), { view }), {
    snapshotRef: refTo('snapshot'), target: refTo(targetKind(view)), parts: [{ source: PARTS[view][0]!.tool.replace('controls.read-', ''), coverage: 'complete', reasons: [], observedAt: AT }], items: EXAMPLES[view] as JsonObject[],
  }),
});

export const CONTROLS_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'controls', issue: 90, seed: false, extends: [],
  operations: [
    DNS_RECORDS, SSL_MODE, MIN_TLS, RULESETS, RULESET, ACCESS_APPS, ACCESS_POLICIES, API_OPERATIONS, GATEWAY_RULES,
    inspect('dns'), inspect('tls'), inspect('waf'), inspect('access'), inspect('apiShield'), inspect('gateway'),
  ],
};
