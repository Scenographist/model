import type { AdmissionAnswer } from '../admission/index.ts';
import { Refusal } from '../core/refusal.ts';
import { deepFreeze, HEX40, HEX64, recordDigest } from '../policy/index.ts';
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from '../product/pin.ts';
import { readCi24 } from './ci24.ts';
import type { Ci24Report } from './ci24.ts';
import { attemptDirs, DeliveryError, readAttempt } from './delivery.ts';
import type { CollectedArtifact, CollectedAttempt } from './delivery.ts';
import type { GateRow, ProductCi } from './product-ci.ts';
import { readSide } from './side.ts';
import type { SideRecord, SideRow } from './side.ts';

export const BUNDLE_SCHEMA = 'sceno.model.ci-evidence-bundle/v1';

/**
 * missing                 expected and not received
 * blocked                 received and not usable: unbound, conflicting, stale, malformed, revoked
 * failed                  usable and it failed
 * skipped                 usable and nothing in it ran
 * synthetic               it passed, on generated inputs
 * unverified              it passed, and nobody independent has admitted it
 * independently-verified  it passed, and a current signed decision admits this exact record
 */
export const EVIDENCE_STATES = ['missing', 'blocked', 'failed', 'skipped', 'synthetic', 'unverified', 'independently-verified'] as const;
export type EvidenceState = (typeof EVIDENCE_STATES)[number];

export interface ExpectedArtifact {
  readonly name: string;
  readonly job: string;
  /** From a trusted source, never from the delivery. */
  readonly manifestDigest: string;
  readonly kind: 'vitest' | 'browser';
  /** Browser shard slot. */
  readonly shard?: number;
}

/** What a trusted operator expects. A delivery is measured against this and cannot change it. */
export interface ExpectedRun {
  readonly repository: string;
  /** Head of the run as GitHub reports it, and the commit that was tested. They differ for a pull request. */
  readonly headSha: string;
  readonly testedSha: string;
  readonly workflow: string;
  readonly runId: string;
  readonly attempt: number;
  /** True when any input was generated. No part of the bundle can then be better than `synthetic`. */
  readonly synthetic: boolean;
  readonly artifacts: readonly ExpectedArtifact[];
  readonly event: string;
}

/** The `needs` object of the ci-gate job, and the run a trusted source took it from. */
export interface GateNeeds { readonly runId: string; readonly attempt: number; readonly testedSha: string; readonly needs: unknown }

export interface BundleInput {
  readonly expected: ExpectedRun;
  /** Directories in the layout of the product collector. The same run may be in more than one. */
  readonly deliveries: readonly string[];
  /** Null when it was not collected. */
  readonly gateNeeds: GateNeeds | null;
  readonly sideRecords: readonly SideRecord[];
  readonly ci24?: { readonly receipt: unknown; readonly baseSha: string; readonly patchDigest: string };
  /** Asks whether a current decision admits this record for evaluation. Without it, nothing is independently verified. */
  readonly admission?: (kind: 'test-events' | 'browser-receipt', record: unknown) => AdmissionAnswer;
}

