/**
 * One release or one recovery of a service, from the decision to a verified end.
 *
 * A case never sends anything by itself. It says which change comes next, and
 * that change runs through the planner with its own plan and its own approval.
 * Afterwards `look` reads what is there, and only a separate probe with enough
 * good numbers makes a release healthy. A bad or late one ends the case. Going
 * back is another case, which a person has to approve again.
 */
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, validate, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { object, REF } from '../../architecture/catalog/index.ts';
import { simulatedEvidence, type HealthReceipt, type IdentityReceipt, type RollbackReceipt, type SimulatedEvidence } from '../dev-release/index.ts';
import {
  holds, iso, OPEN_STATES, operationOf, parseTime, refFor, resume, stateDigest, valueProblems, type ApplyContext, type ChangePlan, type EffectPorts, type Entry, type Environment, type Evidence, type Guard, type Kind, type Locks, type Value, QUIET_MS,
} from '../planner/index.ts';
import { mainFirst, splitText, webRef, type Deployed, type RecoveryAdapter, type ServiceDirectory } from './adapter.ts';
import {
  assessPromotion, assessRollback, assessServing, comesBack, findingsOf, firstBack, judge, needsOf, packageProblems, rollbackCoverage, rollbackReceipt,
  type Coverage, type Finding, type FindingCode, type Limits, type Live, type Need, type Package, type Probe, type Scope, type StoredState, type Target, type Verdict, type VersionFacts,
} from './rules.ts';

export const CASE_SCHEMA_ID = 'sceno.cloudflare.recovery-case/v1';
export const KNOWN_GOOD_ID = 'sceno.cloudflare.known-good/v1';
export const RECEIPT_ID = 'sceno.cloudflare.recovery-receipt/v1';
export const PURPOSES = ['verify', 'promote', 'rollback'] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Side = 'worker' | 'web';
export interface Pair { readonly api: string; readonly web: string }

/** A pair that a finished case found healthy. Nothing else makes one. */
export interface KnownGood {
  readonly schema: typeof KNOWN_GOOD_ID; readonly evidence: 'simulated'; readonly ref: string; readonly environment: Environment; readonly workerTarget: string; readonly webTarget: string; readonly commits: Pair;
  readonly versionRef: string; readonly apiArtifact: string; readonly versionDigest: string; readonly releaseRef: string; readonly webArtifact: string; readonly healthDigest: string; readonly caseRef: string; readonly verifiedAt: string; readonly expiresAt: string; readonly digest: string;
}
export const soundKnownGood = (k: KnownGood | null, ref: string): k is KnownGood => { if (!k || k.ref !== ref || k.schema !== KNOWN_GOOD_ID) return false; const { ref: _ref, digest, ...body } = k; return digestJson(body) === digest && refFor('good', body) === ref; };
/** The planner wants evidence about the very resource that goes back, so a pair gives one handle for each side. */
export const evidenceRef = (knownGoodRef: string, side: Side): string => `${knownGoodRef}-${side}`;
/** Known pairs as the planner's evidence. Everything else comes from `others`. */
export const releaseEvidence = (store: Pick<KnownGoodStore, 'get'>, others: EffectPorts['evidence']): EffectPorts['evidence'] => ({
  async get(ref: string): Promise<Evidence | null> {
    const m = /^(ref_good-.+)-(worker|web)$/.exec(ref);
    if (!m) return others.get(ref);
    const k = await store.get(String(m[1]));
    return soundKnownGood(k, String(m[1])) ? { ref, kind: 'release', subjectRef: m[2] === 'web' ? k.webTarget : k.workerTarget, environment: k.environment, verified: true, expiresAt: k.expiresAt } : null;
  },
});

export interface Step {
  readonly side: Side;
  /** A frontend goes out through the product's own command, which uploads files first. A person runs it. */
  readonly by: 'tool' | 'person';
  readonly action: 'deploy' | 'rollback';
  readonly value: Value;
  readonly digest: string;
  /** What has to be true before the next step. */
  readonly gate: 'none' | 'traffic' | 'release';
}
export interface Packet {
  readonly purpose: Purpose; readonly scope: Scope; readonly environment: Environment; readonly workerTarget: string; readonly webTarget: string; readonly from: Pair | null; readonly to: Pair | null;
  readonly versionRef: string | null; readonly knownGoodRef: string | null; readonly start: { readonly worker: string; readonly web: string }; readonly steps: readonly Step[]; readonly findings: readonly Finding[]; readonly needs: readonly Need[];
  /** What a rollback of this promotion could do. */
  readonly coverage: Coverage | null; readonly rollback: RollbackReceipt | null; readonly identities: { readonly api: IdentityReceipt; readonly web: IdentityReceipt } | null; readonly limits: Limits; readonly incident: Incident | null;
}
export interface Incident { readonly ref: string; readonly startedAt: string }
export interface Try { readonly step: number; readonly planRef: string; readonly entryRef: string; readonly code: string; readonly at: string }
export type CaseStatus = 'open' | 'halted' | 'failed' | 'verified';
export interface RecoveryCase {
  readonly schema: typeof CASE_SCHEMA_ID; readonly ref: string; readonly revision: number; readonly packet: Packet; readonly packetDigest: string; readonly status: CaseStatus; readonly code: string;
  /** Steps that were seen. */
  readonly done: number; readonly passed: number;
  /** When the last step was seen. Health is measured from there. */
  readonly since: string;
  /** The deployment of the Worker that served then, or right before our last change. Everything newer is ours or a stranger's. */
  readonly deployment: string;
  /** Since when the next step could be approved. A plan from before that does not know how the last one went. */
  readonly readyAt: string;
  /** Since when the service shows neither the last step nor the next one. */
  readonly oddSince: string | null;
  readonly running: string | null; readonly tries: readonly Try[]; readonly entries: readonly string[]; readonly needs: readonly Need[]; readonly history: readonly { readonly code: string; readonly status: CaseStatus; readonly at: string }[]; readonly receipt: RecoveryReceipt | null;
}
export interface RecoveryReceipt {
  readonly schema: typeof RECEIPT_ID; readonly evidence: 'simulated'; readonly caseRef: string; readonly packetDigest: string; readonly purpose: Purpose; readonly scope: Scope; readonly environment: Environment;
  readonly identity: { readonly api: IdentityReceipt; readonly web: IdentityReceipt }; readonly health: HealthReceipt; readonly rollback: RollbackReceipt | null; readonly productEvidence: readonly SimulatedEvidence[]; readonly entries: readonly string[];
  readonly knownGood: KnownGood; readonly recovery: { readonly startedAt: string; readonly tookMs: number; readonly limitMs: number; readonly inTime: boolean } | null; readonly verifiedAt: string; readonly digest: string;
}

