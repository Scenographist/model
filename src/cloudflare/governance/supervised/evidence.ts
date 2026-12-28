/**
 * The evidence of #107 from what exists: `metrics.query` and `worker.inspect` (through
 * `factsFromTools`), the state that the executors read, and the ledger of #84. Nothing is
 * filled in. What no source can say is named as missing, and then only a person decides.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JournalPlanStore } from '../../architecture/broker-release/host/index.ts';
import type { HostedChanges } from '../../changes/hosted/index.ts';
import type { ChangePlan, Kind } from '../../changes/planner/index.ts';
import { type Entry, type Ledger, undone } from '../../identity/audit/index.ts';
import type { TrustedSession } from '../../identity/profile/index.ts';
import type { Facts, Window } from '../../signals/incident-evidence/facts.ts';
import type { Alert, Change, EvidencePort, Incident, Observation, Service } from '../response/index.ts';
import type { Metrics } from './repair.ts';

/** One resource. Evidence knows it by name only. */
export interface KnownResource {
  readonly name: string;
  readonly kind: Kind;
  /** The handle in the plans of this project. */
  readonly targetRef: string;
  /** The handle in the answers of the tools, or null when they do not measure it. */
  readonly factsRef: string | null;
  readonly dependsOn?: readonly string[];
  /**
   * A state that the host saw and accepted, and when. No list shows who else changed a queue, so without it nothing is known about
   * the time before our first change. After a change by somebody else, a person accepts the state that is there by a new one.
   */
  readonly accepted?: { readonly digest: string; readonly at: number };
}
export interface EvidenceOptions {
  readonly clock: Clock;
  readonly resources: readonly KnownResource[];
  /** What the monitoring of the host reported. It is not asked for by an agent. */
  readonly alerts: (ref: string) => Alert | null;
  readonly windows: (ref: string) => Window | null;
  /** `factsFromTools` for the release that these resources belong to. */
  readonly facts: (window: Window) => Promise<Pick<Facts, 'buckets' | 'changes'> | null>;
  readonly hosted: HostedChanges;
  readonly plans: JournalPlanStore;
  readonly ledger: Ledger;
  /** A session of the host that may read these resources. */
  readonly reader: () => TrustedSession;
}
const DAY = 86_400_000;
/** What was read counts for this long. After that it is as if it had not been read. */
export const MAX_READ_AGE_MS = 60_000;
/** A deployment that the provider lists belongs to a change of ours only when it is this close to it. */
const NEAR_MS = 120_000;
/** The name of a state in the evidence. It says nothing about the state, and the host has to know what it stands for. */
export const stateName = (digest: string): string => `state-${digest.slice(0, 16)}`;
const nameOf = (what: string, value: unknown): string => `${what}-${digestJson(value).slice(0, 16)}`;

type Unavailable = 'metrics' | 'logs' | 'changes';
interface Read { readonly at: number; readonly from: number; readonly observations: readonly Observation[]; readonly changes: readonly Change[]; /** The list of changes is complete from here on. */ readonly since: number; readonly services: readonly Service[]; readonly unavailable: readonly Unavailable[] }

export class ConnectedEvidence implements EvidencePort, Metrics {
  readonly #o: EvidenceOptions;
  readonly #byFacts: ReadonlyMap<string, KnownResource>;
  #read: Read | null = null;
  #turn = 0;
  constructor(options: EvidenceOptions) {
    this.#o = options;
    this.#byFacts = new Map(options.resources.flatMap((r) => (r.factsRef === null ? [] : [[r.factsRef, r] as const])));
    if (new Set(options.resources.map((r) => r.name)).size !== options.resources.length) throw new TypeError('two resources have the same name');
  }

