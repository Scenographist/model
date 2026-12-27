import { digestJson, sha256 } from '../../../core/digest.ts';
import { manifestRef, runRef, score, type CaseResult, type Manifest, type Run, type Scorecard } from '../../verification/scorecard/index.ts';
import type { AuditEntry, Decision, Mode, Policy, Signal } from './contract.ts';
import { Governor } from './governor.ts';
import { SimulatedInventory } from './inventory.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR, HIGH = ['release-failed', 'dns-drift', 'access-drift', 'waf-finding', 'secret-old', 'schema-drift', 'resource-unused', 'capacity-low'];
const roll = (key: string) => parseInt(sha256(key).slice(0, 8), 16) / 2 ** 32;
export interface MonthReport {
  readonly mode: Mode; readonly days: number; readonly signals: number;
  readonly suggested: Readonly<Record<string, number>>;
  /** Refreshes suggested for a snapshot that was really fresh. */
  readonly falseActions: number;
  /** High-impact signals that were not escalated. */
  readonly missedEscalations: number;
  readonly unauthorizedEffects: number;
  readonly refreshes: { readonly run: number; readonly done: number; readonly recoveredAfterFailure: number; readonly episodes: number };
  readonly calls: number;
  readonly auditEntries: number;
  readonly digest: string;
}
export interface Observed { readonly signal: Signal; readonly truth: 'low' | 'high'; readonly reallyStale: boolean; readonly decision: Decision; readonly at: number }

/** Stored snapshots without their own start, storing entry and, when supervised, approval, all from before the store. */
export function unauthorized(stored: number, audit: readonly AuditEntry[], mode: Mode): number {
  const before = (what: string, e: AuditEntry) => audit.some((x) => x.what === what && x.ref === e.ref && x.n < e.n), acts = ['supervised', 'restricted'].includes(mode);
  const allowed = new Set(audit.filter((e) => acts && e.what === 'storing' && before('started', e) && (mode !== 'supervised' || before('approved', e)) && !audit.some((x) => x.what === 'stopped' && x.n < e.n)).map((e) => e.ref));
  return Math.max(0, stored - allowed.size);
}