export interface CaseStore {
  get(ref: string): Promise<RecoveryCase | null>;
  /** Refuses unless `revision` is one more than what is stored, and refuses a second open case for one Worker. */
  save(next: RecoveryCase): Promise<void>;
  open(workerTarget: string): Promise<RecoveryCase | null>;
  /** The earliest start that any case of this Worker has given for an incident. */
  incidentStart(workerTarget: string, incidentRef: string): Promise<string | null>;
  /** The case, open or not, that ran this plan. */
  byPlan(workerTarget: string, planRef: string): Promise<RecoveryCase | null>;
}
export interface KnownGoodStore { get(ref: string): Promise<KnownGood | null>; put(k: KnownGood): Promise<void> }
/** A person's own words about the risks of one plan. */
export interface CaseConfirmation { readonly planRef: string; readonly caseRef: string; readonly codes: readonly string[]; readonly principalRef: string; readonly principalKind: 'human'; readonly at: string }
/**
 * What a person saw at the provider when a change neither shows nor disappears.
 * `live` is the state they looked at, so an older look settles nothing.
 */
export interface Settlement { readonly planRef: string; readonly caseRef: string; readonly live: { readonly worker: string; readonly web: string }; readonly principalRef: string; readonly principalKind: 'human'; readonly at: string }
export interface RecoveryPorts extends ApplyContext {
  readonly adapter: RecoveryAdapter; readonly directory: ServiceDirectory; readonly cases: CaseStore; readonly knownGood: KnownGoodStore; readonly locks: Locks;
  readonly packages: { get(commit: string): Promise<Package | null> };
  /** What the database has applied and which classes are live. Null when nobody knows. */
  readonly state: { read(workerTarget: string): Promise<StoredState | null> };
  readonly assets: { missing(webTarget: string, releaseRef: string, paths: readonly string[]): Promise<readonly string[] | null> };
  readonly probe: { look(q: { readonly caseRef: string; readonly workerTarget: string; readonly webTarget: string; readonly versionRef: string; readonly since: string }): Promise<Probe | null> };
  readonly limits: { current(environment: Environment): Promise<Limits | null> };
  readonly confirmations: { get(planRef: string): Promise<CaseConfirmation | null> };
  readonly settlements: { get(planRef: string): Promise<Settlement | null> };
}

export const MAX_TRIES = 3;
/** One old answer is not yet a release by somebody else. */
export const ODD_MS = 60_000;
const number = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum });
const DAY = 86_400_000;
export const LIMITS_SCHEMA: Schema = object({
  revision: { type: 'string', pattern: '^[0-9a-f]{64}$' }, stages: { type: 'array', items: number(1, 100), minItems: 1, maxItems: 6, uniqueItems: true }, soakMs: number(60_000, DAY), healthMs: number(60_000, 2 * DAY), recoveryMs: number(60_000, DAY), knownGoodMs: number(DAY, 30 * DAY),
  minRequests: number(1, 1_000_000_000), maxErrorPpm: number(0, 200_000), maxP95Ms: number(1, 60_000), maxOldClientErrorPpm: number(0, 200_000),
});
const goodLimits = (l: Limits | null): l is Limits => l !== null && validate(LIMITS_SCHEMA, l).valid && l.stages.at(-1) === 100 && l.stages.every((s, i) => s > (l.stages[i - 1] ?? 0)) && l.healthMs > l.soakMs;

async function packageOf(commit: string | null, ports: Pick<RecoveryPorts, 'packages'>): Promise<Package | null> {
  if (commit === null) return null;
  const p = await ports.packages.get(commit);
  return p && !packageProblems(p, commit).length ? p : null;
}
interface Seen { readonly live: Live; readonly start: { readonly worker: string; readonly web: string }; readonly from: Pair | null; readonly trail: readonly Deployed[] }
/** Everything that serves now, with the package of each part where one is known. */
async function capture(workerTarget: string, webTarget: string, ports: RecoveryPorts): Promise<Seen> {
  const traffic = await ports.adapter.traffic(workerTarget);
  const site = await ports.adapter.site(webTarget);
  const versions = [];
  for (const v of traffic.versions) {
    const pkg = v.facts.unknownFields.includes('/sourceCommit') ? null : await packageOf(String(v.facts.value['sourceCommit']), ports);
    versions.push({ ...v, pkg: pkg?.api.artifactDigest === v.facts.value['artifactDigest'] ? pkg : null });
  }
  const web = await packageOf(site.commit, ports);
  const pkg = web?.web.artifactDigest === site.value['artifactDigest'] ? web : null;
  const missing = pkg ? await ports.assets.missing(webTarget, site.releaseRef, pkg.web.assets).catch(() => null) : null;
  const live: Live = { versions, web: { facts: { ...site, missing }, pkg }, state: await ports.state.read(workerTarget).catch(() => null) };
  const top = versions[0]?.pkg;
  return { live, start: { worker: stateDigest('worker.deployment', traffic.value), web: stateDigest('pages.deployment', site.value) }, trail: traffic.trail, from: top && pkg ? { api: top.commit, web: pkg.commit } : null };
}

/** The state in which a step leaves both sides. Step 0 is what was there when the case was opened. */
function expected(p: Packet, done: number): { worker: string; web: string } {
  const last = (side: Side): string => p.steps.slice(0, done).filter((s) => s.side === side).at(-1)?.digest ?? p.start[side];
  return { worker: last('worker'), web: last('web') };
}
const kindOf = (side: Side): Kind => (side === 'worker' ? 'worker.deployment' : 'pages.deployment');
const step = (side: Side, by: Step['by'], action: Step['action'], value: Value): Omit<Step, 'gate'> => ({ side, by, action, value, digest: stateDigest(kindOf(side), value) });

