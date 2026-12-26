// controls.inspect for one trusted session. It only reads what the assigned
// scope names, and says "unknown" wherever it could not see.
import { isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import {
  type AssignedResource, type AssignedScope, codeOf, type Coverage, failureOf, type GraphSession, type Handler, type Listed, nodeKey, type Read, unavailable,
} from '../../inventory/graph/index.ts';
import { MIN_TLS, PHASES, SSL_MODE, targetKind, TLS_MODES, TLS_VERSIONS } from './operations.ts';
import { type On, readAccessApps, readAccessPolicies, readApiOperations, readDns, readGatewayRules, readRuleset, readRulesets, readSetting } from './readers.ts';
import { type Control, type ControlSnapshot, type ControlState, coverageWord, isView, type Part, Snapshots, type View } from './snapshot.ts';

export interface ControlsOptions {
  /** From createInventory. */
  readonly session: GraphSession;
  /** Where later assessments find the snapshots. */
  readonly snapshots?: Snapshots;
}
export interface Controls { readonly snapshots: Snapshots; /** Once `signal` aborts, nothing more is read. */ call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

/** Where a view looks, and what is assigned there. */
interface Place { readonly scope: AssignedScope; readonly read: Read; readonly on: On; readonly key: string; readonly ref: string }
interface Found { readonly controls: readonly Control[]; readonly parts: readonly Part[]; readonly reads: readonly Coverage[]; readonly notes?: readonly string[] }
type Facts = Readonly<Record<string, Json>>;

const codes = (c: Coverage): string[] => c.reasons.map(codeOf);
/** The state of something that was looked for in a reading. Only a complete reading can say that it is not there. */
const missing = (c: Coverage): { state: ControlState; reasons: string[] } =>
  (c.state === 'complete' ? { state: 'absent', reasons: [] } : { state: 'unknown', reasons: codes(c) });
const sources = (...all: readonly (readonly [string, Coverage])[]): Part[] => all.map(([source, c]) => ({ source, coverage: coverageWord(c.state, c.reasons), reasons: codes(c), observedAt: c.observedAt }));
/** Several readings of one kind. When they differ, together they are partial. */
const together = (all: readonly Coverage[]): Coverage => {
  const state = all.every((c) => c.state === all[0]!.state) ? all[0]!.state : 'partial';
  return { state, reasons: [...new Set(all.flatMap((c) => c.reasons))].sort(), calls: all.reduce((n, c) => n + c.calls, 0), observedAt: all.map((c) => c.observedAt).sort()[0]! };
};
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function createControls({ session, snapshots = new Snapshots(session.options.clock) }: ControlsOptions): Controls {
  /** Always the same words, whether or not there is something of others. */
  const notRead = (source: string): Part => ({ source, coverage: 'not-read', reasons: ['not-read'], observedAt: isoTime(session.options.clock) });

  function placeOf(scope: AssignedScope, read: Read, ref: string, kind: 'account' | 'zone'): Place {
    const node = session.node(session.graph(scope), ref);
    if (node.kind !== kind || node.reasons.some((r) => r === 'OWNERSHIP_CHANGED' || r === 'PARENT_OWNERSHIP_CHANGED')) throw unavailable();
    const zone = scope.zones.find((z) => kind === 'zone' && z.alias === node.alias);
    return { scope, read, on: zone ? { account: zone.account, zone: zone.alias } : { account: node.alias }, key: node.key, ref };
  }
  /** What is assigned here, in a fixed order. */
  const held = ({ scope, on }: Place, kind: ResourceKind): readonly AssignedResource[] =>
    scope.resources.filter((r) => r.kind === kind && r.account === on.account && (on.zone === undefined || r.zone === on.zone)).sort((a, b) => byText(a.alias, b.alias));
  const refOf = ({ scope }: Place, r: AssignedResource): string =>
    session.refOf(nodeKey(scope, scope.accounts.find((a) => a.alias === r.account)!.accountId, r.zone === undefined ? null : scope.zones.find((z) => z.alias === r.zone)!.zoneId, r));
  const inside = (p: Place, ...what: readonly string[]): string => session.refOf(`control ${digestJson([p.key, ...what])}`);
  const ids = (all: readonly AssignedResource[]): ReadonlySet<string> => new Set(all.map((r) => r.providerId));
  const nothing = (...parts: readonly Part[]): Found => ({ controls: [], parts, reads: [], notes: ['nothing-assigned'] });
  /** One control for every assigned resource, whether or not it was seen. */
  const each = <T extends { readonly id: string }>(p: Place, type: string, all: readonly AssignedResource[], items: readonly T[], coverage: Coverage, facts: (item: T) => Facts & { readonly reasons?: readonly string[] }): Control[] => all.map((r) => {
    const ref = refOf(p, r), item = items.find((i) => i.id === r.providerId);
    const { state, reasons } = item ? { state: 'observed' as const, reasons: [] as readonly string[] } : missing(coverage);
    return { type, ref, target: ref, alias: r.alias, state, reasons, ...(item ? facts(item) : {}) };
  });

  const VIEW: Readonly<Record<View, (p: Place) => Promise<Found>>> = {
    async dns(p) {
      const all = held(p, 'dns-record');
      if (!all.length) return nothing(notRead('dns'));
      const { items, coverage } = await readDns(p.read, p.on, ids(all));
      return { controls: each(p, 'dns-record', all, items, coverage, ({ id: _id, ...facts }) => facts), parts: [...sources(['dns', coverage]), notRead('other-dns-records')], reads: [coverage] };
    },

    async tls(p) {
      const mode = await readSetting(p.read, SSL_MODE, p.on, 'ssl', TLS_MODES);
      const least = await readSetting(p.read, MIN_TLS, p.on, 'min_tls_version', TLS_VERSIONS);
      // With TLS off, a lowest version protects nothing. Both are shown, and neither may be read alone.
      const contradiction = mode.items[0] === 'off' && least.items[0] !== undefined && least.items[0] !== '1.0' ? ['contradictory-tls-settings'] : [];
      const setting = (type: string, value: string | undefined, c: Coverage): Control => ({
        // A zone always has these settings, so one that is not found is unknown.
        type, ref: inside(p, type), target: p.ref, state: value === undefined ? 'unknown' : 'observed', reasons: value === undefined ? codes(c) : contradiction, ...(value === undefined ? {} : { value }),
      });
      return {
        controls: [
          setting('tls-mode', mode.items[0], mode.coverage), setting('tls-minimum', least.items[0], least.coverage),
          { type: 'certificate', ref: inside(p, 'certificate'), target: p.ref, state: 'unknown', reasons: ['not-read'] },
        ],
        parts: [...sources(['ssl', mode.coverage], ['min-tls-version', least.coverage]), notRead('certificates')], reads: [mode.coverage, least.coverage], notes: contradiction,
      };
    },

    async waf(p) {
      const all = held(p, 'ruleset'), mine = ids(all);
      const { items, coverage } = await readRulesets(p.read, p.on);
      const controls: Control[] = [], details: Coverage[] = [];
      for (const phase of PHASES) {
        const entries = items.filter((r) => r.phase === phase && r.kind === 'zone');
        const entry = entries[0], resource = entry && all.find((r) => r.providerId === entry.id);
        const show = (state: ControlState, reasons: readonly string[], target = p.ref, facts: Facts = {}): void => { controls.push({ type: 'waf-phase', ref: inside(p, 'phase', phase), target, phase, state, reasons, ...facts }); };
        if (!entry) { const m = missing(coverage); show(m.state, m.reasons); continue; }
        if (entries.length > 1) { show('unknown', ['more-than-one-entry-point']); continue; }
        // The zone is assigned, so this may be said. Whose ruleset it is, or what is in it, may not.
        if (!resource) { show('unknown', ['ruleset-not-assigned']); continue; }
        const target = refOf(p, resource);
        const detail = await readRuleset(p.read, p.on, entry);
        details.push(detail.coverage);
        const rules = detail.items[0];
        // That the ruleset exists says nothing about its rules.
        if (!rules) { show('unknown', ['rules-not-read', ...codes(detail.coverage)], target, { rulesetRef: target }); continue; }
        show('observed', [], target, { rulesetRef: target, rules: rules.length });
        rules.forEach((rule, i) => {
          const run = rule.runs === null ? undefined : items.find((r) => r.id === rule.runs);
          const parent = rule.action !== 'execute' ? null : run && mine.has(run.id) ? 'assigned' : run?.kind === 'managed' ? 'managed' : 'unknown';
          const reasons = [
            ...(rule.id === null || rule.action === 'unknown' || rule.enabled === 'unknown' || rule.matches === 'unknown' || rule.overrides === 'unknown' || (rule.action === 'skip' && rule.skips === null) ? ['rule-not-readable'] : []),
            ...(parent === 'unknown' ? ['parent-policy-not-visible'] : []),
          ];
          controls.push({
            // The place is part of the identity of a rule without an id, so that two of them stay two.
            type: 'waf-rule', ref: inside(p, 'rule', entry.id, rule.id ?? `at ${i}`), target, state: reasons.length ? 'unknown' : 'observed', reasons, phase, position: i + 1, action: rule.action, enabled: rule.enabled, matches: rule.matches,
            ...(rule.overrides === null ? {} : { overrides: rule.overrides }), ...(rule.skips === null ? {} : { skips: rule.skips }),
            ...(parent === null ? {} : { parent, ...(parent === 'assigned' ? { parentRef: refOf(p, all.find((r) => r.providerId === run!.id)!) } : {}) }),
          });
        });
      }
      return {
        controls, reads: [coverage, ...details],
        // What the account applies to all its zones is not in a zone's own list.
        parts: [...sources(['rulesets', coverage], ...(details.length ? [['ruleset-rules', together(details)] as const] : [])), notRead('account-rulesets')],
      };
    },

    async access(p) {
      const all = held(p, 'access-app');
      if (!all.length) return nothing(notRead('access-apps'));
      const { items, coverage } = await readAccessApps(p.read, p.on, ids(all));
      const controls: Control[] = [], details: Coverage[] = [];
      for (const app of each(p, 'access-app', all, items, coverage, ({ id: _id, ...facts }) => facts)) {
        const r = all.find((x) => refOf(p, x) === app.ref)!;
        if (app.state !== 'observed') { controls.push({ ...app, policyCoverage: 'unknown' }); continue; }
        const got = await readAccessPolicies(p.read, p.on, r.providerId);
        details.push(got.coverage);
        const known = failureOf(got.coverage) === null;
        const whole = known && got.coverage.state === 'complete';
        controls.push({ ...app, policyCoverage: whole ? 'complete' : known ? 'partial' : 'unknown', ...(whole ? { policies: got.items.length } : {}), ...(known ? {} : { reasons: ['policies-not-read'] }) });
        const last = Number.MAX_SAFE_INTEGER;
        // Bypass and Service Auth are decided before allow and deny, whatever their precedence says.
        const early = (x: (typeof got.items)[number]): number => (x.decision === 'bypass' || x.decision === 'non_identity' ? 0 : 1);
        const ordered = [...got.items].sort((a, b) => early(a) - early(b) || (a.precedence ?? last) - (b.precedence ?? last) || byText(a.id, b.id));
        ordered.forEach((x, i) => {
          const unordered = x.precedence === null || got.items.some((y) => y !== x && y.precedence === x.precedence);
          const reasons = [...(x.readable ? [] : ['policy-not-readable']), ...(unordered ? ['order-ambiguous'] : []), ...(x.precedence === null ? ['precedence-missing'] : []), ...(whole ? [] : ['policies-incomplete'])];
          controls.push({
            type: 'access-policy', ref: inside(p, 'policy', r.providerId, x.id), target: app.ref, state: x.readable && !unordered ? 'observed' : 'unknown', reasons, position: i + 1, shared: x.shared,
            admits: x.admits, requires: x.requires, excludes: x.excludes, ...(x.decision === null ? {} : { decision: x.decision }),
          });
        });
      }
      return { controls, reads: [coverage, ...details], parts: sources(['access-apps', coverage], ...(details.length ? [['access-policies', together(details)] as const] : [])).concat(notRead('other-access-apps')) };
    },

    async apiShield(p) {
      const all = held(p, 'api-operation');
      // An operation that is listed is known to API Shield. That is not a protection.
      const enforcement: Control = { type: 'api-enforcement', ref: inside(p, 'api-enforcement'), target: p.ref, state: 'unknown', reasons: ['not-read'] };
      if (!all.length) return { ...nothing(notRead('api-operations'), notRead('api-enforcement')), controls: [enforcement] };
      const { items, coverage } = await readApiOperations(p.read, p.on, ids(all));
      return { controls: [...each(p, 'api-operation', all, items, coverage, ({ id: _id, ...facts }) => facts), enforcement], parts: [...sources(['api-operations', coverage]), notRead('other-api-operations'), notRead('api-enforcement')], reads: [coverage] };
    },

    async gateway(p) {
      const all = held(p, 'gateway-rule');
      if (!all.length) return nothing(notRead('gateway-rules'));
      const { items, coverage } = await readGatewayRules(p.read, p.on, ids(all));
      const order = [...items].sort((a, b) => a.precedence - b.precedence || byText(a.id, b.id));
      const position = new Map(order.map((r, i) => [r.id, i + 1]));
      const now = session.options.clock.now();
      const controls = each(p, 'gateway-rule', all, items, coverage, ({ id, precedence, readable, endsAt, over, scheduled, ...facts }) => {
        // One of ours that could not be read may run before this one.
        const reasons = [...(readable && facts.enabled !== 'unknown' ? [] : ['rule-not-readable']), ...(items.some((x) => x.id !== id && x.precedence === precedence) ? ['order-ambiguous'] : []), ...(coverage.state === 'complete' ? [] : ['rules-incomplete'])];
        // An end counts more than a schedule.
        const applies = over || (endsAt !== null && endsAt <= now) ? 'ended' : !readable ? 'unknown' : endsAt !== null ? 'until-its-end' : scheduled ? 'scheduled' : 'always';
        return { ...facts, applies, position: position.get(id)!, reasons, ...(reasons.length ? { state: 'unknown' } : {}) };
      });
      const last = Number.MAX_SAFE_INTEGER;
      return {
        controls: controls.sort((a, b) => ((a['position'] as number | undefined) ?? last) - ((b['position'] as number | undefined) ?? last)), reads: [coverage],
        // Rules of others may run before, between or after these.
        parts: [...sources(['gateway-rules', coverage]), notRead('other-gateway-rules')],
      };
    },
  };

  const inspect: Handler = async (call, scope, read) => {
    const view = call.spec.variant;
    if (!isView(view)) throw unavailable();
    const p = placeOf(scope, read, call.input.target, targetKind(view));
    const risk = call.spec.risk[scope.environment], { policy, session: who, clock } = session.options;
    // Before the first read, and for each page. Otherwise the plain reads of a sensitive view would show a part of it.
    if (risk !== 'R' && policy.authorize(who, digestJson(p.ref), { operationId: call.operation, risk }, clock) !== 'approved') throw unavailable();
    return session.page(call, scope, async (): Promise<Listed> => {
      const { controls, parts, reads, notes = [] } = await VIEW[view](p);
      const failures = reads.map(failureOf);
      const warnings = [...reads.flatMap(codes), ...notes];
      // A provider that says "no" or "not here" leaves scoped unknowns. When nothing answered, or nothing was allowed, there is no snapshot.
      const answered = reads.some((c, i) => failures[i] === null || c.reasons.some((r) => r === 'PROVIDER_DENIED' || r === 'NOT_FOUND'));
      const observedAt = reads.map((c) => c.observedAt);
      if (reads.length && !answered) return { items: [], observedAt, warnings, failure: failures[0]! };
      const time = [...observedAt].sort(byText)[0] ?? isoTime(session.options.clock);
      const contentDigest = digestJson({ view, target: p.ref, parts: parts.map(({ observedAt: _at, ...part }) => part), controls });
      const snapshot: ControlSnapshot = {
        ref: session.refOf(`snapshot ${digestJson([scope, session.options.session.subject, contentDigest, time])}`), view, target: p.ref, project: scope.project, environment: scope.environment, policyRevision: scope.policyRevision,
        observedAt: time, contentDigest, parts, controls,
      };
      snapshots.put(scope, snapshot);
      return { items: controls as readonly JsonObject[], beside: { snapshotRef: snapshot.ref, target: p.ref, parts: parts as Json }, observedAt, warnings };
    });
  };
  return { snapshots, call: (tool, input, signal) => session.call(tool, input, { 'controls.inspect': inspect }, signal) };
}
