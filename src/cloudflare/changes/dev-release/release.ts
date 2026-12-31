/**
 * One development release of one Worker, from a checked package to a verified
 * healthy deployment. Each step has its own evidence, and the two steps that
 * change something need their own approved plan.
 *
 * The record says which plan a step is about to run before it runs. So whoever
 * picks a release up after a crash can ask the ledger what became of it.
 */
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  execute, iso, normalize, observe, parseTime, QUIET_MS, refFor, stateDigest, valueProblems, type Binding, type ChangePlan, type EffectPorts, type EffectResult, type Entry, type Kind, type PlanStore, type Value,
} from '../planner/index.ts';
import { object, REF, REQUEST_ID } from '../../architecture/catalog/index.ts';
import { artifactDigest, PINNED_BUILD_COMMAND, PROTECTED_WORKERS, triggerDigest, triggerProblems, type BuildRecords, type Directory, type Payloads, type VersionFacts, type WorkerAdapter } from './adapter.ts';
import { isPreflight, isReceipt, preflightExit, qualify, releasePair, simulatedEvidence, type IdentityReceipt, type Migrations, type ReleaseRecord, type SimulatedEvidence } from './product.ts';

export const RELEASE_SCHEMA = 'sceno.cloudflare.dev-release/v1';
export const RECEIPT_SCHEMA_ID = 'sceno.cloudflare.release-receipt/v1';
export const RECIPES = ['workers-build', 'direct-upload'] as const;
export type Recipe = (typeof RECIPES)[number];

/** What is proven so far. A release is in the last phase that it completed. */
export const PHASES = ['prepared', 'build-initiated', 'build-completed', 'version-uploaded', 'version-verified', 'traffic-deployed', 'deployment-observed', 'healthy'] as const;
export type Phase = (typeof PHASES)[number];
/**
 * `ready`: the next step can start. `waiting`: something is on its way, only look.
 * `held`: it took too long, or a person has to look; looking again is still allowed.
 * `failed` and `done` are final.
 */
export type Status = 'ready' | 'waiting' | 'held' | 'failed' | 'done';

export const LIMITS = { buildMs: 20 * 60_000, observeMs: 5 * 60_000, healthMs: 10 * 60_000, unansweredMs: QUIET_MS + 60_000, tries: 3 } as const;

export interface ReleaseInput {
  readonly environment: string;
  readonly versionTarget: string;
  readonly recipe: Recipe;
  readonly sourceCommit: string;
  readonly artifactDigest: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  readonly bindings: readonly Binding[];
  readonly migrationTag: string | null;
  /** How the artifact was made. Only the pinned command is known. */
  readonly buildCommand: string;
  readonly lockfileDigest: string;
  readonly identity: unknown;
  readonly preflight: unknown;
  readonly triggerDigest: string | null;
  /** Which build of this commit this is. */
  readonly buildRun: number;
}

/** What a person reviews. It never changes after `prepare`. */
export interface Packet {
  readonly recipe: Recipe;
  readonly environment: 'development';
  readonly worker: string;
  readonly targets: { readonly version: string; readonly deployment: string; readonly trigger: string | null };
  /** The exact states that the plans of this release must ask for. */
  readonly wanted: { readonly build: Value | null; readonly version: Value };
  readonly identity: IdentityReceipt;
  /** Codes only. The report's own text can quote anything. */
  readonly preflight: { readonly target: 'preview'; readonly digest: string; readonly codes: readonly string[] };
  readonly provenance: { readonly buildCommand: string; readonly lockfileDigest: string };
  /** What served traffic when the release was prepared. */
  readonly before: { readonly deploymentDigest: string; readonly versionRef: string | null; readonly value: Value | null; /** The newest version. An upload takes its secrets and static files from there. */ readonly newestRef: string };
  /** What differs from the version that serves most of the traffic now. */
  readonly patch: readonly { readonly field: string; readonly from: string; readonly to: string }[];
}