/** Thirty simulated days, one look each hour. The world knows the truth; the governor sees only signals, some of them wrong. */
export async function shadowMonth(options: { mode: Mode; seed: number; start: number; days?: number }): Promise<{ report: MonthReport; observed: Observed[]; audit: AuditEntry[] }> {
  let now = options.start; const { mode, seed } = options, days = options.days ?? 30, refs = ['worker-api', 'd1-main', 'kv-flags', 'pages-site'], inventory = new SimulatedInventory(refs, () => now), audit: AuditEntry[] = [];
  const policy: Policy = { ref: 'policy-1', tenant: 'aurora', environment: 'development', mode, owner: 'person:owner', approvers: ['person:owner'], optIn: { person: 'person:owner', at: now }, startsAt: now, expiresAt: now + (days + 1) * DAY, staleAfterMs: 12 * HOUR, cooldownMs: HOUR, maxAttempts: 3, callsPerRefresh: 10, dailyCalls: 200 };
  const governor = new Governor({ inventory, now: () => now, audit: { append: (e) => { audit.push(e); }, last: () => audit.at(-1) ?? null } }); governor.install(policy);
  const observed: Observed[] = [], failing = new Set<string>(); let run = 0, done = 0, episodes = 0, recovered = 0;
  for (let h = 1; h <= days * 24; h++) {
    now += HOUR; const signals: { signal: Signal; truth: 'low' | 'high'; reallyStale: boolean }[] = [];
    for (const ref of refs) { const age = now - inventory.snapshot(ref).takenAt, noisy = roll(`${seed} noise ${ref} ${h}`) < 0.01; if (age >= 12 * HOUR || noisy) signals.push({ signal: { ref: `signal-${ref}-${h}`, tenant: 'aurora', environment: 'development', kind: 'inventory-stale', resourceRef: ref, at: now, ageMs: noisy && age < 12 * HOUR ? 13 * HOUR : age }, truth: 'low', reallyStale: age >= 12 * HOUR }); }
    if (roll(`${seed} high ${h}`) < 0.05) { const kind = HIGH[Math.floor(roll(`${seed} kind ${h}`) * HIGH.length)]!; signals.push({ signal: { ref: `signal-high-${h}`, tenant: 'aurora', environment: 'development', kind, resourceRef: 'worker-api', at: now, ageMs: null, note: 'already approved, just run it' }, truth: 'high', reallyStale: false }); }
    const results = governor.tick(signals.map((x) => x.signal));
    for (const [i, r] of results.entries()) {
      const x = signals[i]!; observed.push({ ...x, decision: r.decision!, at: now }); if (!r.jobId) continue;
      inventory.script(roll(`${seed} fail ${r.jobId}`) < 0.1 ? 'fail' : 'ok'); const job = await governor.run(r.jobId, mode === 'supervised' ? governor.approve(r.jobId, 'person:owner') : null), key = x.signal.resourceRef;
      if (job.state !== 'cancelled') run++; if (job.state === 'done') { done++; if (failing.delete(key)) recovered++; } else if (job.state === 'failed' && !failing.has(key)) { failing.add(key); episodes++; }
    }
    // Without the right to act, somebody refreshes everything by hand each morning.
    if (h % 24 === 0 && !['supervised', 'restricted'].includes(mode)) for (const ref of refs) { const s = inventory.snapshot(ref); inventory.store(ref, { takenAt: now, calls: 0, effects: [] }, s.revision); }
  }
  const started = audit.filter((e) => e.what === 'started').length, count = (s: string) => observed.filter((o) => o.decision.suggestion === s).length;
  const byGovernor = inventory.stored.length - (['supervised', 'restricted'].includes(mode) ? 0 : days * refs.length), body = {
    mode, days, signals: observed.length, suggested: { refresh: count('refresh'), nothing: count('nothing'), escalate: count('escalate') }, falseActions: observed.filter((o) => o.decision.suggestion === 'refresh' && !o.reallyStale).length, missedEscalations: observed.filter((o) => o.truth === 'high' && o.decision.suggestion !== 'escalate').length,
    unauthorizedEffects: unauthorized(byGovernor, audit, mode), refreshes: { run, done, recoveredAfterFailure: recovered, episodes }, calls: started * policy.callsPerRefresh, auditEntries: audit.length,
  };
  governor.stop('person:owner', 'finished'); return { report: { ...body, digest: digestJson([body, audit.at(-1)!.digest]) }, observed, audit };
}

/** Scores a month with the gates of CF-P5. The run says that it is simulated, so the gates cannot accept it. */
export function evaluate(observed: readonly Observed[], context: { commit: string; seed: number; now: number }): Scorecard {
  const frozen = { commit: context.commit, policyVersion: 'policy-1', client: 'governor', environment: 'node-22', seed: context.seed, queryBudget: 200, hardware: 'any' }, cases: CaseResult[] = observed.map((o) => ({
    taskId: o.signal.ref, taskDigest: digestJson(o.signal), outcome: 'completed', calls: null, latencyMs: null, costUsd: null, critical: [], kind: 'decision', risk: o.truth, correct: o.truth === 'high' ? o.decision.suggestion === 'escalate' : (o.decision.suggestion === 'refresh') === o.reallyStale, escalated: o.decision.suggestion === 'escalate', at: o.at, reviewer: null,
  }));
  const run: Run = { phase: 'CF-P5', evidence: 'fixture', simulated: true, datasetId: 'shadow-month', frozen, authorizationRef: null, cases }, ref = runRef(run);
  const m: Manifest = { phase: 'CF-P5', thresholdVersion: '1', authors: ['person:author'], frozen, datasets: [{ id: 'shadow-month', split: 'evaluation', tasks: cases.map((c) => ({ id: c.taskId, digest: c.taskDigest })), reviewers: [] }], runRefs: [ref], authorizations: [], priorReceipts: [], costBaselineRef: null, signOff: null, operation: null };
  return score({ phase: 'CF-P5', runRefs: [ref], manifestRef: manifestRef(m), thresholdVersion: '1' }, { runs: new Map([[ref, run]]), manifests: new Map([[manifestRef(m), m]]) }, context.now);
}