/** What a version is now, if traffic can be sent to it. One may still serve when that is no longer so. */
async function wayBack(workerTarget: string, versionRef: string, live: Live, ports: RecoveryPorts): Promise<VersionFacts | null> {
  const serves = live.versions.find((v) => v.facts.versionRef === versionRef);
  return serves ? (serves.reachable ? serves.facts : null) : ports.adapter.version(workerTarget, { versionRef });
}
const versionsOf = (s: Step | Omit<Step, 'gate'>): readonly { readonly versionRef: string; readonly percentage: number }[] => (s.side === 'worker' ? s.value['versions'] as never : []);
/** Whether a step keeps a version that no traffic can be sent to any more. */
const cannotKeep = (s: Step | undefined, live: Live): boolean => s !== undefined && live.versions.some((v) => !v.reachable && versionsOf(s).some((x) => x.versionRef === v.facts.versionRef));
/**
 * What happened to the Worker since a known deployment. `gone`: that one is no longer in the list, so many others followed it.
 * `foreign`: something served that is neither what was there nor `wanted`.
 */
function since(trail: readonly Deployed[], from: string, wanted: string | null = null): { newer: readonly Deployed[]; gone: boolean; foreign: boolean; moved: boolean } {
  const at = trail.findIndex((d) => d.ref === from);
  const newer = at < 0 ? trail : trail.slice(0, at);
  return { newer, gone: at < 0, foreign: at < 0 || newer.some((d) => d.split !== trail[at]?.split && d.split !== wanted), moved: at >= 0 && trail[0]?.split !== trail[at]?.split };
}

interface Question { readonly purpose: Purpose; readonly scope: Scope; readonly workerTarget: string; readonly webTarget: string; readonly to: Pair | null; /** The version that was approved. Null while the case is being opened. */ readonly versionRef: string | null; readonly known: KnownGood | null; /** A release that ends an incident. */ readonly fix: boolean }
interface Answer { readonly codes: readonly FindingCode[]; readonly target: Target | null; readonly to: Pair | null; readonly coverage: Coverage | null }
/** Reads what the wanted pair is now and compares it with what serves. The guard asks it again right before a change. */
async function weigh(q: Question, seen: Seen, ports: RecoveryPorts): Promise<Answer> {
  const { live } = seen;
  if (q.purpose === 'verify') return { codes: assessServing(live, q.purpose), target: null, to: seen.from, coverage: null };
  const to = q.scope === 'worker-only' && q.to && live.web?.pkg ? { api: q.to.api, web: live.web.pkg.commit } : q.to;
  const [api, web] = [await packageOf(to?.api ?? null, ports), await packageOf(to?.web ?? null, ports)];
  if (!api || !web || !to) throw new Refusal('PACKAGE_UNKNOWN', 'the registry has no sound record of this release');
  const known = q.known;
  const expired = !known || parseTime(known.expiresAt) <= ports.clock.now();
  if (q.purpose === 'promote') {
    const version = await ports.adapter.version(q.workerTarget, q.versionRef === null ? { commit: api.commit, artifactDigest: api.api.artifactDigest } : { versionRef: q.versionRef });
    const target: Target = { api, web, version, release: null };
    const [backApi, backWeb] = [await packageOf(known?.commits.api ?? null, ports), await packageOf(known?.commits.web ?? null, ports)];
    // The packages may fit and the version still be gone, or lack a secret that changed since.
    const back = known && backApi ? await wayBack(q.workerTarget, known.versionRef, live, ports) : null;
    const coverage = backApi && backWeb && !expired && comesBack(back, backApi, version) && digestJson(back?.value) === known?.versionDigest ? rollbackCoverage({ api, web }, { api: backApi, web: backWeb }, live.web?.facts.missing?.length === 0) : 'none';
    const serving = known !== null && live.versions.some((v) => v.facts.versionRef === known.versionRef) && live.web?.facts.releaseRef === known.releaseRef;
    return { codes: [...assessPromotion(live, target, coverage, q.fix), ...(expired && !q.fix ? ['NOT_KNOWN_GOOD' as const] : []), ...(serving || q.fix ? [] : ['BASELINE_NOT_SERVING' as const])], target, to, coverage };
  }
  if (!known) throw new Refusal('NOT_KNOWN_GOOD', 'a rollback goes to a pair that was verified before');
  const version = await ports.adapter.version(q.workerTarget, { versionRef: known.versionRef });
  let release = live.web?.facts ?? null;
  if (to.web !== live.web?.pkg?.commit) {
    const found = await ports.adapter.release(q.webTarget, known.releaseRef);
    release = found && { ...found, missing: await ports.assets.missing(q.webTarget, found.releaseRef, web.web.assets).catch(() => null) };
  }
  const target: Target = { api, web, version, release };
  const changed = version !== null && (version.value['artifactDigest'] !== known.apiArtifact || digestJson(version.value) !== known.versionDigest);
  return { codes: [...assessRollback(live, target, q.scope), ...(changed ? ['VERSION_CHANGED' as const] : []), ...(expired ? ['NOT_KNOWN_GOOD' as const] : [])], target, to, coverage: null };
}

function plannedSteps(purpose: Purpose, live: Live, target: Target | null, limits: Limits, project: string): Step[] {
  const top = live.versions.find((v) => v.facts.versionRef !== target?.version?.versionRef) ?? live.versions[0];
  if (!target?.version || !top || !live.web) return [];
  const { versionRef, value } = target.version;
  const worker = value['worker'];
  const whole: Value = { worker, versions: [{ versionRef, percentage: 100 }], artifactDigest: value['artifactDigest'] };
  const same = live.versions.length === 1 && top.facts.versionRef === versionRef;
  const site: Value = { project, releaseRef: webRef(project, target.web.commit, target.web.web.artifactDigest), artifactDigest: target.web.web.artifactDigest, buildId: target.web.identity.build.buildId, apiWorker: worker };
  const sameSite = stateDigest('pages.deployment', site) === stateDigest('pages.deployment', live.web.facts.value);
  const list: Omit<Step, 'gate'>[] = [];
  if (purpose === 'promote') {
    if (!same) {
      // A fix may find its version with a share already. That share is the first stage, and has to prove itself like any other.
      const share = live.versions.find((v) => v.facts.versionRef === versionRef)?.percentage ?? 0;
      for (const s of share ? [share, ...limits.stages.filter((x) => x > share)] : limits.stages) {
        const old = { versionRef: top.facts.versionRef, percentage: 100 - s };
        const versions = mainFirst([{ versionRef, percentage: s }, ...(old.percentage ? [old] : [])]);
        list.push(step('worker', 'tool', 'deploy', { worker, versions, artifactDigest: versions[0]?.versionRef === versionRef ? value['artifactDigest'] : top.facts.value['artifactDigest'] }));
      }
    }
    if (!sameSite) list.push(step('web', 'person', 'deploy', site));
  } else {
    if (!same) list.push(step('worker', 'tool', 'rollback', whole));
    if (!sameSite) list.push(step('web', 'tool', 'rollback', site));
    if (firstBack(live, target) === 'web') list.reverse();
  }
  return list.map((s, i) => ({ ...s, gate: i === list.length - 1 ? 'release' : purpose === 'promote' ? 'traffic' : 'none' }));
}