type WriteStep = 'build' | 'upload' | 'traffic';
export interface StepRecord {
  readonly step: WriteStep; readonly planRef: string; readonly grantRef: string; readonly requestId: string; readonly projectRef: string; readonly actorRef: string; readonly openedAt: string;
  readonly entryRef: string | null; readonly outcome: 'open' | 'succeeded' | 'failed'; readonly code: string;
}
export interface Release {
  readonly schema: typeof RELEASE_SCHEMA;
  readonly ref: string;
  readonly revision: number;
  readonly packet: Packet;
  readonly packetDigest: string;
  readonly phase: Phase;
  readonly status: Status;
  readonly code: string;
  readonly fields: readonly string[];
  readonly since: string;
  readonly versionRef: string | null;
  readonly steps: readonly StepRecord[];
  readonly history: readonly { readonly phase: Phase; readonly status: Status; readonly code: string; readonly at: string }[];
  readonly receipt: ReleaseReceipt | null;
}
export interface ReleaseReceipt {
  readonly schema: typeof RECEIPT_SCHEMA_ID;
  /** This repository has no live provider. */
  readonly evidence: 'simulated';
  readonly releaseRef: string; readonly packetDigest: string; readonly recipe: Recipe; readonly environment: 'development'; readonly worker: string; readonly sourceCommit: string; readonly artifactDigest: string;
  readonly versionRef: string; readonly deploymentDigest: string; readonly identityDigest: string; readonly healthDigest: string;
  /** The product's own evidence documents. */
  readonly productEvidence: { readonly identity: SimulatedEvidence; readonly health: SimulatedEvidence };
  readonly entries: readonly string[]; readonly preparedAt: string; readonly healthyAt: string; readonly digest: string;
}
/** Saves only when nothing newer is stored: `revision` must be one more than what is there. */
export interface ReleaseStore { get(ref: string): Promise<Release | null>; save(next: Release): Promise<void> }