export interface CheckRow {
  readonly check: string;
  readonly state: EvidenceState;
  readonly problems: readonly string[];
  readonly counts: Readonly<Record<string, number>> | null;
  readonly recordDigest: string | null;
  /** Assertion ids or case ids. Titles are left out: they are free text. */
  readonly failing: readonly string[];
  readonly recoveredOnRetry: readonly string[];
}
export interface ArtifactRow {
  readonly name: string;
  readonly job: string;
  readonly shard: number | null;
  readonly state: 'received' | 'missing' | 'blocked';
  readonly problems: readonly string[];
  readonly recordId: string | null;
  readonly manifestDigest: string | null;
  readonly deliveries: number;
}
export interface EvidenceBundle {
  readonly schema: typeof BUNDLE_SCHEMA;
  readonly productPin: string;
  readonly identity: Omit<ExpectedRun, 'artifacts'>;
  /** A bundle describes evidence. It never allows anything to run, merge, deploy or release. */
  readonly authorizesExecution: false;
  readonly claimsRelease: false;
  /** What GitHub said about the run as a whole. */
  readonly run: { readonly status: string; readonly result: string | null } | null;
  /** About the required checks, the gate and the run. A `ci24` of null means that no receipt was asked for. */
  readonly conclusion: 'failed' | 'incomplete' | 'synthetic' | 'unverified' | 'independently-verified';
  readonly artifacts: readonly ArtifactRow[];
  readonly unexpectedArtifacts: number;
  readonly checks: readonly CheckRow[];
  readonly counts: Readonly<Record<EvidenceState, number>>;
  readonly gate: { readonly state: 'passed' | 'failed' | 'missing' | 'blocked'; readonly route: string | null; readonly jobs: readonly GateRow[] };
  /** Advisory. It can hold the conclusion back and can never improve it. */
  readonly side: readonly SideRow[];
  readonly attempts: readonly { readonly attempt: number; readonly state: 'delivered' | 'not-delivered' | 'blocked'; readonly artifacts: number }[];
  /** A later attempt of the same run was delivered. */
  readonly superseded: boolean;
  readonly deliveryProblems: readonly string[];
  readonly ci24: Ci24Report | null;
  readonly digest: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SUITES = ['worker', 'client'] as const;

function checkExpected(ci: ProductCi, e: ExpectedRun): void {
  const problems: string[] = [];
  const no = (ok: boolean, code: string): void => {
    if (!ok) problems.push(code);
  };
  no(e.repository === PRODUCT_REPOSITORY, 'repository');
  no(HEX40.test(e.headSha) && HEX40.test(e.testedSha), 'commit');
  no(/^\.github\/workflows\/[A-Za-z0-9_.-]{1,100}\.ya?ml$/.test(e.workflow), 'workflow');
  no(/^[1-9]\d{0,19}$/.test(e.runId) && Number.isSafeInteger(e.attempt) && e.attempt >= 1 && e.attempt <= 1000, 'run');
  no(typeof e.synthetic === 'boolean' && /^[a-z_]{1,64}$/.test(e.event), 'run');
  no(new Set(e.artifacts.map((a) => a.name)).size === e.artifacts.length, 'artifact-names');
  no(e.artifacts.every((a) => NAME.test(a.name) && /^[A-Za-z0-9_-]{1,100}$/.test(a.job) && HEX64.test(a.manifestDigest)), 'artifact');
  // The pinned workflow fixes the set. A plan that leaves a shard out would hide its absence.
  no(e.artifacts.filter((a) => a.kind === 'vitest').length === 1, 'vitest-artifact');
  const slots = e.artifacts.filter((a) => a.kind === 'browser').map((a) => a.shard);
  no(slots.length === ci.shardTotal && Array.from({ length: ci.shardTotal }, (_, i) => i + 1).every((s) => slots.includes(s)), 'shard-set');
  if (problems.length) throw new Refusal('invalid-expected-run', problems);
}

interface Received { readonly attempts: Map<number, CollectedAttempt & { readonly copies: Map<string, number> }>; readonly blocked: Set<number>; readonly problems: string[] }

/** Merges all deliveries of the run. Identical copies count once. Different ones for the same artifact are a conflict and neither is used. */
function receive(ci: ProductCi, e: ExpectedRun, roots: readonly string[]): Received {
  const out: Received = { attempts: new Map(), blocked: new Set(), problems: [] };
  for (const root of roots) {
    let dirs: ReturnType<typeof attemptDirs>;
    try {
      dirs = attemptDirs(root, e.runId);
    } catch (error) {
      if (!(error instanceof DeliveryError)) throw error;
      out.problems.push(error.code);
      continue;
    }
    for (const { attempt, dir } of dirs) {
      try {
        const got = readAttempt(ci, dir, e.repository);
        if (got.run.id !== e.runId || got.run.attempt !== attempt) throw new DeliveryError('run-mismatch');
        const old = out.attempts.get(attempt);
        const merged = new Map((old?.artifacts ?? []).map((a) => [a.name, a]));
        const copies = new Map(old?.copies ?? []);
        for (const a of got.artifacts) {
          const known = merged.get(a.name);
          copies.set(a.name, (copies.get(a.name) ?? 0) + 1);
          if (known && known.contentDigest !== a.contentDigest) merged.set(a.name, { ...known, outcome: 'refused', files: new Map(), problems: [...new Set([...known.problems, ...a.problems, 'conflicting-delivery'])].sort() });
          else if (!known) merged.set(a.name, a);
        }
        if (old && recordDigest(old.run) !== recordDigest(got.run)) throw new DeliveryError('conflicting-run');
        out.attempts.set(attempt, { run: got.run, artifacts: [...merged.values()], unnamed: (old?.unnamed ?? 0) + got.unnamed, copies });
      } catch (error) {
        if (!(error instanceof DeliveryError)) throw error;
        // One bad copy is enough to stop trusting the attempt. Someone has to look at it.
        out.blocked.add(attempt);
        out.problems.push(error.code);
      }
    }
  }
  return out;
}

interface Doc { readonly digest: string; readonly record: Record<string, unknown> }

/** One evidence document out of an artifact: bounded, schema-checked and bound to this run. */
function document(ci: ProductCi, a: CollectedArtifact, e: ExpectedRun, attempt: number, job: string, kind: 'test-events' | 'browser-receipt', path: string): Doc | string {
  if (a.withheld.has(path)) return 'withheld-document';
  const bytes = a.files.get(path);
  if (!bytes) return 'missing-document';
  let record: unknown;
  try {
    record = ci.parse(bytes);
  } catch {
    return 'malformed-document';
  }
  if (ci.validate(kind, record).length) return 'malformed-document';
  const r = record as Record<string, unknown> & { run: { id: string; attempt: number; job: string } | null };
  if (r['repository'] !== e.repository) return 'wrong-repository';
  if (r['testedSha'] !== e.testedSha) return 'wrong-revision';
  if (r.run === null || r.run.id !== e.runId || r.run.job !== job) return 'wrong-run';
  if (r.run.attempt !== attempt) return 'wrong-attempt';
  return { digest: ci.recordDigest(record), record: r };
}

interface TestEvents { readonly suite: string; readonly check: { readonly ok: boolean }; readonly counts: Record<string, number>; readonly files: readonly { readonly outcome: string }[]; readonly events: readonly { readonly id: string; readonly outcome: string }[] }
interface Receipt { readonly outcome: string; readonly shard: { readonly slot: number }; readonly counts: Record<string, number> | null; readonly check: { readonly problems: readonly { readonly id?: string }[] }; readonly flaky: number | null; readonly completed: readonly string[] }
const brokenCases = (r: Receipt): string[] => r.check.problems.flatMap((p) => (p.id === undefined ? [] : [p.id]));
const failedIds = (t: TestEvents): string[] => t.events.filter((x) => x.outcome === 'assertion-failure' || x.outcome === 'setup-blocked').map((x) => x.id).sort();

export function buildBundle(ci: ProductCi, input: BundleInput): EvidenceBundle {
  const e = input.expected;
  checkExpected(ci, e);
  const received = receive(ci, e, input.deliveries);
  const current = received.blocked.has(e.attempt) ? undefined : received.attempts.get(e.attempt);
  const wrongRun = current && (current.run.headSha !== e.headSha || current.run.workflowPath !== e.workflow || current.run.event !== e.event);

  const usable = new Map<string, CollectedArtifact>();
  const artifacts = e.artifacts.map((want): ArtifactRow => {
    const got = current?.artifacts.find((a) => a.name === want.name);
    const row = (state: ArtifactRow['state'], problems: readonly string[]): ArtifactRow => ({
      name: want.name, job: want.job, shard: want.shard ?? null, state, problems: [...new Set(problems)].sort(),
      recordId: got?.recordId ?? null, manifestDigest: got?.manifestDigest ?? null, deliveries: current?.copies.get(want.name) ?? 0,
    });
    if (received.blocked.has(e.attempt)) return row('blocked', ['unreadable-delivery']);
    if (!got) return row('missing', ['not-delivered']);
    if (got.outcome === 'missing') return row('missing', got.problems);
    const problems = [...got.problems];
    if (wrongRun) problems.push('wrong-run');
    if (got.outcome !== 'verified') problems.push(`collector-${got.outcome}`);
    if (got.manifestDigest !== want.manifestDigest) problems.push('manifest-digest-mismatch');
    if (problems.length) return row('blocked', problems);
    usable.set(want.name, got);
    return row('received', []);
  });
  const rowOf = (name: string): ArtifactRow => artifacts.find((a) => a.name === name)!;

  /** The state of a result that passed. */
  const admissionEpochs = new Set<number>();
  const passed = (kind: 'test-events' | 'browser-receipt', docs: readonly Doc[]): { state: EvidenceState; problems: string[] } => {
    const answers = input.admission ? docs.map((d) => input.admission!(kind, d.record)) : [];
    for (const answer of answers) if (answer.granted === true) admissionEpochs.add(answer.epoch);
    const refusals = [...new Set(answers.flatMap((a) => (a.granted ? [] : [`admission-${a.reason}`])))].sort();
    // Withdrawn evidence is worse than evidence nobody has looked at yet.
    if (refusals.includes('admission-revoked')) return { state: 'blocked', problems: refusals };
    if (e.synthetic) return { state: 'synthetic', problems: refusals };
    return { state: docs.length > 0 && answers.length === docs.length && refusals.length === 0 ? 'independently-verified' : 'unverified', problems: refusals };
  };

  const vitest = e.artifacts.find((a) => a.kind === 'vitest')!;
  const checks: CheckRow[] = SUITES.map((suite): CheckRow => {
    const row = (state: EvidenceState, problems: readonly string[], extra: Partial<CheckRow> = {}): CheckRow => ({ check: `vitest-${suite}`, state, problems, counts: null, recordDigest: null, failing: [], recoveredOnRetry: [], ...extra });
    const a = usable.get(vitest.name);
    if (!a) return row(rowOf(vitest.name).state === 'missing' ? 'missing' : 'blocked', rowOf(vitest.name).problems);
    const path = `test-events-${suite}.json`;
    const doc = document(ci, a, e, e.attempt, vitest.job, 'test-events', path);
    if (typeof doc === 'string') return row(doc === 'missing-document' ? 'missing' : 'blocked', [doc]);
    const t = doc.record as unknown as TestEvents;
    if (t.suite !== suite) return row('blocked', ['wrong-suite']);
    const c = t.counts;
    const failing = failedIds(t);
    const nowPassing = new Set(t.events.filter((x) => x.outcome === 'passed').map((x) => x.id));
    const recovered = new Set<string>();
    for (const [attempt, old] of received.attempts) {
      const before = attempt < e.attempt && !received.blocked.has(attempt) ? old.artifacts.find((x) => x.name === vitest.name && x.outcome === 'verified') : undefined;
      const prior = before ? document(ci, before, e, attempt, vitest.job, 'test-events', path) : 'missing-document';
      if (typeof prior !== 'string') for (const id of failedIds(prior.record as unknown as TestEvents)) if (nowPassing.has(id)) recovered.add(id);
    }
    const skippedFiles = t.files.filter((f) => f.outcome === 'skipped').length;
    const extra = { counts: { ...c, skippedFiles }, recordDigest: doc.digest, failing, recoveredOnRetry: [...recovered].sort() };
    if (c['assertionFailures'] || c['setupFailures'] || c['setupBlocked'] || t.files.some((f) => f.outcome === 'failed' || f.outcome === 'setup-failure')) return row('failed', ['tests-failed'], extra);
    // The adapter found the report itself inconsistent, so its counts prove nothing.
    if (!t.check.ok) return row('blocked', ['producer-check-failed'], extra);
    if (!c['assertions']) return row('blocked', ['no-tests'], extra);
    if (!c['passed']) return row('skipped', ['all-skipped'], extra);
    const p = passed('test-events', [doc]);
    return row(p.state, p.problems, extra);
  });

  checks.push(((): CheckRow => {
    const row = (state: EvidenceState, problems: Iterable<string>, extra: Partial<CheckRow> = {}): CheckRow => ({ check: 'browser', state, problems: [...new Set(problems)].sort(), counts: null, recordDigest: null, failing: [], recoveredOnRetry: [], ...extra });
    const shards = e.artifacts.filter((a) => a.kind === 'browser').sort((a, b) => a.shard! - b.shard!);
    const docs: Doc[] = [];
    const absent: string[] = [];
    const blocked: string[] = [];
    for (const s of shards) {
      const a = usable.get(s.name);
      const label = (p: string): string => `shard-${s.shard}:${p}`;
      if (!a) {
        (rowOf(s.name).state === 'missing' ? absent : blocked).push(...rowOf(s.name).problems.map(label));
        continue;
      }
      const doc = document(ci, a, e, e.attempt, s.job, 'browser-receipt', `browser-receipt-${s.shard}.json`);
      if (typeof doc === 'string') (doc === 'missing-document' ? absent : blocked).push(label(doc));
      else if ((doc.record['shard'] as { slot?: number } | null)?.slot !== s.shard) blocked.push(label('wrong-slot'));
      else docs.push(doc);
    }
    const receipts = docs.map((d) => d.record as unknown as Receipt);
    const counts: Record<string, number> = { shards: docs.length, expectedShards: shards.length };
    for (const r of receipts) for (const [k, v] of Object.entries({ ...r.counts, flaky: r.flaky ?? 0 })) counts[k] = (counts[k] ?? 0) + v;
    const failing = [...new Set(receipts.flatMap(brokenCases))].sort();
    const nowPassing = new Set(receipts.filter((r) => r.outcome === 'passed').flatMap((r) => r.completed));
    const recovered = new Set<string>();
    for (const [attempt, old] of received.attempts) {
      if (attempt >= e.attempt || received.blocked.has(attempt)) continue;
      for (const s of shards) {
        const before = old.artifacts.find((x) => x.name === s.name && x.outcome === 'verified');
        const prior = before ? document(ci, before, e, attempt, s.job, 'browser-receipt', `browser-receipt-${s.shard}.json`) : 'missing-document';
        if (typeof prior !== 'string') for (const id of brokenCases(prior.record as unknown as Receipt)) if (nowPassing.has(id) && !failing.includes(id)) recovered.add(id);
      }
    }
    const extra = { counts, recordDigest: docs.length ? recordDigest(docs.map((d) => d.digest)) : null, failing, recoveredOnRetry: [...recovered].sort() };
    if (receipts.some((r) => r.outcome === 'failed')) return row('failed', ['tests-failed', ...absent, ...blocked], extra);
    if (blocked.length) return row('blocked', [...blocked, ...absent], extra);
    if (absent.length) return row('missing', absent, extra);
    const set = ci.verifyReceipts(docs.map((d) => d.record), { total: shards.length, repository: e.repository, testedSha: e.testedSha, runId: e.runId, attempt: e.attempt });
    const codes = set.problems.map((p) => p.code);
    if (codes.length && codes.every((c) => c === 'all-skipped')) return row('skipped', codes, extra);
    if (!set.ok || receipts.some((r) => r.outcome !== 'passed')) return row('blocked', codes.length ? codes : ['shard-not-passed'], extra);
    // The product accepts a shard that only skipped, as long as another one ran something. Here it is not green.
    const idle = receipts.filter((r) => !r.counts?.['passed']).map((r) => `shard-${r.shard.slot}:all-skipped`);
    if (idle.length) return row('skipped', idle, extra);
    const p = passed('browser-receipt', docs);
    return row(p.state, p.problems, extra);
  })());

  const side = readSide(ci, input.sideRecords, e);

  let gate: EvidenceBundle['gate'] = { state: 'missing', route: null, jobs: [] };
  const g = input.gateNeeds;
  if (g && (g.runId !== e.runId || g.attempt !== e.attempt || g.testedSha !== e.testedSha)) gate = { state: 'blocked', route: null, jobs: [] };
  else if (g) {
    const verdict = ci.gate(g.needs, e.event);
    // Job names and results outside the gate table are caller text, so they are not repeated.
    const word = (s: string): string => (/^[A-Za-z0-9_()-]{1,64}$/.test(s) ? s : 'invalid');
    gate = { state: verdict.ok ? 'passed' : 'failed', route: word(verdict.route), jobs: verdict.rows.map((r) => ({ job: word(r.job), result: word(r.result), verdict: r.verdict === 'pass' ? 'pass' : 'fail' })) };
  }

  const consistent = admissionEpochs.size <= 1 && [...admissionEpochs].every((epoch) => Number.isSafeInteger(epoch) && epoch >= 0);
  const settled: readonly CheckRow[] = consistent ? checks : checks.map((check) => check.state === 'independently-verified'
    ? { ...check, state: 'blocked', problems: [...check.problems, 'admission-epoch-mismatch'] } : check);
  const counts = Object.fromEntries(EVIDENCE_STATES.map((s) => [s, settled.filter((c) => c.state === s).length])) as Record<EvidenceState, number>;
  const ci24 = input.ci24 ? readCi24(ci, input.ci24.receipt, { baseSha: input.ci24.baseSha, testedSha: e.testedSha, patchDigest: input.ci24.patchDigest }) : null;
  const highest = Math.max(e.attempt, ...received.attempts.keys(), ...received.blocked);
  // What was asked for has to be usable. A later attempt means that this one is no longer the result of the run.
  const superseded = highest > e.attempt;
  const sideOpen = side.some((s) => s.state !== 'synthetic' && s.state !== 'unverified');
  const ci24Open = ci24 !== null && !ci24.complete;
  const run = current && !wrongRun ? { status: current.run.status, result: current.run.conclusion } : null;
  const runFailed = run !== null && ['failure', 'timed_out', 'startup_failure'].includes(run.result ?? '');
  const runOpen = run?.status !== 'completed' || run.result !== 'success';
  const conclusion = counts.failed > 0 || gate.state === 'failed' || runFailed ? 'failed'
    : counts.missing + counts.blocked + counts.skipped > 0 || gate.state !== 'passed' || runOpen || superseded || sideOpen || ci24Open ? 'incomplete'
      : e.synthetic ? 'synthetic'
        : counts.unverified > 0 ? 'unverified' : 'independently-verified';

  const attempts = Array.from({ length: Math.min(highest, 1000) }, (_, i) => i + 1).map((attempt) => ({
    attempt,
    state: received.blocked.has(attempt) ? 'blocked' as const : received.attempts.has(attempt) ? 'delivered' as const : 'not-delivered' as const,
    artifacts: received.attempts.get(attempt)?.artifacts.length ?? 0,
  }));
  const { artifacts: _, ...identity } = e;
  const body = {
    schema: BUNDLE_SCHEMA, productPin: PRODUCT_SHA, identity, authorizesExecution: false, claimsRelease: false, run, conclusion,
    artifacts: [...artifacts].sort((a, b) => (a.name < b.name ? -1 : 1)),
    unexpectedArtifacts: (current?.artifacts.filter((a) => !e.artifacts.some((w) => w.name === a.name)).length ?? 0) + (current?.unnamed ?? 0),
    checks: settled, counts, gate,
    side, attempts, deliveryProblems: [...new Set(received.problems)].sort(),
    superseded, ci24,
  } as const;
  return deepFreeze({ ...body, digest: recordDigest(body) });
}