export interface OpenInput {
  readonly purpose: Purpose; readonly workerTarget: string;
  /** The pair that goes out. Only for `promote`. */
  readonly candidate?: Pair;
  /** Where a promotion could go back to, or where a rollback goes. */
  readonly knownGoodRef?: string;
  readonly scope?: Scope;
  readonly incident?: Incident;
}
const HANDLE = object({ ref: REF });
/**
 * Decides whether a release or a rollback may start, and writes the decision
 * down. A refused one is kept as `halted`, with what a person has to do instead.
 * It only reads.
 */
export async function openCase(given: OpenInput, ports: RecoveryPorts): Promise<RecoveryCase> {
  const q = structuredClone(given);
  const now = ports.clock.now();
  const deny = (code: string, why: string): never => { throw new Refusal(code, why); };
  if (!PURPOSES.includes(q.purpose) || (q.purpose === 'promote') !== (q.candidate !== undefined) || (q.purpose === 'verify') !== (q.knownGoodRef === undefined) || (q.purpose !== 'rollback' && q.scope !== undefined)) deny('INPUT_INVALID', 'these fields do not belong together');
  if (q.candidate && ![q.candidate.api, q.candidate.web].every((c) => /^[0-9a-f]{40}$/.test(c))) deny('INPUT_INVALID', 'a release is named by its commits');
  if (q.scope !== undefined && !['paired', 'worker-only'].includes(q.scope)) deny('INPUT_INVALID', 'no such scope');
  const { incident } = q;
  if (q.purpose === 'rollback' ? incident === undefined : q.purpose === 'verify' && incident !== undefined) deny('INCIDENT_MISSING', 'a rollback belongs to an incident, and a check does not');
  if (incident && !(validate(HANDLE, { ref: incident.ref }).valid && parseTime(incident.startedAt) <= now)) deny('INPUT_INVALID', 'the incident has no valid start');
  const e = await ports.directory.find(q.workerTarget);
  if (!e || e.workerTarget !== q.workerTarget) throw new Refusal('TARGET_UNKNOWN', 'no such service');
  const limits = await ports.limits.current(e.environment);
  if (!goodLimits(limits)) throw new Refusal('LIMITS_MISSING', 'nobody approved limits for this environment');
  let known: KnownGood | null = null;
  if (q.knownGoodRef !== undefined) {
    known = await ports.knownGood.get(q.knownGoodRef);
    if (!soundKnownGood(known, q.knownGoodRef) || known.workerTarget !== e.workerTarget || known.webTarget !== e.webTarget || known.environment !== e.environment) throw new Refusal('NOT_KNOWN_GOOD', 'no verified release of this service has this handle');
  }
  // All of this is known here, so nobody outside is asked before it is right.
  const pair = q.candidate ?? known?.commits ?? null;
  if (pair && !(await packageOf(pair.api, ports) && await packageOf(pair.web, ports))) deny('PACKAGE_UNKNOWN', 'the registry has no sound record of this release');
  if (known && !(q.purpose === 'promote' && incident) && parseTime(known.expiresAt) <= now) deny('NOT_KNOWN_GOOD', 'that release was verified too long ago; verify it again, or fix forward');
  // An incident keeps its first start, however often somebody opens a case for it.
  const first = incident ? await ports.cases.incidentStart(e.workerTarget, incident.ref) : null;
  const other = await ports.cases.open(e.workerTarget);
  if (other) {
    await settled(other, ports);
    // An incident goes before everything. Otherwise only a case that changed nothing yet makes room, and never a rollback.
    const idle = other.running === null && other.done === 0 && !other.tries.length && other.packet.purpose !== 'rollback';
    if (!incident && !idle) deny('CASE_OPEN', 'another case of this service is open');
  }
  const scope = q.scope ?? 'paired';
  const seen = await capture(e.workerTarget, e.webTarget, ports).catch((): never => { throw new Refusal('UNREADABLE', 'the service cannot be read now'); });
  const a = await weigh({ purpose: q.purpose, scope, workerTarget: e.workerTarget, webTarget: e.webTarget, to: q.candidate ?? known?.commits ?? null, versionRef: null, known, fix: q.purpose === 'promote' && incident !== undefined }, seen, ports)
    .catch((error: unknown): never => { throw error instanceof Refusal ? error : new Refusal('UNREADABLE', 'the service cannot be read now'); });
  const steps = plannedSteps(q.purpose, seen.live, a.target, limits, e.projectName);
  // The planner replaces only what it can name.
  const begun = q.purpose === 'promote' && steps[0]?.side === 'worker' && steps[0].digest === seen.start.worker ? 1 : 0;
  const kept = steps.slice(begun).some((s) => cannotKeep(s, seen.live));
  const nameless = steps.some((s) => s.by === 'tool' && (s.side === 'web' ? seen.live.web?.facts : seen.live.versions[0]?.facts)?.unknownFields.some((f) => s.side === 'web' || f === '/artifactDigest'));
  const findings = findingsOf([...a.codes, ...(nameless ? ['SERVING_UNKNOWN' as const] : []), ...(kept ? ['VERSION_GONE' as const] : []), ...(q.purpose !== 'verify' && a.target?.version && !steps.length ? ['SAME_RELEASE' as const] : [])]);
  const stopped = findings.some((f) => f.level === 'stop');
  const [api, web] = [await packageOf(a.to?.api ?? null, ports), await packageOf(a.to?.web ?? null, ports)];
  // The part that goes away. In a split that is not always the larger one.
  const leaving = seen.live.versions.find((v) => v.pkg && v.pkg.commit !== a.to?.api)?.pkg ?? seen.live.versions[0]?.pkg;
  const packet: Packet = {
    purpose: q.purpose, scope, environment: e.environment, workerTarget: e.workerTarget, webTarget: e.webTarget, from: seen.from, to: a.to, versionRef: a.target ? a.target.version?.versionRef ?? null : seen.live.versions[0]?.facts.versionRef ?? null, knownGoodRef: known?.ref ?? null, start: seen.start,
    steps: stopped ? [] : steps, findings, needs: needsOf(findings), coverage: a.coverage, rollback: q.purpose === 'rollback' && leaving && api ? rollbackReceipt(leaving, api) : null,
    identities: api && web ? { api: api.identity, web: web.identity } : null, limits, incident: incident ? { ref: incident.ref, startedAt: first !== null && parseTime(first) < parseTime(incident.startedAt) ? first : incident.startedAt } : null,
  };
  if (packet.steps.some((s) => valueProblems(kindOf(s.side), s.value).length)) deny('INPUT_INVALID', 'a step does not fit its schema');
  const [at, packetDigest] = [iso(now), digestJson(packet)];
  const code = stopped ? findings.find((f) => f.level === 'stop')?.code ?? '' : packet.steps.length && !begun ? 'READY' : 'CHECKING';
  const status: CaseStatus = stopped ? 'halted' : 'open';
  const c: RecoveryCase = { schema: CASE_SCHEMA_ID, ref: refFor('case', { packetDigest, at }), revision: 1, packet, packetDigest, status, code, done: stopped ? 0 : begun, passed: 0, since: at, deployment: seen.trail[0]?.ref ?? '', readyAt: at, oddSince: null, running: null, tries: [], entries: [], needs: packet.needs, history: [{ code, status, at }], receipt: null };
  // The same question in the same moment has the same answer.
  const twin = await ports.cases.get(c.ref);
  if (twin) return twin;
  // One that may not start leaves the other as it is.
  try {
    if (other && !stopped) {
      await settled(other, ports);
      await ports.cases.save({ ...other, revision: other.revision + 1, status: 'failed', code: 'SUPERSEDED', history: [...other.history, { code: 'SUPERSEDED', status: 'failed' as const, at }] });
    }
    await ports.cases.save(c);
  } catch (error) { throw error instanceof Refusal ? error : new Refusal('CASE_CHANGED', 'another case moved, or the store failed; look again'); }
  return c;
}
/** Refuses while nobody knows what the last change of a case did. */
async function settled(c: RecoveryCase, ports: RecoveryPorts): Promise<void> {
  const entry = c.running === null ? null : await ports.ledger.find(c.running);
  if (entry && OPEN_STATES.includes(entry.state)) throw new Refusal('OUTCOME_OPEN', 'nobody knows yet what the last change did; look at it first');
}
const intact = (c: RecoveryCase | null, ref: string): c is RecoveryCase => c !== null && c.ref === ref && c.schema === CASE_SCHEMA_ID && digestJson(c.packet) === c.packetDigest;
const ended = (code: string, state: string): boolean => state === 'failed' || code === 'NOT_APPLIED';