export interface Probe { readonly servingVersionRef: string | null; readonly receipt: unknown; readonly frontend: ReleaseRecord; readonly api: ReleaseRecord }
export interface ReleasePorts extends EffectPorts {
  readonly plans: Pick<PlanStore, 'get'>;
  readonly adapter: WorkerAdapter;
  readonly directory: Directory;
  readonly payloads: Payloads;
  readonly builds: BuildRecords;
  readonly releases: ReleaseStore;
  /** What the development database has applied and which class migrations are live. Null when nobody knows. */
  readonly migrations: { applied(versionTarget: string): Promise<Migrations | null> };
  readonly health: { probe(release: Release): Promise<Probe> };
}

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** Names of the fields that differ. Never their values. */
export function differences(a: Value, b: Value): string[] {
  const [x, y] = [normalize('worker.version', a), normalize('worker.version', b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => canonicalJson(x[k] ?? null) !== canonicalJson(y[k] ?? null)).sort();
}
const shown = (v: unknown): string => { const t = canonicalJson(v ?? null); return t.length > 400 ? `sha256:${digestJson(v ?? null)}` : t; };

async function migrationProblem(identity: IdentityReceipt, target: string, ports: Pick<ReleasePorts, 'migrations'>): Promise<string | null> {
  const applied = await ports.migrations.applied(target).catch(() => null);
  if (!applied) return 'MIGRATIONS_UNKNOWN';
  const wanted = identity.migrations;
  if (applied.durableObjectDigest !== wanted.durableObjectDigest || applied.durableObjectCount !== wanted.durableObjectCount) return 'DURABLE_OBJECT_MIGRATION';
  // The product migrates first and deploys after, in two separately approved operations.
  return applied.d1Digest === wanted.d1Digest && applied.d1Count === wanted.d1Count ? null : 'MIGRATIONS_PENDING';
}

/** Checks everything that can be known before anything is built or sent. It only reads. */
export async function prepare(given: ReleaseInput, ports: ReleasePorts): Promise<Release> {
  // A copy: the caller may change its own object while this waits.
  const input = structuredClone(given);
  const deny = (code: string, why: string | readonly string[]): never => { throw new Refusal(code, why); };
  if (input.environment !== 'development') deny('NOT_DEVELOPMENT', 'this path only releases to development');
  if (!RECIPES.includes(input.recipe)) deny('RECIPE_UNKNOWN', 'no such recipe');
  const entry = await ports.directory.find(input.versionTarget);
  if (!entry || entry.versionTarget !== input.versionTarget) throw new Refusal('TARGET_UNKNOWN', 'no such Worker');
  if (entry.environment !== 'development' || !entry.isolated) deny('NOT_ISOLATED', 'the Worker is not an isolated development Worker');
  if (PROTECTED_WORKERS.includes(entry.scriptName)) deny('PROTECTED_WORKER', 'the shared preview and production are never released from here');
  const { identity, preflight } = input;
  if (!isReceipt(identity, 'identity')) throw new Refusal('IDENTITY_INVALID', 'the product would not accept this identity receipt');
  if (identity.commit !== input.sourceCommit) deny('IDENTITY_OTHER_COMMIT', 'the identity receipt is of another commit');
  if (!isPreflight(preflight)) throw new Refusal('PREFLIGHT_INVALID', 'this is not a report of the product\'s preflight');
  if (preflight.target !== 'preview') deny('PREFLIGHT_OTHER_TARGET', 'a development release uses the preview target of the preflight');
  const exit = preflightExit(preflight);
  if (exit === 1) deny('PREFLIGHT_FAILED', preflight.findings.filter((f) => f.level === 'error' && CODE.test(f.code)).map((f) => f.code).slice(0, 20));
  if (exit === 2) deny('PREFLIGHT_INCOMPLETE', 'the preflight did not compare the target');
  if (input.buildCommand !== PINNED_BUILD_COMMAND || !HEX64.test(input.lockfileDigest)) deny('PROVENANCE_MISSING', 'it is not known how the artifact was made');
  const payload = await ports.payloads.get(input.artifactDigest);
  if (!payload) throw new Refusal('ARTIFACT_MISSING', 'the artifact is not in the store');
  if (artifactDigest(payload) !== input.artifactDigest) deny('ARTIFACT_MISMATCH', 'the stored artifact has other content');
  const built = await ports.builds.get(input.artifactDigest);
  if (!built || built.artifactDigest !== input.artifactDigest) throw new Refusal('PROVENANCE_MISSING', 'no build recorded that it made this artifact');
  if (built.sourceCommit !== input.sourceCommit || built.lockfileDigest !== input.lockfileDigest || built.buildCommand !== input.buildCommand) deny('PROVENANCE_OTHER', 'this artifact was made from another commit, lockfile or command');
  const pending = await migrationProblem(identity, input.versionTarget, ports);
  if (pending) deny(pending, 'the database and class migrations of this commit must be there first');

  const build = input.recipe === 'workers-build';
  if (build && !entry.trigger) deny('TRIGGER_MISSING', 'the Worker has no build trigger');
  const version: Value = {
    worker: entry.scriptName, artifactDigest: input.artifactDigest, sourceCommit: input.sourceCommit, recipe: input.recipe, triggerRef: build ? entry.trigger?.ref ?? null : null,
    compatibilityDate: input.compatibilityDate, compatibilityFlags: input.compatibilityFlags, bindings: input.bindings.map((b) => ({ ...b })), migrationTag: input.migrationTag,
  };
  const wantedBuild: Value | null = build ? { worker: entry.scriptName, triggerRef: entry.trigger?.ref ?? '', triggerDigest: input.triggerDigest, sourceCommit: input.sourceCommit, run: input.buildRun } : null;
  const problems = [...valueProblems('worker.version', version), ...(wantedBuild ? valueProblems('worker.build', wantedBuild) : [])];
  if (problems.length) deny('INPUT_INVALID', problems);
  if (build) {
    const t = await ports.adapter.trigger(input.versionTarget).catch(() => null);
    if (!t) throw new Refusal('TRIGGER_MISSING', 'the build trigger cannot be read');
    const problems = triggerProblems(t);
    if (problems.length) deny(problems[0] ?? '', problems);
    if (triggerDigest(t) !== input.triggerDigest) deny('TRIGGER_CHANGED', 'the build trigger is not the reviewed one');
    // Another number would wait for a build that never comes, with the trigger reserved.
    if (await ports.adapter.builds(input.versionTarget, input.sourceCommit).catch(() => -1) !== input.buildRun - 1) deny('BUILD_RUN_WRONG', 'buildRun must be one more than the builds of this commit so far');
  } else if (input.triggerDigest !== null) deny('RECIPE_MIXED', 'a direct upload has no trigger');
  const unreadable = (): never => { throw new Refusal('UNREADABLE', 'the Worker cannot be read now'); };
  const newest = await ports.adapter.newest(entry.versionTarget).catch(unreadable);
  // A first upload is a full deploy, which this path does not do.
  if (!newest?.value) throw new Refusal('WORKER_ABSENT', 'the Worker has no version yet');
  const live = await ports.adapter.read(entry.deploymentTarget, 'worker.deployment').catch(unreadable);
  const main = [...(live.value?.['versions'] as readonly { versionRef: string; percentage: number }[] | undefined ?? [])].sort((a, b) => b.percentage - a.percentage)[0];
  const serving = main ? await ports.adapter.version(entry.versionTarget, main.versionRef).catch(unreadable) : null;
  // What nobody can name cannot be compared, or come back.
  if (main && (!serving?.value || serving.unknownFields.length || valueProblems('worker.version', serving.value).length)) deny('SERVING_VERSION_UNKNOWN', 'it is not known what serves traffic now, or where it came from');
  // Neither path can send a secret, and both keep those of the newest version.
  const secrets = (v: Value): string => digestJson((v['bindings'] as readonly Binding[]).filter((b) => b.type === 'secret').map((b) => `${b.name} ${String(b.ref)}`).sort());
  if (secrets(newest.value) !== secrets(version)) deny('SECRETS_DIFFER', 'the newest version has other secrets; add or remove them first, as a change of their own');
  if (!build && input.bindings.some((b) => b.type === 'assets')) {
    // The same goes for the static files. Nobody would notice that they are of another release.
    const old = await ports.builds.get(String(newest.value['artifactDigest']));
    if (newest.unknownFields.length || built.assetsDigest === null || !old || old.artifactDigest !== newest.value['artifactDigest'] || old.assetsDigest !== built.assetsDigest) deny('ASSETS_DIFFER', 'a direct upload keeps the static files of the newest version, and this release has others; use a build');
  }
  if (newest.value['migrationTag'] !== input.migrationTag) deny('DURABLE_OBJECT_MIGRATION', 'a class migration needs a full deploy and its own approval');
  const wanted = normalize('worker.version', version);
  const now: Value = serving?.value ? normalize('worker.version', serving.value) : {};
  const packet: Packet = {
    recipe: input.recipe, environment: 'development', worker: entry.scriptName, targets: { version: entry.versionTarget, deployment: entry.deploymentTarget, trigger: build ? entry.trigger?.ref ?? null : null }, wanted: { build: wantedBuild, version: wanted },
    identity: structuredClone(identity), preflight: { target: 'preview', digest: digestJson(preflight), codes: [...new Set(preflight.findings.map((f) => f.code).filter((c) => CODE.test(c)))].sort() }, provenance: { buildCommand: input.buildCommand, lockfileDigest: input.lockfileDigest },
    before: { deploymentDigest: live.digest, versionRef: main?.versionRef ?? null, value: live.value, newestRef: newest.versionRef }, patch: differences(now, wanted).map((field) => ({ field, from: shown(now[field]), to: shown(wanted[field]) })),
  };
  const at = iso(ports.clock.now());
  const packetDigest = digestJson(packet);
  const release: Release = {
    schema: RELEASE_SCHEMA, ref: refFor('release', { packetDigest, at }), revision: 1, packet, packetDigest, phase: 'prepared', status: 'ready', code: 'PREPARED', fields: [], since: at, versionRef: null, steps: [],
    history: [{ phase: 'prepared', status: 'ready', code: 'PREPARED', at }], receipt: null,
  };
  await ports.releases.save(release);
  return release;
}

/** What the plan of the next writing step must ask for, or null when the next step only looks. */
export function nextWrite(r: Release): { readonly step: WriteStep; readonly kind: Kind; readonly target: string; readonly value: Value } | null {
  const { packet: p } = r;
  if (r.phase === 'prepared' && p.wanted.build && p.targets.trigger) return { step: 'build', kind: 'worker.build', target: p.targets.trigger, value: p.wanted.build };
  if (r.phase === 'build-completed' && p.recipe === 'direct-upload') return { step: 'upload', kind: 'worker.version', target: p.targets.version, value: p.wanted.version };
  if (r.phase === 'version-verified' && r.versionRef) {
    return { step: 'traffic', kind: 'worker.deployment', target: p.targets.deployment, value: { worker: p.worker, versions: [{ versionRef: r.versionRef, percentage: 100 }], artifactDigest: p.wanted.version['artifactDigest'] } };
  }
  return null;
}

export interface Approval { readonly requestId: string; readonly projectRef: string; readonly actorRef: string; readonly planRef: string; readonly grantRef: string }
export interface Advance { readonly status: 'ok' | 'pending' | 'denied' | 'failed' | 'unknown'; readonly code: string; readonly release: Release | null; readonly effect: EffectResult | null }

const APPROVAL = object({ requestId: REQUEST_ID, projectRef: REF, actorRef: REF, planRef: REF, grantRef: REF });
const DONE_AFTER: Readonly<Record<WriteStep, Phase>> = { build: 'build-initiated', upload: 'version-uploaded', traffic: 'traffic-deployed' };
const FINAL: readonly Status[] = ['failed', 'done'];

/**
 * Does the next step and no more. A step that writes runs its plan through the
 * planner's executor, which sends it at most once. Without an approval no step is
 * opened. One that was opened goes on under its own approval, whoever calls.
 */
export async function advance(releaseRef: string, approval: Approval | null, ports: ReleasePorts): Promise<Advance> {
  const { clock, releases } = ports;
  let r: Release;
  try {
    const found = await releases.get(releaseRef);
    if (!found) return { status: 'denied', code: 'RELEASE_UNKNOWN', release: null, effect: null };
    r = found;
  } catch { return { status: 'unknown', code: 'STORE_UNAVAILABLE', release: null, effect: null }; }
  if (r.schema !== RELEASE_SCHEMA || r.ref !== releaseRef || digestJson(r.packet) !== r.packetDigest) return { status: 'denied', code: 'RELEASE_INVALID', release: null, effect: null };
  let effect: EffectResult | null = null;
  const answer = (status: Advance['status'], code = r.code): Advance => ({ status, code, release: r, effect });
  /** Stores the next state. When that fails, nothing after it happens and the old state stays. */
  const to = async (change: Partial<Release>): Promise<void> => {
    const at = iso(clock.now());
    const next = { ...r, ...change, revision: r.revision + 1 };
    const moved = next.phase !== r.phase || next.status !== r.status || next.code !== r.code;
    const saved: Release = { ...next, since: next.phase !== r.phase || change.steps ? at : r.since, history: moved ? [...r.history, { phase: next.phase, status: next.status, code: next.code, at }].slice(-100) : r.history };
    await releases.save(saved);
    r = saved;
  };
  const fail = async (code: string, fields: readonly string[] = []): Promise<Advance> => { await to({ status: 'failed', code, fields }); return answer('failed'); };
  /** Still on its way. After the limit a person has to look. */
  const wait = async (code: string, limitMs: number): Promise<Advance> => {
    const late = clock.now() - parseTime(r.since) >= limitMs;
    if (r.code !== code || r.status !== (late ? 'held' : 'waiting')) await to({ status: late ? 'held' : 'waiting', code });
    return answer('pending');
  };
  const forward = async (phase: Phase, code: string, change: Partial<Release> = {}): Promise<Advance> => { await to({ ...change, phase, status: phase === 'healthy' ? 'done' : 'ready', code, fields: [] }); return answer('ok'); };

  if (approval && !validate(APPROVAL, approval).valid) return answer('denied', 'APPROVAL_INVALID');
  try {
    if (FINAL.includes(r.status)) return answer(r.status === 'done' ? 'ok' : 'failed');
    const write = nextWrite(r);
    let open = r.steps.find((s) => s.outcome === 'open');
    if (!open && write) {
      // Two callers at once: one saw its attempt refused while the other's was already reserved.
      const ranLater = new Set(r.steps.flatMap((x) => (x.entryRef === null ? [] : [x.planRef])));
      for (const s of r.steps.filter((x) => x.step === write.step && x.entryRef === null && !ranLater.has(x.planRef))) {
        if (await ports.ledger.find(s.planRef)) {
          open = { ...s, outcome: 'open', code: 'REOPENED' };
          await to({ steps: r.steps.map((x) => (x === s ? open as StepRecord : x)), status: 'waiting', code: 'REOPENED' });
          break;
        }
      }
    }
    if (open || write) {
      if (!write) return await fail('RELEASE_INVALID');
      let step = open;
      let plan: ChangePlan | null;
      if (!step) {
        const tried = r.steps.filter((s) => s.step === write.step);
        // A change that was given up may have landed since, or an earlier release may have made it.
        if (write.step === 'build' || !approval || tried.length) {
          const done = await alreadyDone(r, write, ports);
          // A build is only ours when one of our own requests got no answer. Any other has no approval.
          if (done && write.step === 'build' && !tried.some((s) => s.code === 'NOT_APPLIED')) return await fail('BUILD_RUN_TAKEN');
          if (done) return await forward(DONE_AFTER[write.step], done.code, done.change);
        }
        if (!approval) return answer('denied', 'APPROVAL_NEEDED');
        // A plan that was refused before anything was reserved may come again with a better grant.
        const ran = tried.filter((s) => s.entryRef !== null);
        if (ran.length >= LIMITS.tries) return await fail('TOO_MANY_TRIES');
        if (r.steps.some((s) => s.entryRef !== null && s.planRef === approval.planRef)) return answer('denied', 'PLAN_USED');
        plan = await ports.plans.get(approval.planRef);
        // The approver saw the plan. It must be the plan of this very step.
        if (!plan || plan.ref !== approval.planRef || plan.target.kind !== write.kind || plan.target.ref !== write.target || plan.afterDigest !== stateDigest(write.kind, write.value) || plan.action === 'rollback') return answer('denied', 'PLAN_MISMATCH');
        step = { step: write.step, ...approval, openedAt: iso(clock.now()), entryRef: null, outcome: 'open', code: 'OPENED' };
        await to({ steps: [...r.steps, step], status: 'waiting', code: `${write.step.toUpperCase()}_OPENED` });
      } else plan = await ports.plans.get(step.planRef);
      if (!plan) return answer('unknown', 'PLAN_MISSING');
      const mine = step;
      const close = async (outcome: 'succeeded' | 'failed', code: string, entryRef: string | null, change: Partial<Release> = {}): Promise<void> =>
        to({ steps: r.steps.map((s) => (s.outcome === 'open' ? { ...s, outcome, code, entryRef } : s)), code, status: 'ready', ...change });

      let objection: Objection | null = null as Objection | null;
      let entry: Entry | null = await ports.ledger.find(mine.planRef);
      if (!entry) {
        const guard = async (): Promise<string | null> => { objection = await beforeWrite(r, write.step, ports); return objection?.code ?? null; };
        effect = await execute({ requestId: mine.requestId, projectRef: mine.projectRef, actorRef: mine.actorRef, plan, grantRef: mine.grantRef }, ports, guard);
        entry = await ports.ledger.find(mine.planRef);
        if (!entry) {
          if (effect.code === 'AUDIT_UNAVAILABLE') return answer('unknown', effect.code);
          // Refused before anything was reserved, so nothing was sent and this plan is spent here.
          await close('failed', effect.code, null);
          return answer('denied', effect.code);
        }
      } else if (['reserved', 'pending', 'unknown'].includes(entry.state)) {
        effect = await observe(entry.ref, plan, ports);
        entry = await ports.ledger.find(mine.planRef) ?? entry;
      }
      if (['reserved', 'pending', 'unknown'].includes(entry.state)) return entry.state === 'pending' ? await wait('PROPAGATING', LIMITS.observeMs) : await wait('OUTCOME_UNKNOWN', LIMITS.unansweredMs);
      if (entry.state === 'failed' || entry.code === 'NOT_APPLIED') {
        await close('failed', entry.code, entry.ref, ENDING.has(entry.code) ? { status: 'failed', fields: objection?.fields ?? [] } : {});
        return answer('failed', entry.code);
      }
      if (write.step === 'upload') {
        const up = await ports.adapter.find(r.packet.targets.version, (v) => isOurs(v, write.value));
        await close('succeeded', 'VERSION_UPLOADED', entry.ref, { phase: DONE_AFTER.upload, versionRef: up?.versionRef ?? null });
      } else await close('succeeded', write.step === 'build' ? 'BUILD_STARTED' : 'TRAFFIC_MOVED', entry.ref, { phase: DONE_AFTER[write.step] });
      return answer('ok');
    }
    return await look(r, ports, { fail, wait, forward });
  } catch (error) {
    // A Refusal here is a bug of ours. Anything else is a source or the store that failed: nothing is concluded.
    if (error instanceof Refusal) throw error;
    return answer('unknown', 'SOURCE_UNAVAILABLE');
  }
}

/** Whether what a step would do is there already. */
async function alreadyDone(r: Release, write: NonNullable<ReturnType<typeof nextWrite>>, ports: ReleasePorts): Promise<{ code: string; change: Partial<Release> } | null> {
  if (write.step === 'build') return await ports.adapter.builds(r.packet.targets.version, r.packet.identity.commit) >= Number(write.value['run']) ? { code: 'ALREADY_STARTED', change: {} } : null;
  if (write.step === 'traffic') return (await servingDeployment(r, ports)).state === 'observed' ? { code: 'ALREADY_SERVING', change: {} } : null;
  const there = await ports.adapter.find(write.target, (v) => isOurs(v, write.value));
  return there ? { code: 'ALREADY_UPLOADED', change: { versionRef: there.versionRef } } : null;
}

const isOurs = (v: VersionFacts, wanted: Value): boolean => v.value !== null && !v.unknownFields.length && !differences(wanted, v.value).length;

interface Objection { readonly code: string; readonly fields: readonly string[] }
/** Objections that no new plan can take away. */
const ENDING: ReadonlySet<string> = new Set(['BUILD_RUN_TAKEN', 'OTHER_RELEASE', 'NEWEST_CHANGED', 'VERSION_GONE', 'VERSION_MISMATCH']);
/** What must still be true right before a write. It runs with the target reserved. */
async function beforeWrite(r: Release, step: WriteStep, ports: ReleasePorts): Promise<Objection | null> {
  const stop = (code: string, fields: readonly string[] = []): Objection => ({ code, fields });
  const { packet: p } = r;
  const migrations = await migrationProblem(p.identity, p.targets.version, ports);
  if (migrations) return stop(migrations);
  const live = await ports.adapter.read(p.targets.deployment, 'worker.deployment');
  // Someone else released meanwhile. Moving traffic now would undo their work.
  if (live.digest !== p.before.deploymentDigest) return stop('OTHER_RELEASE');
  if (step === 'upload' && (await ports.adapter.newest(p.targets.version))?.versionRef !== p.before.newestRef) return stop('NEWEST_CHANGED');
  if (step === 'build' && p.wanted.build && await ports.adapter.builds(p.targets.version, p.identity.commit) !== Number(p.wanted.build['run']) - 1) return stop('BUILD_RUN_TAKEN');
  if (step === 'traffic' && r.versionRef) {
    const v = await ports.adapter.version(p.targets.version, r.versionRef);
    if (!v?.value) return stop('VERSION_GONE');
    const fields = [...differences(p.wanted.version, v.value), ...v.unknownFields];
    if (fields.length) return stop('VERSION_MISMATCH', fields);
  }
  return null;
}

interface Moves {
  readonly fail: (code: string, fields?: readonly string[]) => Promise<Advance>;
  readonly wait: (code: string, limitMs: number) => Promise<Advance>;
  readonly forward: (phase: Phase, code: string, change?: Partial<Release>) => Promise<Advance>;
}
/** The steps that only look. */
async function look(r: Release, ports: ReleasePorts, { fail, wait, forward }: Moves): Promise<Advance> {
  const { packet: p } = r;
  const { adapter } = ports;
  const wanted = p.wanted.version;
  switch (r.phase) {
    // Direct upload: the pinned command ran outside, and its output is in the artifact store.
    case 'prepared': return forward('build-initiated', 'BUILT_OUTSIDE');
    case 'build-initiated': {
      if (!p.wanted.build || !p.targets.trigger) {
        const payload = await ports.payloads.get(String(wanted['artifactDigest']));
        return payload && artifactDigest(payload) === wanted['artifactDigest'] ? forward('build-completed', 'ARTIFACT_CHECKED') : fail('ARTIFACT_MISMATCH');
      }
      const b = await adapter.build(p.targets.trigger, p.wanted.build);
      return b.state === 'failed' ? fail(b.code) : b.state === 'waiting' ? wait(b.code, LIMITS.buildMs) : forward('build-completed', b.code);
    }
    case 'build-completed': {
      // The build uploaded this version itself.
      const live = await adapter.read(p.targets.deployment, 'worker.deployment');
      if (live.digest !== p.before.deploymentDigest) return fail('UNDECLARED_TRAFFIC_CHANGE');
      const run = p.targets.trigger && p.wanted.build ? await adapter.build(p.targets.trigger, p.wanted.build) : null;
      // An earlier build of the same commit has the same source, so only the build itself tells them apart.
      const v = run?.buildUuid ? await adapter.find(p.targets.version, (x) => x.buildUuid === run.buildUuid) : null;
      if (!v?.value) return wait('VERSION_NOT_LISTED', LIMITS.observeMs);
      return forward('version-uploaded', 'VERSION_UPLOADED', { versionRef: v.versionRef });
    }
    case 'version-uploaded': {
      const v = r.versionRef ? await adapter.version(p.targets.version, r.versionRef) : null;
      if (!v?.value) return wait('VERSION_NOT_LISTED', LIMITS.observeMs);
      const fields = [...differences(wanted, v.value), ...v.unknownFields];
      if (fields.length) return fail('VERSION_MISMATCH', fields);
      const live = await adapter.read(p.targets.deployment, 'worker.deployment');
      return live.digest === p.before.deploymentDigest ? forward('version-verified', 'STAGED') : fail('UNDECLARED_TRAFFIC_CHANGE');
    }
    case 'traffic-deployed': {
      const live = await servingDeployment(r, ports);
      if (live.state === 'unknown') return wait('DEPLOYMENT_UNKNOWN', LIMITS.observeMs);
      if (live.state === 'other') return fail('SUPERSEDED');
      const probe = await ports.health.probe(r);
      return probe.servingVersionRef === r.versionRef ? forward('deployment-observed', 'SERVING') : wait('OLD_VERSION_ANSWERS', LIMITS.observeMs);
    }
    case 'deployment-observed': {
      const probe = await ports.health.probe(r);
      if (!isReceipt(probe.receipt, 'health') || probe.receipt.release !== p.identity.digest || probe.receipt.environment !== p.preflight.target) return wait('HEALTH_UNKNOWN', LIMITS.healthMs);
      const pair = releasePair(probe.frontend, probe.api);
      if (pair.state === 'incompatible') return fail('RELEASE_PAIR_INCOMPATIBLE');
      const verdict = qualify(probe.receipt);
      if (verdict === 'failed') return fail('UNHEALTHY', probe.receipt.code ? [probe.receipt.code] : []);
      if (probe.api.revision !== p.identity.commit || probe.frontend.revision !== p.identity.commit || probe.servingVersionRef !== r.versionRef) return wait('OLD_VERSION_ANSWERS', LIMITS.healthMs);
      if (verdict !== 'verified' || pair.state !== 'compatible') return wait('HEALTH_UNKNOWN', LIMITS.healthMs);
      const live = await servingDeployment(r, ports);
      if (live.state === 'unknown') return wait('DEPLOYMENT_UNKNOWN', LIMITS.healthMs);
      if (live.state === 'other') return fail('SUPERSEDED');
      const body = {
        schema: RECEIPT_SCHEMA_ID, evidence: 'simulated', releaseRef: r.ref, packetDigest: r.packetDigest, recipe: p.recipe, environment: p.environment, worker: p.worker, sourceCommit: String(wanted['sourceCommit']), artifactDigest: String(wanted['artifactDigest']),
        versionRef: r.versionRef ?? '', deploymentDigest: live.digest, identityDigest: p.identity.digest, healthDigest: probe.receipt.digest, productEvidence: { identity: simulatedEvidence(p.identity), health: simulatedEvidence(probe.receipt) },
        entries: r.steps.flatMap((s) => (s.entryRef && s.outcome === 'succeeded' ? [s.entryRef] : [])), preparedAt: r.history[0]?.at ?? '', healthyAt: iso(ports.clock.now()),
      } as const;
      return forward('healthy', 'VERIFIED', { receipt: { ...body, digest: digestJson(body) } });
    }
    default: return fail('RELEASE_INVALID');
  }
}
type ServingDeployment = { readonly state: 'unknown' } | { readonly state: 'other' } | { readonly state: 'observed'; readonly digest: string };

/** Prove which deployment is serving before accepting traffic or health evidence. */
async function servingDeployment(r: Release, ports: ReleasePorts): Promise<ServingDeployment> {
  const live = await ports.adapter.read(r.packet.targets.deployment, 'worker.deployment');
  if (!live.complete || live.state === 'inaccessible' || live.unknownFields.length) return { state: 'unknown' };
  const ours: Value = { worker: r.packet.worker, versions: [{ versionRef: r.versionRef, percentage: 100 }], artifactDigest: r.packet.wanted.version['artifactDigest'] };
  return live.state === 'present' && live.digest === stateDigest('worker.deployment', ours) ? { state: 'observed', digest: live.digest } : { state: 'other' };
}

/** For people who read a stored receipt later. */
export function receiptProblems(v: unknown): string[] {
  if (!isPlainObject(v)) return ['NOT_AN_OBJECT'];
  const { digest, ...body } = v;
  return [...(v['schema'] === RECEIPT_SCHEMA_ID ? [] : ['SCHEMA']), ...(v['evidence'] === 'simulated' ? [] : ['EVIDENCE']), ...(digest === digestJson(body) ? [] : ['DIGEST'])];
}
