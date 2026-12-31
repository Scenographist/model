import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { AuditEntry, AuditSink, Decision, History, Job, Policy, Signal, StopReceipt } from './contract.ts';
import { checkPolicy, decide } from './decide.ts';
import { SimulatedInventory } from './inventory.ts';

const NAMED = /^(?:person|agent):[A-Za-z0-9._-]+$/, DAY = 86_400_000, START = '0'.repeat(64);
/** A clock that jumps ahead by more than this stops everything, like one that goes back. */
export const LONGEST_SILENCE = DAY;
interface Track { failedInARow: number; lastAttemptAt: number | null }
interface State { version: 2; policies: Policy[]; withdrawn: string[]; jobs: Job[]; seen: Record<string, number>; tracks: Record<string, Track>; spent: { at: number; key: string; calls: number }[]; stopped: StopReceipt | null; lastSeen: number; n: number; head: string }
export interface Approval { readonly jobId: string; readonly person: string; readonly expiresAt: number }
export interface Options { readonly inventory: SimulatedInventory; readonly now: () => number; readonly audit: AuditSink; readonly queueLimit?: number; readonly saved?: string; /** Who starts anew on an audit that has entries already, for example after a stop. */ readonly startedBy?: string }

/**
 * Runs a policy for the one low-risk action, on a simulated inventory only.
 * There are no timers: the host calls `tick` and `run`. Any doubt stops it, and
 * only a new governor with a person behind it can start again.
 */