/** What the case is waiting for. It reads, asks the probe and writes down what it learned. It never changes the service. */
export async function look(caseRef: string, ports: RecoveryPorts): Promise<RecoveryCase> {
  const found = await ports.cases.get(caseRef);
  if (!intact(found, caseRef)) throw new Refusal('CASE_UNKNOWN', 'no such case');
  let c = found;
  const p = c.packet;
  const now = (): string => iso(ports.clock.now());
  const to = async (change: Partial<RecoveryCase>, also: readonly string[] = []): Promise<RecoveryCase> => {
    const next = { ...c, ...change, revision: c.revision + 1 };
    const at = now();
    const moved = next.code !== c.code || next.status !== c.status || next.done !== c.done || next.tries.length !== c.tries.length;
    if (!moved && canonicalJson({ ...next, revision: 0 }) === canonicalJson({ ...c, revision: 0 })) return c;
    const saved: RecoveryCase = { ...next, history: [...c.history, ...also.map((code) => ({ code, status: next.status, at })), ...(moved ? [{ code: next.code, status: next.status, at }] : [])].slice(-200) };
    await ports.cases.save(saved);
    c = saved;
    return c;
  };
  /** A release that failed is not taken back here. The case says what a person can decide. */
  const fail = (code: string, needs?: readonly Need[], more: Partial<RecoveryCase> = {}, also: readonly string[] = []): Promise<RecoveryCase> => {
    if (p.purpose === 'rollback' && (c.done > 0 || (more.tries ?? c.tries).length > 0)) return to({ ...more, status: 'failed', code: 'RESTORATION_FAILED', needs: needs ?? ['FORWARD_FIX', 'LOOK_AT_PROVIDER'] }, [...also, code]);
    return to({ ...more, status: 'failed', code, needs: needs ?? (p.purpose === 'verify' || code === 'OTHER_HAND' ? ['LOOK_AT_PROVIDER'] : p.coverage === 'none' ? ['FORWARD_FIX'] : ['ROLL_BACK']) }, also);
  };
  /** Something else is there. That counts only when it stays. */
  const odd = (): Promise<RecoveryCase> => {
    if (c.oddSince !== null && ports.clock.now() - parseTime(c.oddSince) >= ODD_MS) return fail('OTHER_RELEASE', ['LOOK_AT_PROVIDER']);
    return to({ code: 'UNEXPECTED_STATE', oddSince: c.oddSince ?? now() });
  };
  if (c.status === 'verified' && c.receipt) { await ports.knownGood.put(c.receipt.knownGood); return c; }
  if (c.status !== 'open') return c;

  let worked = false;
  if (c.running !== null) {
    let entry = await ports.ledger.find(c.running);
    if (entry && OPEN_STATES.includes(entry.state)) {
      const plan = await ports.plans.get(c.running);
      if (plan) await resume(entry.ref, plan, ports).catch(() => null);
      entry = await ports.ledger.find(c.running);
      if (entry && OPEN_STATES.includes(entry.state)) return to({ code: entry.state === 'unknown' ? 'OUTCOME_UNKNOWN' : 'CHANGE_OPEN' });
    }
    if (entry && ended(entry.code, entry.state)) {
      const tries = [...c.tries, { step: c.done, planRef: c.running, entryRef: entry.ref, code: entry.code, at: now() }];
      const change = { running: null, tries, entries: [...c.entries, entry.ref] };
      if (tries.filter((t) => t.step === c.done).length >= MAX_TRIES) return fail('TOO_MANY_TRIES', undefined, change);
      await to({ ...change, code: entry.code });
    } else worked = entry !== null;
  }

  let live: { worker: string; web: string };
  try {
    const [worker, web] = [await ports.adapter.read(p.workerTarget, 'worker.deployment'), await ports.adapter.read(p.webTarget, 'pages.deployment')];
    live = { worker: worker.digest, web: web.digest };
  } catch { return to({ code: 'UNREADABLE' }); }
  // A call that began while this one was reading is not a stranger's.
  if (c.running !== null && !worked && await ports.ledger.find(c.running)) return look(caseRef, ports);
  const is = (done: number): boolean => canonicalJson(live) === canonicalJson(expected(p, done));
  const next = c.done === c.passed ? p.steps[c.done] : undefined;
  if (!is(c.done) && !(next && is(c.done + 1))) return odd();
  const trail = await ports.adapter.trail(p.workerTarget).catch(() => null);
  if (!trail?.length) return to({ code: 'UNREADABLE' });
  if (next && is(c.done + 1)) {
    const wanted = next.side === 'worker' ? splitText(versionsOf(next)) : null;
    const seen = since(trail, c.deployment, wanted);
    // Between the two reads something moved.
    if (wanted === null ? seen.moved : trail[0]?.split !== wanted) return to({ code: 'UNREADABLE' });
    const entry = c.running === null ? null : await ports.ledger.find(c.running);
    if (next.by === 'tool') {
      // A try that was given up may land late. Everything else that was not started here is not ours, even if it looks the same.
      const tried = await Promise.all(c.tries.filter((t) => t.step === c.done && t.code === 'NOT_APPLIED').map((t) => ports.ledger.find(t.planRef)));
      const marks = [...(worked ? [entry] : []), ...tried].map((x) => x?.idempotencyDigest);
      // Only the Worker keeps our mark.
      if (wanted === null ? !marks.length : !seen.newer.some((d) => d.mark !== null && marks.includes(d.mark))) return fail('OTHER_HAND');
    }
    const done = c.done + 1;
    // Somebody may have released since the state that was approved. It is gone now, but not without a word.
    const over = seen.foreign && (wanted !== null || c.done > 0);
    const taken = { done, oddSince: null, passed: next.gate === 'none' ? done : c.passed, since: now(), deployment: trail[0]?.ref ?? '', readyAt: now(), running: null, entries: entry ? [...c.entries, entry.ref] : c.entries };
    const word = over ? [wanted === null ? 'OTHER_RELEASE_SEEN' : 'OVERWROTE_RELEASE'] : [];
    // In one save: a crash in between would lose what was seen.
    return over && p.purpose === 'promote' ? fail('OTHER_RELEASE', ['LOOK_AT_PROVIDER'], taken, word) : to({ ...taken, code: next.gate === 'none' ? 'READY' : 'CHECKING' }, word);
  }
  if (worked && is(c.done)) {
    // The change was seen once and now the old state shows again: an old answer, or somebody took it back.
    const started = (await ports.ledger.find(c.running ?? ''))?.startedAt;
    return started && ports.clock.now() - parseTime(started) < p.limits.healthMs ? to({ code: 'CHANGE_NOT_SEEN' }) : fail('OTHER_RELEASE', ['LOOK_AT_PROVIDER']);
  }
  const calm = { oddSince: null };
  // Something else may have served in the meantime and be gone again. Then the numbers are not those of this release.
  if (!next || c.done > 0) {
    const seen = since(trail, c.deployment);
    if (seen.gone) return odd();
    if (seen.moved) return to({ code: 'UNREADABLE' });
    if (seen.foreign) return fail('OTHER_RELEASE', ['LOOK_AT_PROVIDER']);
  }
  if (next) {
    // Without these no plan would pass any more, so the case makes room for another one.
    const known = await ports.knownGood.get(p.knownGoodRef ?? '');
    if ((await ports.limits.current(p.environment))?.revision !== p.limits.revision) return fail('LIMITS_CHANGED', c.done ? ['ROLL_BACK'] : ['LOOK_AT_PROVIDER']);
    if (!usable(known, p, ports)) return fail('NOT_KNOWN_GOOD', ['VERIFY_RELEASE_FIRST', 'FORWARD_FIX']);
  }
  if (next) {
    const still = await stillHealthy(c, ports);
    if (still.state === 'fail') return fail(still.code);
    if (still.state === 'wait') return to({ ...calm, code: still.code });
  }
  if (next) return to({ ...calm, code: c.tries.at(-1)?.step === c.done && c.code !== 'UNEXPECTED_STATE' ? c.code : next.by === 'person' ? 'PERSON_NEXT' : 'READY' });

  // --- health ---
  const [api, web] = [await packageOf(p.to?.api ?? null, ports), await packageOf(p.to?.web ?? null, ports)];
  if (!api || !web || p.versionRef === null || !p.identities || api.identity.digest !== p.identities.api.digest || web.identity.digest !== p.identities.web.digest) return fail('PACKAGE_CHANGED');
  const gate = c.done === p.steps.length ? 'release' : 'traffic';
  const probe = await ports.probe.look({ caseRef: c.ref, workerTarget: p.workerTarget, webTarget: p.webTarget, versionRef: p.versionRef, since: c.since }).catch(() => null);
  const verdict = judge(probe, { gate, versionRef: p.versionRef, api, web, environment: p.environment, since: parseTime(c.since), now: ports.clock.now(), limits: p.limits });
  if (verdict.state === 'fail') return fail(verdict.code);
  if (verdict.state === 'wait') return to({ ...calm, code: verdict.code });
  // Nobody with an older frontend came by, so nothing is known about them.
  const notes = probe?.window.oldClientRequests === 0 ? ['OLD_CLIENTS_NOT_SEEN'] : [];
  if (gate === 'traffic') return to({ ...calm, passed: c.done, readyAt: now(), code: p.steps[c.done]?.by === 'person' ? 'PERSON_NEXT' : 'READY' }, notes);

  // Good numbers are not enough: everything else has to be as it was approved, now.
  let seen: Seen;
  try { seen = await capture(p.workerTarget, p.webTarget, ports); } catch { return to({ code: 'UNREADABLE' }); }
  const all = findingsOf(assessServing(seen.live, p.purpose));
  const wrong = all.filter((f) => f.level === 'stop');
  notes.push(...all.filter((f) => f.level === 'review' && !p.findings.some((x) => x.code === f.code)).map((f) => f.code));
  // Not being able to ask is not an answer.
  if (wrong.length && wrong.every((f) => f.code === 'STATE_UNKNOWN' || f.code === 'ASSETS_UNKNOWN') && ports.clock.now() - parseTime(c.since) < p.limits.healthMs) return to({ ...calm, code: wrong[0]?.code ?? '' });
  if (wrong.length) return fail(wrong[0]?.code ?? '', needsOf(wrong));
  const top = seen.live.versions[0]?.facts;
  if (since(seen.trail, c.deployment).foreign || canonicalJson(seen.start) !== canonicalJson(expected(p, c.done)) || canonicalJson(seen.from) !== canonicalJson(p.to) || !top || top.versionRef !== p.versionRef || !seen.live.web) return odd();
  const health = probe?.receipt as HealthReceipt;
  const at = ports.clock.now();
  const good = {
    schema: KNOWN_GOOD_ID, evidence: 'simulated', environment: p.environment, workerTarget: p.workerTarget, webTarget: p.webTarget, commits: { api: api.commit, web: web.commit }, versionRef: top.versionRef, apiArtifact: api.api.artifactDigest, versionDigest: digestJson(top.value),
    releaseRef: seen.live.web.facts.releaseRef, webArtifact: web.web.artifactDigest, healthDigest: health.digest, caseRef: c.ref, verifiedAt: iso(at), expiresAt: iso(at + p.limits.knownGoodMs),
  } as const;
  const knownGood: KnownGood = { ...good, ref: refFor('good', good), digest: digestJson(good) };
  const tookMs = p.incident ? at - parseTime(p.incident.startedAt) : 0;
  const body = {
    schema: RECEIPT_ID, evidence: 'simulated', caseRef: c.ref, packetDigest: c.packetDigest, purpose: p.purpose, scope: p.scope, environment: p.environment, identity: p.identities, health, rollback: p.rollback,
    productEvidence: [p.identities.api, p.identities.web, health, ...(p.rollback ? [p.rollback] : [])].map(simulatedEvidence), entries: c.entries, knownGood,
    recovery: p.incident ? { startedAt: p.incident.startedAt, tookMs, limitMs: p.limits.recoveryMs, inTime: tookMs <= p.limits.recoveryMs } : null, verifiedAt: iso(at),
  } as const;
  await to({ ...calm, status: 'verified', code: body.recovery && !body.recovery.inTime ? 'RECOVERED_LATE' : 'HEALTHY', passed: c.done, needs: [], receipt: { ...body, digest: digestJson(body) } }, notes);
  await ports.knownGood.put(knownGood);
  return c;
}

