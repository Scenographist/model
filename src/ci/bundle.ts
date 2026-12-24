import type { AdmissionAnswer } from '../admission/index.ts';
import { Refusal } from '../core/refusal.ts';
import { deepFreeze, HEX40, HEX64, recordDigest, sha256 } from '../policy/index.ts';
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from '../product/pin.ts';
import { readCi24 } from './ci24.ts';
import type { Ci24Report } from './ci24.ts';
import { attemptDirs, DeliveryError, readAttempt } from './delivery.ts';
import type { CollectedArtifact, CollectedAttempt } from './delivery.ts';
import type { GateRow, ProductCi } from './product-ci.ts';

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

export interface SideRecord {
  readonly kind: 'mutation' | 'dependency' | 'deployment';
  /** The commit the producer says it looked at, and the digest a trusted source gives for the bytes. */
  readonly testedSha: string;
  readonly digest: string;
  readonly bytes: Uint8Array | null;
}

export interface BundleInput {
  readonly expected: ExpectedRun;
  /** Directories in the layout of the product collector. The same run may be in more than one. */
  readonly deliveries: readonly string[];
  /** The `needs` object of the ci-gate job, or null when it was not collected. */
  readonly gateNeeds: unknown;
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
  readonly conclusion: 'failed' | 'incomplete' | 'synthetic' | 'unverified' | 'independently-verified';
  readonly artifacts: readonly ArtifactRow[];
  readonly unexpectedArtifacts: number;
  readonly checks: readonly CheckRow[];
  readonly counts: Readonly<Record<EvidenceState, number>>;
  readonly gate: { readonly state: 'passed' | 'failed' | 'missing'; readonly route: string | null; readonly jobs: readonly GateRow[] };
  readonly side: readonly { readonly kind: SideRecord['kind']; readonly state: EvidenceState; readonly problems: readonly string[]; readonly digest: string }[];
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
  const passed = (kind: 'test-events' | 'browser-receipt', docs: readonly Doc[]): { state: EvidenceState; problems: string[] } => {
    const answers = input.admission ? docs.map((d) => input.admission!(kind, d.record)) : [];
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
    const receipts = docs.map((d) => d.record as unknown as { outcome: string; counts: Record<string, number> | null; check: { problems: readonly { id?: string }[] }; flaky: number | null });
    const counts: Record<string, number> = { shards: docs.length, expectedShards: shards.length };
    for (const r of receipts) for (const [k, v] of Object.entries({ ...r.counts, flaky: r.flaky ?? 0 })) counts[k] = (counts[k] ?? 0) + v;
    const failing = [...new Set(receipts.flatMap((r) => r.check.problems.flatMap((p) => (p.id === undefined ? [] : [p.id]))))].sort();
    const extra = { counts, recordDigest: docs.length ? recordDigest(docs.map((d) => d.digest)) : null, failing };
    if (receipts.some((r) => r.outcome === 'failed')) return row('failed', ['tests-failed', ...absent, ...blocked], extra);
    if (blocked.length) return row('blocked', [...blocked, ...absent], extra);
    if (absent.length) return row('missing', absent, extra);
    const set = ci.verifyReceipts(docs.map((d) => d.record), { total: shards.length, repository: e.repository, testedSha: e.testedSha, runId: e.runId, attempt: e.attempt });
    const codes = set.problems.map((p) => p.code);
    if (codes.length && codes.every((c) => c === 'all-skipped')) return row('skipped', codes, extra);
    if (!set.ok || receipts.some((r) => r.outcome !== 'passed')) return row('blocked', codes.length ? codes : ['shard-not-passed'], extra);
    const p = passed('browser-receipt', docs);
    return row(p.state, p.problems, extra);
  })());

  const side = input.sideRecords.map((s) => {
    const problems: string[] = [];
    let state: EvidenceState = e.synthetic ? 'synthetic' : 'unverified';
    if (s.bytes === null) {
      state = 'missing';
      problems.push('not-delivered');
    } else {
      if (s.testedSha !== e.testedSha) problems.push('stale-revision');
      if (sha256(s.bytes) !== s.digest) problems.push('digest-mismatch');
      try {
        if (s.bytes.length > 8 * 1024 ** 2) problems.push('too-large');
        else ci.parse(s.bytes);
      } catch {
        problems.push('malformed-document');
      }
      if (problems.length) state = 'blocked';
    }
    return { kind: s.kind, state, problems, digest: HEX64.test(s.digest) ? s.digest : 'invalid' };
  });

  let gate: EvidenceBundle['gate'] = { state: 'missing', route: null, jobs: [] };
  if (input.gateNeeds !== null && input.gateNeeds !== undefined) {
    const verdict = ci.gate(input.gateNeeds, e.event);
    // Job names and results outside the gate table are caller text, so they are not repeated.
    const word = (s: string): string => (/^[A-Za-z0-9_()-]{1,64}$/.test(s) ? s : 'invalid');
    gate = { state: verdict.ok ? 'passed' : 'failed', route: word(verdict.route), jobs: verdict.rows.map((r) => ({ job: word(r.job), result: word(r.result), verdict: r.verdict === 'pass' ? 'pass' : 'fail' })) };
  }

  const counts = Object.fromEntries(EVIDENCE_STATES.map((s) => [s, checks.filter((c) => c.state === s).length])) as Record<EvidenceState, number>;
  const ci24 = input.ci24 ? readCi24(ci, input.ci24.receipt, { baseSha: input.ci24.baseSha, testedSha: e.testedSha, patchDigest: input.ci24.patchDigest }) : null;
  const highest = Math.max(e.attempt, ...received.attempts.keys(), ...received.blocked);
  // What was asked for has to be usable. A later attempt means that this one is no longer the result of the run.
  const superseded = highest > e.attempt;
  const sideOpen = side.some((s) => s.state === 'missing' || s.state === 'blocked');
  const ci24Open = ci24 !== null && (ci24.securityCases.satisfied < 12 || ci24.scenarios.satisfied < 12);
  const conclusion = counts.failed > 0 || gate.state === 'failed' ? 'failed'
    : counts.missing + counts.blocked + counts.skipped > 0 || gate.state === 'missing' || superseded || sideOpen || ci24Open ? 'incomplete'
      : e.synthetic ? 'synthetic'
        : counts.unverified > 0 ? 'unverified' : 'independently-verified';

  const attempts = Array.from({ length: Math.min(highest, 1000) }, (_, i) => i + 1).map((attempt) => ({
    attempt,
    state: received.blocked.has(attempt) ? 'blocked' as const : received.attempts.has(attempt) ? 'delivered' as const : 'not-delivered' as const,
    artifacts: received.attempts.get(attempt)?.artifacts.length ?? 0,
  }));
  const { artifacts: _, ...identity } = e;
  const body = {
    schema: BUNDLE_SCHEMA, productPin: PRODUCT_SHA, identity, authorizesExecution: false, claimsRelease: false, conclusion,
    artifacts: [...artifacts].sort((a, b) => (a.name < b.name ? -1 : 1)),
    unexpectedArtifacts: (current?.artifacts.filter((a) => !e.artifacts.some((w) => w.name === a.name)).length ?? 0) + (current?.unnamed ?? 0),
    checks, counts, gate,
    side: side.sort((a, b) => (`${a.kind}${a.digest}` < `${b.kind}${b.digest}` ? -1 : 1)),
    attempts, deliveryProblems: [...new Set(received.problems)].sort(),
    superseded, ci24,
  } as const;
  return deepFreeze({ ...body, digest: recordDigest(body) });
}