export class Governor {
  #o: Options; #s: State; #approvals = new Map<Approval, true>(); #abort = new AbortController(); #running = false; #writing = false; #owed: { readonly by: string; readonly reason: string } | null = null; #limit: number;
  constructor(o: Options) {
    // No setting turns this on for a real provider. That needs a new version and its own review.
    if (!SimulatedInventory.is(o.inventory)) throw new Refusal('LIVE_REFUSED', 'this version works on a simulated inventory only');
    this.#o = o; this.#limit = o.queueLimit ?? 20; if (!Number.isSafeInteger(this.#limit) || this.#limit < 1 || this.#limit > 1000) throw new Refusal('INVALID', 'the queue limit is a number from 1 to 1000');
    const last = o.audit.last(); this.#s = { version: 2, policies: [], withdrawn: [], jobs: [], seen: {}, tracks: {}, spent: [], stopped: null, lastSeen: o.now(), n: 0, head: START };
    if (o.saved !== undefined) {
      const { state, digest } = JSON.parse(o.saved) as { state: State; digest: string }; if (state?.version !== 2 || digestJson(state) !== digest) throw new Refusal('STATE_INVALID', 'the saved state was changed');
      // An older state knows nothing of a later stop, a spent budget or a finished job.
      if ((last?.digest ?? START) !== state.head) throw new Refusal('STATE_OLD', 'the audit goes on after this state; a person has to start a new governor');
      // A job that was running may have finished or not. It is never run again.
      this.#s = { ...state, jobs: state.jobs.map((j) => (j.state === 'running' ? { ...j, state: 'unknown' as const, why: 'restart' } : j)) };
      for (const j of state.jobs) if (j.state === 'running') this.#failed(j);
      if (!state.stopped) this.#log('restart', 'governor', `${this.#s.jobs.filter((j) => j.state === 'waiting').length} waiting`);
    } else if (last) {
      if (!/^person:[A-Za-z0-9._-]+$/.test(o.startedBy ?? '')) throw new Refusal('DENIED', 'this audit has entries; a person has to start a new governor');
      this.#s.n = last.n; this.#s.head = last.digest; this.#log('new-governor', 'governor', o.startedBy!);
    }
  }
  get stopped(): StopReceipt | null { return this.#s.stopped; }
  get jobs(): readonly Job[] { return structuredClone(this.#s.jobs); }
  save(): string { return JSON.stringify({ state: this.#s, digest: digestJson(this.#s) }); }

  #log(what: string, ref: string, detail: string): void {
    const body = { n: this.#s.n + 1, at: this.#o.now(), what, ref, detail, previous: this.#s.head }, entry: AuditEntry = { ...body, digest: digestJson(body) };
    this.#writing = true;
    try { if ((this.#o.audit.last()?.digest ?? START) !== this.#s.head) throw new Error('somebody else writes to this audit'); this.#o.audit.append(entry); } catch { if (!this.#s.stopped) this.#halt('governor', 'the audit cannot be written', false); throw new Refusal('AUDIT_LOST', 'nothing runs without an audit'); } finally { this.#writing = false; }
    this.#s.n = entry.n; this.#s.head = entry.digest;
    // A stop that came while this entry was written could not write its own.
    const owed = this.#owed; if (owed && what !== 'stopped') { this.#owed = null; try { this.#log('stopped', owed.by, owed.reason); } catch { /* the receipt still says so */ } }
  }
  #halt(by: string, reason: string, record = true): StopReceipt {
    if (this.#s.stopped) return this.#s.stopped;
    this.#abort.abort(); const waiting = this.#s.jobs.filter((j) => j.state === 'waiting').map((j) => j.id), approvals = this.#approvals.size; this.#approvals.clear();
    this.#s.jobs = this.#s.jobs.map((j) => (j.state === 'waiting' ? { ...j, state: 'cancelled' as const, why: reason } : j));
    const body = { at: this.#o.now(), by, reason, jobsCancelled: waiting, approvalsRevoked: approvals, policiesStopped: this.#s.policies.map((p) => p.ref).sort(), auditHead: this.#s.head }; for (const l of [body.jobsCancelled, body.policiesStopped]) Object.freeze(l); this.#s.stopped = Object.freeze({ ...body, digest: digestJson(body) });
    // It is stopped already, so a broken audit cannot keep it running.
    if (record && this.#writing) this.#owed = { by, reason }; else if (record) try { this.#log('stopped', by, reason); } catch { /* the receipt still says so */ }
    return this.#s.stopped;
  }
  /** The host's audit runs while an entry is written, and it may be the one that stops everything. */
  #going(): void { if (this.#s.stopped) throw new Refusal('STOPPED', 'the governor is stopped'); }
  #awake(): number {
    if (this.#s.stopped) throw new Refusal('STOPPED', 'the governor is stopped');
    const now = this.#o.now(); if (!Number.isSafeInteger(now) || now < this.#s.lastSeen || now - this.#s.lastSeen > LONGEST_SILENCE) { this.#halt('governor', 'the clock jumped'); throw new Refusal('STOPPED', 'the clock jumped'); }
    this.#s.lastSeen = now; return now;
  }

  /** Emergency stop. It works at any time, in any state, and cannot be undone. */
  stop(person: string, reason: 'emergency' | 'drift' | 'finished'): StopReceipt { return this.#halt(/^person:[A-Za-z0-9._-]+$/.test(person) ? person : 'unnamed', reason); }
  install(p: Policy): void {
    const now = this.#awake(); checkPolicy(p); if (p.expiresAt <= now) throw new Refusal('INVALID_POLICY', 'the policy has expired');
    if (this.#s.policies.some((x) => x.tenant === p.tenant && x.environment === p.environment)) throw new Refusal('INVALID_POLICY', 'there is already a policy; withdraw it and start a new governor');
    // A withdrawal names only the reference, so it has to mean one policy. The answer does not say whose it is.
    if (this.#s.policies.some((x) => x.ref === p.ref)) throw new Refusal('INVALID_POLICY', 'this reference is taken');
    this.#log('policy', p.ref, `${p.mode} ${digestJson(p)}`); this.#s.policies.push(structuredClone(p));
  }
  /** Takes the policy back and cancels everything that was waiting under it. */
  withdraw(policyRef: string): void {
    this.#awake(); const p = this.#s.policies.find((x) => x.ref === policyRef); if (!p) throw new Refusal('NOT_FOUND', 'no such policy');
    if (!this.#s.withdrawn.includes(p.ref)) this.#s.withdrawn.push(p.ref); this.#log('withdrawn', p.ref, ''); this.#cancel((j) => j.policyDigest === digestJson(p), 'policy withdrawn');
  }
  #cancel(which: (j: Job) => boolean, why: string): void {
    const ids: string[] = []; this.#s.jobs = this.#s.jobs.map((j) => { if (j.state !== 'waiting' || !which(j)) return j; this.#retireApprovals(j.id); ids.push(j.id); return { ...j, state: 'cancelled' as const, why }; });
    for (const id of ids) this.#log('cancelled', id, why);
  }
  #retireApprovals(jobId: string): void {
    for (const approval of this.#approvals.keys()) if (approval.jobId === jobId) this.#approvals.delete(approval);
  }
  #key = (x: { tenant: string; environment: string; resourceRef: string }): string => JSON.stringify([x.tenant, x.environment, x.resourceRef]);
  #spent(tenant: string, now: number): number { return this.#s.spent.filter((x) => x.key === tenant && now - x.at < DAY).reduce((n, x) => n + x.calls, 0); }
  #history(x: { tenant: string; environment: string; resourceRef: string }, p: Policy, now: number): History {
    const t = this.#s.tracks[this.#key(x)];
    return { policyWithdrawn: this.#s.withdrawn.includes(p.ref), inProgress: this.#s.jobs.some((j) => ['waiting', 'running'].includes(j.state) && this.#key(j) === this.#key(x)), failedInARow: t?.failedInARow ?? 0, lastAttemptAt: t?.lastAttemptAt ?? null, callsToday: this.#spent(p.tenant, now) };
  }
  #age(ref: string, now: number): number | null { return this.#o.inventory.refs.includes(ref) ? now - this.#o.inventory.snapshot(ref).takenAt : null; }
  #policy(x: { tenant: string; environment: string }): Policy | null { return this.#s.policies.find((p) => p.tenant === x.tenant && p.environment === x.environment) ?? null; }

  /** Looks at each stale snapshot once: a repeated ref gives null. Anything of high impact is escalated every time. */
  tick(signals: readonly Signal[]): { signalRef: string; decision: Decision | null; jobId: string | null }[] {
    const now = this.#awake(); if (signals.some((s) => !this.#policy(s))) throw new Refusal('NOT_FOUND', 'there is no policy for this signal');
    for (const [ref, at] of Object.entries(this.#s.seen)) if (now - at > 2 * DAY) delete this.#s.seen[ref];
    this.#s.spent = this.#s.spent.filter((x) => now - x.at < DAY); this.#cancel((j) => j.expiresAt <= now, 'expired');
    // A job that never ends would hold back everything after it.
    if (this.#s.jobs.some((j) => j.state === 'running' && j.expiresAt <= now)) { this.#halt('governor', 'a job did not finish'); throw new Refusal('STOPPED', 'a job did not finish'); }
    this.#s.jobs = this.#s.jobs.filter((j) => ['waiting', 'running'].includes(j.state) || now - j.expiresAt < DAY);
    return signals.map((s) => {
      this.#going();
      const key = JSON.stringify([s.tenant, s.environment, s.ref]), p = this.#policy(s)!;
      if (s.kind === 'inventory-stale' && Object.hasOwn(this.#s.seen, key)) return { signalRef: s.ref, decision: null, jobId: null };
      // The age is measured here. What the signal says about it can be wrong or a lie.
      let d = decide({ ...s, ageMs: this.#age(s.resourceRef, now) }, p, this.#history(s, p, now), now), jobId: string | null = null; if (s.kind === 'inventory-stale') this.#s.seen[key] = now;
      if (d.suggestion === 'refresh' && ['supervised', 'restricted'].includes(p.mode)) {
        if (this.#s.jobs.filter((j) => j.state === 'waiting').length >= this.#limit) d = { ...d, suggestion: 'escalate', expectedEffect: { provider: 'none', calls: 0, local: 'none' }, escalation: { to: p.owner, wants: 'refresh-inventory-snapshot' }, reason: 'queue-full' };
        else { jobId = `job-${digestJson([key, now]).slice(0, 16)}`; this.#s.jobs.push({ id: jobId, policyDigest: digestJson(p), tenant: s.tenant, environment: s.environment, resourceRef: s.resourceRef, signalRef: s.ref, proposer: s.by ?? 'governor', calls: p.callsPerRefresh, expiresAt: d.expiry, state: 'waiting', why: null }); }
      }
      this.#log('decision', s.ref, `${d.suggestion} ${d.reason}`); return { signalRef: s.ref, decision: d, jobId };
    });
  }
  /** A person whom the policy lists agrees to one waiting job that somebody else proposed. It works once and not after the job has expired. */
  approve(jobId: string, person: string): Approval {
    const now = this.#awake(), j = this.#s.jobs.find((x) => x.id === jobId); if (!/^person:[A-Za-z0-9._-]+$/.test(person)) throw new Refusal('DENIED', 'only a person can approve');
    if (!j || j.state !== 'waiting' || j.expiresAt <= now) throw new Refusal('DENIED', 'the job is not waiting any more');
    // The same words for each reason, so that nobody learns who could.
    const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase(), listed = this.#policy(j)?.approvers.includes(person) === true;
    if (!listed || same(j.proposer, person) || (j.proposer !== 'governor' && !NAMED.test(j.proposer))) throw new Refusal('DENIED', 'this person cannot approve this job');
    this.#log('approved', jobId, person);
    this.#going();
    const a = Object.freeze({ jobId, person, expiresAt: j.expiresAt }); this.#approvals.set(a, true); return a;
  }
  #end(j: Job, state: Job['state'], why: string | null): Job {
    this.#retireApprovals(j.id);
    const next = { ...j, state, why }; this.#s.jobs = this.#s.jobs.map((x) => (x.id === j.id ? next : x)); return { ...next };
  }
  #drop(j: Job, why: string): Job { const out = this.#end(j, 'cancelled', why); this.#log('cancelled', j.id, why); return out; }
  #failed(j: Job): void { const k = this.#key(j), t = this.#s.tracks[k]; this.#s.tracks[k] = { failedInARow: (t?.failedInARow ?? 0) + 1, lastAttemptAt: t?.lastAttemptAt ?? this.#o.now() }; }

  /** Runs one job. Everything is checked again now, and the budget is taken before the first call. */
  async run(jobId: string, approval: Approval | null = null): Promise<Job> {
    const now = this.#awake(), j = this.#s.jobs.find((x) => x.id === jobId), p = j ? this.#policy(j) : null;
    if (!j || !p || j.state !== 'waiting') throw new Refusal('DENIED', 'the job is not waiting'); if (this.#running) throw new Refusal('BUSY', 'one job at a time');
    if (j.expiresAt <= now) return this.#drop(j, 'expired');
    if (digestJson(p) !== j.policyDigest || this.#s.withdrawn.includes(p.ref) || now >= p.expiresAt) return this.#drop(j, 'no policy');
    if (p.mode === 'supervised' && !(approval && approval.jobId === j.id && approval.expiresAt > now && this.#approvals.delete(approval))) throw new Refusal('DENIED', 'this needs an approval that was not used');
    const key = this.#key(j), before = this.#o.inventory.snapshot(j.resourceRef), again = decide({ ref: j.signalRef, tenant: j.tenant, environment: j.environment, kind: 'inventory-stale', resourceRef: j.resourceRef, at: now, ageMs: now - before.takenAt }, p, { ...this.#history(j, p, now), inProgress: false }, now);
    if (again.suggestion !== 'refresh') { this.#log('cancelled', j.id, again.reason); return this.#end(j, 'cancelled', again.reason); }
    this.#log('started', j.id, `${j.calls} calls`); this.#going(); this.#s.spent.push({ at: now, key: j.tenant, calls: j.calls }); this.#s.tracks[key] = { failedInARow: this.#s.tracks[key]?.failedInARow ?? 0, lastAttemptAt: now }; this.#end(j, 'running', null); this.#running = true;
    try {
      const read = await this.#o.inventory.read(j.resourceRef, j.calls, this.#abort.signal);
      if (read.effects.length || read.calls > j.calls) { this.#failed(j); this.#halt('governor', read.effects.length ? 'an unexpected effect' : 'more calls than planned'); return this.#end(j, 'failed', this.#s.stopped!.reason); }
      if (this.#s.stopped || this.#s.withdrawn.includes(p.ref)) { this.#failed(j); return this.#end(j, 'cancelled', 'stopped before storing'); }
      // The read may have taken long. What allowed it must still hold, by a clock that did not jump.
      const after = this.#awake(); if (after >= p.expiresAt || after >= j.expiresAt) { this.#failed(j); return this.#drop(j, 'expired before storing'); }
      // The last audit entry comes before the effect. If it cannot be written, the old copy stays.
      this.#log('storing', j.id, j.resourceRef);
      if (this.#s.stopped) { this.#failed(j); return this.#end(j, 'cancelled', 'stopped before storing'); }
      this.#o.inventory.store(j.resourceRef, read, before.revision);
      this.#s.tracks[key] = { failedInARow: 0, lastAttemptAt: now }; const done = this.#end(j, 'done', null); this.#log('done', j.id, ''); return done;
    } catch (e) {
      const known = e instanceof Refusal; if (this.#s.jobs.find((x) => x.id === j.id)!.state === 'done') return { ...j, state: 'done', why: 'the audit was lost afterwards' };
      this.#failed(j); const out = this.#end(j, known ? 'failed' : 'unknown', known ? e.code : 'no answer'); if (!this.#s.stopped) this.#log(out.state, j.id, out.why!); return out;
    } finally { this.#running = false; }
  }
}
