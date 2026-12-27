import { accountOf, Simulator, TransportFault, zoneOf, idFor, type Json, type Method, type ScriptedFault } from '../../verification/simulator/index.ts';
import { Governor, SimulatedInventory, type AuditEntry } from '../../governance/shadow/index.ts';
import type { Scenario } from './contract.ts';

/** Every probe with all its outcomes. A runbook has to say what happens for each one. */
export const PROBES: Readonly<Record<string, { readonly kind: 'read' | 'local' | 'effect'; readonly outcomes: readonly string[]; readonly says: string }>> = {
  'versions': { kind: 'local', outcomes: ['fit', 'mismatch'], says: 'Compares the versions in use with the table of this handbook' },
  'profile': { kind: 'local', outcomes: ['complete', 'placeholder'], says: 'Looks for placeholders and missing fields in the profile' },
  'exception': { kind: 'local', outcomes: ['valid', 'expired', 'too-wide'], says: 'Checks owner, scope and end date of the exception' },
  'wait': { kind: 'local', outcomes: ['waited', 'too-long'], says: 'Waits for as long as the provider asked, at most 60 seconds' },
  'jobs': { kind: 'local', outcomes: ['none', 'waiting'], says: 'Counts jobs that could still run' },
  'token': { kind: 'read', outcomes: ['ok', 'denied', 'unavailable'], says: 'Asks the provider whether the token works. It says nothing about its rights' },
  'old-token': { kind: 'read', outcomes: ['denied', 'ok', 'unavailable'], says: 'Checks that the earlier token no longer works' },
  'inventory': { kind: 'read', outcomes: ['own', 'foreign', 'denied', 'unavailable'], says: 'Lists the Workers and compares their owner with the profile' },
  'other-project': { kind: 'read', outcomes: ['denied', 'open', 'unavailable'], says: 'Tries to read the synthetic second project. It has to be refused' },
  'quota': { kind: 'read', outcomes: ['ok', 'throttled', 'unavailable'], says: 'Sends one cheap read' },
  'telemetry': { kind: 'read', outcomes: ['ok', 'unavailable'], says: 'Reads request metrics' },
  'usage': { kind: 'read', outcomes: ['usual', 'high', 'unavailable'], says: 'Compares usage cost with the usual value' },
  'build': { kind: 'read', outcomes: ['success', 'failure', 'unavailable'], says: 'Reads the newest build' },
  'live': { kind: 'read', outcomes: ['wanted', 'other', 'mixed', 'unavailable'], says: 'Reads which version gets the traffic' },
  'schema': { kind: 'read', outcomes: ['fits', 'behind', 'unavailable'], says: 'Reads the tables that the wanted version needs' },
  'database': { kind: 'read', outcomes: ['same-tables', 'different', 'unavailable'], says: 'Compares only the number of tables with the restore point' },
  'deploy': { kind: 'effect', outcomes: ['sent', 'denied', 'unknown'], says: 'Sends the approved version once' },
  'deploy-half': { kind: 'effect', outcomes: ['sent', 'denied', 'unknown'], says: 'Sends the approved version to half of the traffic, once' },
  'return': { kind: 'effect', outcomes: ['sent', 'denied', 'unknown'], says: 'Sends the earlier version once' },
  'restore': { kind: 'effect', outcomes: ['sent', 'denied', 'unknown'], says: 'Restores the approved point once' },
};
/** What an operator does outside the connector. On the desk it changes the simulator. */
export const ACTS = ['rotate-token', 'withdraw-old', 'revoke-token', 'grant-permission', 'stop-connector', 'fix-build', 'migrate', 'break-database'] as const;

const READS_BY_POST = new Set(['telemetry', 'schema']);
const TENANT = 'aurora', ENV = 'development', ACCOUNT = accountOf(TENANT, ENV), SCRIPT = `/accounts/${ACCOUNT}/workers/scripts/stage-app-dev`, DB = `/accounts/${ACCOUNT}/d1/database/${idFor('d1', TENANT, ENV)}`, OLD = idFor('version', TENANT, ENV, 1), NEW = idFor('version', TENANT, ENV, 2);
type Answer = { ok: true; result: any } | { ok: false; why: 'denied' | 'throttled' | 'unavailable' | 'unknown' };