/** A share that passed can turn bad while it waits for the next approval, so the latest numbers count before each further step. */
async function stillHealthy(c: RecoveryCase, ports: RecoveryPorts): Promise<Verdict> {
  const p = c.packet;
  if (p.purpose !== 'promote' || c.done === 0) return { state: 'pass', code: 'HEALTHY' };
  const [api, web, now] = [await packageOf(p.to?.api ?? null, ports), await packageOf(p.to?.web ?? null, ports), ports.clock.now()];
  if (!api || !web || p.versionRef === null) return { state: 'fail', code: 'PACKAGE_CHANGED' };
  // Long enough for a whole soak time, and never so long that it counts as overdue.
  const since = Math.max(parseTime(c.since), now - Math.min(2 * p.limits.soakMs, Math.floor((p.limits.soakMs + p.limits.healthMs) / 2)));
  const probe = await ports.probe.look({ caseRef: c.ref, workerTarget: p.workerTarget, webTarget: p.webTarget, versionRef: p.versionRef, since: iso(since) }).catch(() => null);
  return judge(probe, { gate: 'traffic', versionRef: p.versionRef, api, web, environment: p.environment, since, now: ports.clock.now(), limits: p.limits });
}

/** A fix goes forward, so it does not need a way back that is still fresh. */
const usable = (known: KnownGood | null, p: Packet, ports: Pick<RecoveryPorts, 'clock'>): boolean => soundKnownGood(known, p.knownGoodRef ?? '') && ((p.purpose === 'promote' && p.incident !== null) || parseTime(known.expiresAt) > ports.clock.now());
/** Checks of the case that need no provider call. They also note which plan is about to run, so that a crash loses nothing. */
export async function caseEarly(plan: ChangePlan, grantRef: string, knownGoodRef: string, ports: RecoveryPorts): Promise<string | null> {
  const e = await ports.directory.find(plan.target.ref);
  const c = e && await ports.cases.open(e.workerTarget);
  if (!c || !intact(c, c.ref)) return 'CASE_MISSING';
  const p = c.packet;
  if (p.knownGoodRef !== knownGoodRef) return 'OTHER_KNOWN_GOOD';
  const next = c.done === c.passed ? p.steps[c.done] : undefined;
  if (!next) return 'NOT_READY';
  if (next.by === 'person') return 'PERSON_ONLY';
  const side: Side = plan.target.ref === p.webTarget ? 'web' : 'worker';
  if (side !== next.side || plan.target.kind !== kindOf(side) || plan.action !== next.action || plan.operation?.id !== operationOf(kindOf(side), next.action, p.environment)?.id || plan.target.environment !== p.environment
    || plan.beforeDigest !== expected(p, c.done)[side] || plan.afterDigest !== next.digest || (next.action === 'rollback' && plan.recovery.evidenceRef !== evidenceRef(knownGoodRef, side))) return 'PLAN_MISMATCH';
  if (!(parseTime(plan.createdAt) >= parseTime(c.readyAt))) return 'PLAN_TOO_OLD';
  const known = await ports.knownGood.get(knownGoodRef);
  if (!usable(known, p, ports)) return 'NOT_KNOWN_GOOD';
  if ((await ports.limits.current(p.environment))?.revision !== p.limits.revision) return 'LIMITS_CHANGED';
  const codes = p.findings.map((f) => f.code);
  // Also without a risk to confirm: a plan that was approved for another case has other limits.
  {
    const [said, grant] = [await ports.confirmations.get(plan.ref), await ports.approvals.get(grantRef)];
    // The one who approves is the one who read the risks, and never the one who acts.
    if (!said || said.planRef !== plan.ref || said.caseRef !== c.ref || said.principalKind !== 'human' || said.principalRef === ports.actorRef || !grant?.approvals.some((a) => a.principalKind === 'human' && a.principalRef === said.principalRef)) return 'NOT_CONFIRMED';
    if (!(parseTime(said.at) >= parseTime(plan.createdAt) && parseTime(said.at) <= ports.clock.now())) return 'NOT_CONFIRMED';
    if (canonicalJson([...new Set(said.codes)].sort()) !== canonicalJson(codes)) return 'RISK_NOT_CONFIRMED';
  }
  const still = await stillHealthy(c, ports);
  if (still.state !== 'pass') return still.code;
  // The last change has an outcome that this case has not taken in yet.
  if (c.running !== null && c.running !== plan.ref && await ports.ledger.find(c.running)) return 'LOOK_FIRST';
  if (c.running !== plan.ref) await ports.cases.save({ ...c, revision: c.revision + 1, running: plan.ref });
  return null;
}