  /** Reads every source. A source that fails is missing afterwards. The answer of an older call never replaces a newer one. */
  async refresh(): Promise<void> {
    const turn = ++this.#turn, at = this.#o.clock.now(), from = at - DAY;
    const [facts, services] = await Promise.all([this.#o.facts({ from, to: at }).catch(() => null), this.#services()]);
    const metrics = this.#observations(facts), changes = this.#changes(facts, services, from, at);
    // There is no reader of logs here, and a missing log is not a quiet one.
    if (turn === this.#turn) this.#read = { at, from, services, observations: metrics ?? [], changes: changes?.list ?? [], since: changes?.since ?? Infinity, unavailable: ['logs', ...(metrics ? [] : ['metrics' as const])] };
  }
  #now(): Read | null { const r = this.#read, age = r && this.#o.clock.now() - r.at; return age !== null && age >= 0 && age <= MAX_READ_AGE_MS ? r : null; }

  // ---- What the workflow asks ---------------------------------------------

  alert(ref: string): Alert | null { return this.#o.alerts(ref); }
  window(ref: string): Window | null { return this.#o.windows(ref); }
  services(environment: string): readonly Service[] { return environment === this.#o.ledger.environment ? this.#now()?.services ?? [] : []; }
  evidence(environment: string, from: number, to: number): ReturnType<EvidencePort['evidence']> {
    const r = environment === this.#o.ledger.environment ? this.#now() : null;
    if (!r || from < r.from) return { observations: [], logs: [], changes: [], unavailable: ['metrics', 'logs', 'changes'] };
    const within = (x: { at: number }): boolean => x.at >= from && x.at <= to;
    return { observations: r.observations.filter(within), logs: [], changes: r.changes.filter(within), unavailable: [...r.unavailable, ...(from < r.since ? ['changes' as const] : [])] };
  }
  /** The values since a repair, in steps as fine as the source has them. It reads the live state again as well. */
  async after(incident: Incident, from: number): Promise<{ readonly observations: readonly Observation[]; readonly unavailable: readonly string[] }> {
    const to = this.#o.clock.now(), [facts] = await Promise.all([this.#o.facts({ from: Math.max(from, to - DAY), to }).catch(() => null), this.refresh()]), all = this.#observations(facts);
    return all === null ? { observations: [], unavailable: ['metrics'] } : { observations: all.filter((o) => o.environment === incident.environment && o.at > from && o.at <= to), unavailable: [] };
  }

  // ---- What the sources say -----------------------------------------------

  async #services(): Promise<Service[]> {
    const { hosted, reader, resources, ledger } = this.#o;
    const read = await Promise.all(resources.map(async (r): Promise<Service[]> => {
      try {
        const s = await hosted.for(reader()).observer.read(r.targetRef, r.kind);
        // A state with something that nobody knows is not a state to return to or to compare with.
        return s.state === 'present' && s.complete && !s.unknownFields.length ? [{ ref: r.name, environment: ledger.environment as Service['environment'], kind: r.kind.replace('.', '-'), dependsOn: r.dependsOn ?? [], stateDigest: s.digest }] : [];
      } catch { return []; }
    }));
    return read.flat();
  }

  /** Null when the numbers are not all there. */
  #observations(facts: Pick<Facts, 'buckets'> | null): Observation[] | null {
    if (facts?.buckets.state !== 'read' || facts.buckets.more) return null;
    const { items, through } = facts.buckets, environment = this.#o.ledger.environment as Observation['environment'];
    return items.flatMap((b) => {
      const r = this.#byFacts.get(b.resourceRef);
      if (!r || !(b.to <= through)) return [];
      const one = (metric: Observation['metric'], value: number): Observation => ({ ref: nameOf('value', [r.name, metric, b.to]), environment, resourceRef: r.name, metric, at: b.to, value, baseline: null });
      return [
        ...(b.backlog === null ? [] : [one('queue-backlog', b.backlog)]), ...(b.requests === null ? [] : [one('requests', b.requests)]),
        // Without a request nothing failed and nothing worked either.
        ...(b.requests !== null && b.requests > 0 && b.errors !== null ? [one('error-rate', b.errors / b.requests)] : []),
      ];
    });
  }

  /** The changes of this project from its ledger. Null when another one may have happened that it does not know. */
  #changes(facts: Pick<Facts, 'changes'> | null, services: readonly Service[], from: number, at: number): { readonly list: Change[]; readonly since: number } | null {
    const { ledger, plans, resources } = this.#o, environment = ledger.environment as Change['environment'], out: Change[] = [];
    if (ledger.halted) return null;
    const own = new Map<string, { readonly plan: ChangePlan; readonly at: number }[]>();
    for (const auditId of new Set(ledger.records.filter((l) => l.event === 'started').map((l) => l.auditId))) {
      const e = ledger.entry(auditId), plan = e?.facts.planRefDigest ? plans.byRefDigest(e.facts.planRefDigest) : null, r = plan && resources.find((x) => x.targetRef === plan.target.ref);
      // A change whose plan is lost could be about any of these resources.
      if (!e?.startedAt || !plan) return null;
      if (!r) continue;
      const how = became(e);
      if (how === 'unknown') return null;
      if (how === 'no') continue;
      const at = Date.parse(e.startedAt), kind = plan.target.kind === 'd1.migrations' ? 'migration' : plan.action === 'rollback' ? 'rollback' : plan.target.kind.endsWith('.deployment') ? 'release' : 'configuration';
      own.set(r.name, [...(own.get(r.name) ?? []), { plan, at }]);
      out.push({ ref: nameOf('change', auditId), environment, resourceRef: r.name, at, kind, releaseRef: kind === 'release' ? stateName(plan.afterDigest) : null, previousRef: plan.action === 'create' ? null : stateName(plan.beforeDigest), beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest });
    }
    let since = 0;
    for (const r of resources) since = Math.max(since, this.#connectedSince(r, own.get(r.name) ?? [], services.find((s) => s.ref === r.name)?.stateDigest, from));
    if (since === Infinity) return null;
    if (resources.some(isListed)) {
      // An old list says nothing about what came after it.
      if (facts?.changes.state !== 'read' || facts.changes.more || !(facts.changes.through >= at - MAX_READ_AGE_MS)) return null;
      for (const d of facts.changes.items) {
        const r = this.#byFacts.get(d.resourceRef), list = own.get(r?.name ?? '') ?? [], i = list.findIndex((o) => Math.abs(o.at - d.at) <= NEAR_MS);
        if (i < 0) return null;
        // Each change of ours explains one deployment.
        own.set(r!.name, list.toSpliced(i, 1));
      }
    }
    return { list: out.filter((c) => c.at >= from), since };
  }
  /**
   * Since when every change of this resource is one of ours, or Infinity. Each has to begin where the one before ended, and the
   * last one has to have left what is there now. Where that breaks, somebody else was here, and nobody knows when.
   */
  #connectedSince(r: KnownResource, own: readonly { readonly plan: ChangePlan; readonly at: number }[], live: string | undefined, from: number): number {
    // The provider lists deployments, so for them only the time of the list has to connect.
    const listed = isListed(r), { accepted } = r, all = [...own.map(({ plan, at }) => ({ at, before: plan.beforeDigest, after: plan.afterDigest })), ...(accepted ? [{ at: accepted.at, before: accepted.digest, after: accepted.digest }] : [])].filter((e) => !listed || e.at >= from).sort((a, b) => a.at - b.at);
    if (live === undefined) return Infinity;
    if (!all.length) return listed ? 0 : Infinity;
    if (all.at(-1)!.after !== live) return Infinity;
    let i = all.length - 1;
    while (i > 0 && all[i - 1]!.after === all[i]!.before) i--;
    return i === 0 && listed ? 0 : all[i]!.at;
  }
}

const isListed = (r: KnownResource): boolean => r.factsRef !== null && r.kind.endsWith('.deployment');
const became = (e: Entry): 'yes' | 'no' | 'unknown' => (e.status === 'succeeded' || (e.status === 'reconciled' && e.outcome === 'applied') ? 'yes' : undone(e) ? 'no' : 'unknown');