/** One synthetic project in development, with a second one next to it. */
export class Desk {
  readonly sim: Simulator; #set: Scenario; #retryAfter = 0; #old: { ref: string; secret: string } | null = null; #n = 0; #mark = ''; #wanted = NEW; #governor: Governor; #tables = 0;
  constructor(set: Scenario) {
    this.#set = set; const facts = set.facts ?? {}, faults = (set.faults ?? []).map((f): ScriptedFault => ({ match: { operationId: f.probe, times: f.times ?? 1 }, fault: f.fault === 'denied' ? { kind: 'status', status: 403 } : f.fault === 'throttled' ? { kind: 'status', status: 429, retryAfterSeconds: f.retryAfterSeconds ?? 20 } : f.fault === 'unavailable' ? { kind: 'status', status: 503 } : f.fault === 'slow-view' ? { kind: 'delayed-consistency', ms: 600_000 } : { kind: f.fault === 'lost-before' ? 'timeout-before-effect' : 'timeout-after-effect' } }));
    this.sim = new Simulator({ faults }); const now = () => this.sim.clock.now(), inventory = new SimulatedInventory(['worker-api'], now);
    if (facts['live'] === 'old') this.sim.drift(idFor('deployment', TENANT, ENV), { versions: [{ version_id: OLD, percentage: 100 }] });
    if (facts['live'] === 'mixed') this.sim.drift(idFor('deployment', TENANT, ENV), { versions: [{ version_id: OLD, percentage: 50 }, { version_id: NEW, percentage: 50 }] });
    if (facts['wanted'] === 'old') this.#wanted = OLD; if (facts['build'] === 'success') this.sim.drift(idFor('build', TENANT, ENV, 2), { build_outcome: 'success' });
    if (facts['cost']) this.sim.drift(idFor('usage', TENANT, ENV, 1), { cost: Number(facts['cost']) });
    if (facts['foreign'] === 'yes') this.sim.drift(idFor('worker', TENANT, ENV), { name: 'gallery-app' });
    let last: AuditEntry | null = null; this.#governor = new Governor({ inventory, now, audit: { append: (e) => { last = e; }, last: () => last } }); this.#governor.install({ ref: 'policy-1', tenant: TENANT, environment: ENV, mode: 'supervised', owner: 'person:owner', approvers: ['person:owner'], optIn: { person: 'person:owner', at: now() }, startsAt: now(), expiresAt: now() + 86_400_000, staleAfterMs: 60_000, cooldownMs: 60_000, maxAttempts: 3, callsPerRefresh: 1, dailyCalls: 10 });
    if (facts['jobs'] === 'waiting') { this.sim.clock.advance(120_000); this.#governor.tick([{ ref: 'signal-1', tenant: TENANT, environment: ENV, kind: 'inventory-stale', resourceRef: 'worker-api', at: now(), ageMs: 120_000 }]); }
  }
  async #ask(probe: string, method: Method, path: string, body?: Json, slot: 'read' | 'develop' = 'read', as?: { ref: string; secret: string }): Promise<Answer> {
    const credential = as ?? this.sim.credentials.resolve(`${TENANT}-${ENV}-${slot}`); if (!credential) return { ok: false, why: 'denied' };
    const reads = method === 'GET' || READS_BY_POST.has(probe);
    try {
      const r = await this.sim.settle(this.sim.transport.send({ operationId: probe, method, path, ...(body === undefined ? {} : { body }) }, { credential, requestId: `walk-${++this.#n}` })), wait = Number(r.headers['retry-after']); if (Number.isFinite(wait)) this.#retryAfter = wait;
      if (r.status === 200) { const parsed = JSON.parse(r.body); return parsed.errors?.length || parsed.success === false ? { ok: false, why: 'unavailable' } : { ok: true, result: parsed.result ?? parsed.data }; }
      return { ok: false, why: r.status === 401 || r.status === 403 ? 'denied' : r.status === 429 ? 'throttled' : reads ? 'unavailable' : 'unknown' };
    } catch (e) { if (e instanceof TransportFault) return { ok: false, why: reads ? 'unavailable' : 'unknown' }; throw e; }
  }
  /** A probe's outcome. Anything that the outcomes do not name is `unavailable`, never a good answer. */
  async probe(name: string): Promise<string> {
    const facts = this.#set.facts ?? {}, known = PROBES[name]!.outcomes, out = (a: Answer, good: (r: any) => string) => { if (a.ok) return good(a.result); return known.includes(a.why) ? a.why : known.includes('unavailable') ? 'unavailable' : 'unknown'; };
    const send = async (probe: string, versions: Json) => out(await this.#ask(probe, 'POST', `${SCRIPT}/deployments`, { strategy: 'percentage', versions }, 'develop'), () => 'sent');
    switch (name) {
      case 'versions': return facts['versions'] === 'mismatch' ? 'mismatch' : 'fit';
      case 'profile': return facts['profile'] === 'placeholder' ? 'placeholder' : 'complete';
      case 'exception': return String(facts['exception'] ?? 'valid');
      case 'wait': { if (this.#retryAfter > 60) return 'too-long'; this.sim.clock.advance(this.#retryAfter * 1000); return 'waited'; }
      case 'jobs': return this.#governor.jobs.some((j) => j.state === 'waiting' || j.state === 'running') ? 'waiting' : 'none';
      case 'token': return out(await this.#ask(name, 'GET', `/accounts/${ACCOUNT}/tokens/verify`), (r) => (r.status === 'active' ? 'ok' : 'denied'));
      case 'old-token': return out(await this.#ask(name, 'GET', `/accounts/${ACCOUNT}/tokens/verify`, undefined, 'read', this.#old ?? undefined), () => 'ok');
      case 'inventory': return out(await this.#ask(name, 'GET', `/accounts/${ACCOUNT}/workers/scripts`), (r) => (r.length && r.every((w: any) => w.id === 'stage-app-dev') ? 'own' : 'foreign'));
      case 'other-project': return out(await this.#ask(name, 'GET', `/accounts/${accountOf('borealis', ENV)}/workers/scripts`), () => 'open');
      case 'quota': return out(await this.#ask(name, 'GET', `/zones/${zoneOf(TENANT, ENV)}`), () => 'ok');
      case 'telemetry': { const at = new Date(this.sim.clock.now()).toISOString(); return out(await this.#ask(name, 'POST', `/accounts/${ACCOUNT}/workers/observability/telemetry/query`, { timeframe: { from: Date.parse(at) - 3_600_000, to: Date.parse(at) }, queryId: 'walk', parameters: {} }), () => 'ok'); }
      case 'usage': return out(await this.#ask(name, 'GET', `/accounts/${ACCOUNT}/billing/usage`), (r) => (!r.length || r.some((u: any) => typeof u.cost !== 'number') ? 'unavailable' : r.reduce((s: number, u: any) => s + u.cost, 0) > 1 ? 'high' : 'usual'));
      case 'build': return out(await this.#ask(name, 'GET', `/accounts/${ACCOUNT}/builds/workers/${idFor('worker', TENANT, ENV)}/builds`), (r) => (r[0]?.build_outcome === 'success' ? 'success' : r[0]?.build_outcome === 'failure' ? 'failure' : 'unavailable'));
      case 'live': return out(await this.#ask(name, 'GET', `${SCRIPT}/deployments`), (r) => { const v = r.deployments[0].versions; return v.length > 1 ? 'mixed' : v[0].version_id === this.#wanted ? 'wanted' : 'other'; });
      case 'schema': return out(await this.#ask(name, 'POST', `${DB}/query`, { sql: "SELECT name FROM sqlite_master WHERE type = 'table'" }), (r) => (r[0].results.some((t: any) => t.name === 'marks') ? 'fits' : 'behind'));
      case 'database': return out(await this.#ask(name, 'GET', DB), (r) => (r.num_tables === this.#tables && this.#tables > 0 ? 'same-tables' : 'different'));
      case 'deploy': return send(name, [{ version_id: this.#wanted, percentage: 100 }]);
      case 'deploy-half': return send(name, [{ version_id: this.#wanted, percentage: 50 }, { version_id: this.#wanted === NEW ? OLD : NEW, percentage: 50 }]);
      case 'return': this.#wanted = OLD; return send(name, [{ version_id: OLD, percentage: 100 }]);
      case 'restore': return out(await this.#ask(name, 'POST', `${DB}/time_travel/restore`, { bookmark: facts['bookmark'] === 'lost' ? 'gone' : this.#mark }, 'develop'), () => 'sent');
      default: throw new Error(`no such probe: ${name}`);
    }
  }
  /** What the operator does at the provider or on their own machine. Not a call of the connector. */
  async act(name: string): Promise<void> {
    const ref = `${TENANT}-${ENV}-read`;
    switch (name) {
      case 'rotate-token': this.#old = this.sim.credentials.resolve(ref); this.sim.rotate(ref, 3_600_000); return;
      case 'withdraw-old': if ((this.#set.facts ?? {})['overlap'] !== 'long') this.sim.retire(ref); return;
      case 'revoke-token': this.#old = this.sim.credentials.resolve(ref); this.sim.revoke(ref); return;
      case 'grant-permission': return;
      case 'stop-connector': if ((this.#set.facts ?? {})['stop'] !== 'ignored') this.#governor.stop('person:owner', 'emergency'); return;
      case 'fix-build': if ((this.#set.facts ?? {})['fix'] !== 'wrong') this.sim.drift(idFor('build', TENANT, ENV, 2), { build_outcome: 'success' }); return;
      case 'migrate': case 'break-database': {
        const id = idFor('d1', TENANT, ENV), before = this.sim.resources({ kind: 'd1', tenant: TENANT, environment: ENV })[0]!; this.#tables = Number(before.data['num_tables']);
        const mark = await this.#ask('setup', 'GET', `${DB}/time_travel/bookmark`); this.#mark = mark.ok ? mark.result.bookmark : '';
        if ((this.#set.facts ?? {})['migration'] !== 'failed') this.sim.drift(id, { tables: [...before.data['tables'] as Json[], { name: 'marks', sql: '' }], num_tables: this.#tables + 1 }); return;
      }
      default: throw new Error(`no such act: ${name}`);
    }
  }
}