/**
 * Ends a reservation that can never become a change: its plan has expired, or the case that wanted it is over or
 * wants another plan, so its own last check would refuse. The ledger does this only if nothing was started.
 */
export async function clear(entry: Entry | null, workerTarget: string, ports: RecoveryPorts): Promise<boolean> {
  if (entry?.state !== 'reserved') return false;
  const [plan, mine, open] = [await ports.plans.get(entry.planRef), await ports.cases.byPlan(workerTarget, entry.planRef), await ports.cases.open(workerTarget)];
  const dead = (plan !== null && parseTime(plan.expiry) <= ports.clock.now()) || (mine !== null && !(open?.ref === mine.ref && open.running === entry.planRef));
  if (dead) await ports.ledger.abandon(entry.ref, 'NOT_STARTED');
  return dead;
}

/** The last look before a change, once its target is reserved. */
export function caseGuard(plan: ChangePlan, ports: RecoveryPorts): Guard {
  return async () => {
    const e = await ports.directory.find(plan.target.ref);
    if (!e) return 'OTHER_CHANGE_OPEN';
    const holder = await ports.locks.holder(`release:${e.workerTarget}`);
    if (holder !== null && holder !== plan.ref) await clear(await ports.ledger.find(holder), e.workerTarget, ports);
    if (!await holds(`release:${e.workerTarget}`, plan.ref, ports)) return 'OTHER_CHANGE_OPEN';
    const c = await ports.cases.open(e.workerTarget);
    if (!c || !intact(c, c.ref) || c.running !== plan.ref) return 'CASE_CHANGED';
    const p = c.packet;
    const seen = await capture(e.workerTarget, e.webTarget, ports);
    if (canonicalJson(seen.start) !== canonicalJson(expected(p, c.done))) return 'OTHER_RELEASE';
    const known = await ports.knownGood.get(p.knownGoodRef ?? '');
    const a = await weigh({ purpose: p.purpose, scope: p.scope, workerTarget: p.workerTarget, webTarget: p.webTarget, to: p.to, versionRef: p.versionRef, known, fix: p.purpose === 'promote' && p.incident !== null }, seen, ports);
    // Between two stages the traffic is split, as approved.
    const now = findingsOf(a.codes.filter((x) => !(c.done > 0 && x === 'SPLIT_TRAFFIC')));
    const stop = now.find((f) => f.level === 'stop');
    if (stop) return stop.code;
    if (cannotKeep(p.steps[c.done], seen.live)) return 'VERSION_GONE';
    if (now.some((f) => !p.findings.some((x) => x.code === f.code))) return 'RISK_CHANGED';
    const still = await stillHealthy(c, ports);
    if (still.state !== 'pass') return still.code;
    if (c.done > 0 && since(seen.trail, c.deployment).foreign) return 'OTHER_RELEASE';
    // Whoever wants to replace this case at the same moment holds an older revision, and loses.
    // From here on every other deployment is one that came in between.
    await ports.cases.save({ ...c, revision: c.revision + 1, deployment: seen.trail[0]?.ref ?? '' });
    return null;
  };
}

/**
 * Ends a change whose outcome never became clear, for example because somebody
 * else deployed over it. Only a person who looked at the provider can say so,
 * for the state that is there now, and not before the change could have landed.
 * It sends nothing. Afterwards the service is free for another case.
 */
export async function settleCase(caseRef: string, ports: RecoveryPorts): Promise<RecoveryCase> {
  const c = await look(caseRef, ports);
  const entry = c.status !== 'open' || c.running === null ? null : await ports.ledger.find(c.running);
  if (!entry || !OPEN_STATES.includes(entry.state) || entry.startedAt === null) throw new Refusal('NOTHING_TO_SETTLE', 'no change of this case has an open outcome');
  const said = await ports.settlements.get(entry.planRef);
  const from = parseTime(entry.startedAt) + QUIET_MS;
  if (!said || said.planRef !== entry.planRef || said.caseRef !== c.ref || said.principalKind !== 'human' || said.principalRef === ports.actorRef || said.principalRef === entry.actorRef || !validate(HANDLE, { ref: said.principalRef }).valid) throw new Refusal('NOT_SETTLED', 'a person other than the caller has to look at the provider');
  if (!(parseTime(said.at) >= from && parseTime(said.at) <= ports.clock.now())) throw new Refusal('TOO_EARLY', 'the change could still have landed when they looked');
  const [worker, web] = await Promise.all([ports.adapter.read(c.packet.workerTarget, 'worker.deployment'), ports.adapter.read(c.packet.webTarget, 'pages.deployment')]).catch((): never => { throw new Refusal('UNREADABLE', 'the service cannot be read now'); });
  if (said.live.worker !== worker.digest || said.live.web !== web.digest) throw new Refusal('NOT_SETTLED', 'the service is not in the state they looked at');
  await ports.ledger.recordDecision({ requestId: said.planRef, projectRef: ports.projectRef, actorRef: said.principalRef, operation: entry.operation, environment: c.packet.environment, targetRef: entry.targetRef, planRef: entry.planRef, risk: 'H', policyRevision: null, outcome: 'allowed', code: 'SETTLED_BY_PERSON', at: iso(ports.clock.now()) });
  await ports.ledger.reconcile(entry.ref, 'failed', 'NOT_APPLIED', digestJson(said));
  return look(caseRef, ports);
}
