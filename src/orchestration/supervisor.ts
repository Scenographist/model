import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import { canonicalJson, git, HEX40, patchEffect, plainRepository, recordDigest, safePath, sha256 } from '../policy/index.ts';
import { requireCommit } from '../product/git.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import type { Tool } from './functions.ts';
import { evaluationsOf, qualify } from './qualify.ts';
import { project } from './projection.ts';
import type { Projection } from './projection.ts';
import type { Assignment, PlanQualification, QualifyInput, TeamAuthority } from './qualify.ts';
import type { BrokerAnswer, Challenge, ExternalRequest, HumanApproval, LeaseAnswer, Problem, Review, Role, Scope, TeamApi, TeamStore, Worktree } from './team-api.ts';

/** No product session driver exists at the pin, so nothing here can start an agent. */
export const SESSION_DRIVER = Object.freeze({ available: false, reason: 'the pinned product has no session driver' });

const STATE = 'sceno.model.supervisor-state/v1';
const MAX_STATE = 8 * 1024 ** 2;
const WORKTREE = /^int36-wt-[A-Za-z0-9]{6}$/;

/** A finished patch as the trusted review channel recorded it. Agents cannot write this. */
export interface Delivery {
  readonly repository: string;
  readonly patch: Buffer;
  readonly author: string;
  readonly leaseEpoch: number;
  readonly branch: string;
  readonly headSha: string;
  readonly reviews: readonly Review[];
  readonly challenges: readonly Challenge[];
}

export interface SupervisorOptions {
  readonly api: TeamApi;
  /** A private directory. It holds the product's team state and this class's own record beside it. */
  readonly root: string;
  readonly clock: Clock;
  readonly authority: TeamAuthority;
  /** Agent identity to role. */
  readonly roster: Readonly<Record<string, string>>;
  /** Anything but `false` stops all work. */
  readonly stopped: () => unknown;
  readonly deliveryOf: (runId: string, subtaskId: string) => Delivery | null;
  readonly isApproved: (approvalDigest: string) => boolean;
}

export interface Lease {
  readonly key: string;
  /** The run it belongs to. A later run has the same key, and its epochs start again. */
  readonly runId: string;
  readonly subtaskId: string;
  readonly agentId: string;
  readonly epoch: number;
  readonly expiresAt: number;
  readonly mode: 'live' | 'rehearsal';
  /** Aborts when the lease is halted. Pass it to whatever runs on the lease's behalf. */
  readonly signal: AbortSignal;
}
export type Answer<T = object> = ({ readonly granted: true } & T) | { readonly granted: false; readonly reason: string; readonly waitingFor?: readonly string[] };
const no = (reason: string, waitingFor?: readonly string[]): { granted: false; reason: string; waitingFor?: readonly string[] } => ({ granted: false, reason, ...(waitingFor ? { waitingFor } : {}) });

interface Run { scope: Scope; plan: QualifyInput['plan']; roles: readonly Role[]; qualification: PlanQualification }
interface State {
  revoked: string[];
  runs: Record<string, Run>;
  /** Use of each subtask's budget. It survives a new lease, so taking over does not refill it. */
  used: Record<string, { startedAt: number; toolCalls: number; outputTokens: number }>;
  worktrees: Record<string, { dir: string; repository: string; branch: string; baseSha: string; epoch: number; agentId: string; runId: string }>;
}
/** Waits up to a quarter of a second for another supervisor to finish. */
const LOCK_TRIES = 50;
const EMPTY: State = { revoked: [], runs: {}, used: {}, worktrees: {} };

/** One file, replaced whole under a lock. A missing or damaged file stops work instead of starting empty. */
class StateFile {
  readonly #file: string;
  readonly #lock: string;
  constructor(root: string) {
    this.#file = join(root, 'supervisor.json');
    this.#lock = join(root, 'supervisor.lock');
  }

  read(): State {
    let fd: number;
    try {
      fd = openSync(this.#file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      throw new Refusal('no-supervisor-state', 'the supervisor state is missing');
    }
    try {
      const stat = fstatSync(fd);
      const doc = stat.isFile() && stat.size <= MAX_STATE ? (JSON.parse(readFileSync(fd, 'utf8')) as { schema?: unknown; digest?: unknown; state?: State }) : {};
      if (doc.schema === STATE && doc.state && doc.digest === recordDigest(doc.state)) return doc.state;
    } catch { /* refused below */ } finally {
      closeSync(fd);
    }
    throw new Refusal('invalid-supervisor-state', 'the supervisor state is damaged');
  }

  #write(state: State, flag: 'wx' | 'w'): void {
    const bytes = canonicalJson({ schema: STATE, digest: recordDigest(state), state });
    if (Buffer.byteLength(bytes) > MAX_STATE) throw new Refusal('supervisor-state-full', 'the supervisor state is too large');
    const target = flag === 'wx' ? this.#file : `${this.#file}.next`;
    if (flag === 'w') rmSync(target, { force: true });
    const fd = openSync(target, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (flag === 'w') renameSync(target, this.#file);
    // Without this a revocation could be lost with the power.
    const dir = openSync(dirname(this.#file), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }

  create(): void {
    this.#write(EMPTY, 'wx');
  }

  /** Runs with the lock held. A lock left by a crash is never taken over: then everything here is refused. */
  locked<T>(run: (state: State) => T): T {
    for (let tries = 0; ; tries++) {
      try {
        mkdirSync(this.#lock, { mode: 0o700 });
        break;
      } catch {
        if (tries === LOCK_TRIES) throw new Refusal('supervisor-busy', 'another supervisor holds the lock');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      return run(this.read());
    } finally {
      rmdirSync(this.#lock);
    }
  }

  /** As `locked`, and saves. `undo` takes back what `change` did elsewhere when the save fails. */
  update<T>(change: (state: State) => T, undo?: (result: T, state: State) => void): T {
    return this.locked((state) => {
      const result = change(state);
      try {
        this.#write(state, 'w');
      } catch (error) {
        undo?.(result, state);
        throw error;
      }
      return result;
    });
  }
}

/**
 * Runs the product's TeamStore with the checks it leaves to its caller: time
 * from one clock, qualified assignments, tool and budget limits, one writer in
 * one worktree, review by known identities, and a halt that reaches the work.
 * It starts no agent, and nothing it returns reaches outside this host.
 */
export class Supervisor {
  readonly #o: SupervisorOptions;
  readonly #root: string;
  readonly #state: StateFile;
  readonly #live = new Map<string, { stop: AbortController; lease: Lease }>();

  constructor(options: SupervisorOptions) {
    this.#o = options;
    this.#root = realpathSync(options.root);
    this.#state = new StateFile(this.#root);
  }

  /** Once for each directory. */
  create(): void {
    this.#store().create();
    this.#state.create();
  }

  /** The product drops the lease of an agent that is not on the roster it is given, so a revoked one is left out. */
  #store(state?: State): TeamStore {
    const revoked = new Set(state?.revoked ?? []);
    const roster = Object.fromEntries(Object.entries(this.#o.roster).filter(([agent]) => !revoked.has(agent)));
    return new this.#o.api.TeamStore(this.#root, { roster, reviewOf: (runId, id) => this.#review(runId, id), isApproved: (d) => this.#o.isApproved(d) === true });
  }

  #stopped(): boolean {
    try {
      return this.#o.stopped() !== false;
    } catch {
      return true;
    }
  }

  /**
   * Qualifies a plan and registers it. A plan with abstentions is registered
   * too: its other subtasks can go on, and the abstained ones wait for a person.
   */
  register(input: QualifyInput & { readonly scope: Scope; readonly humans: readonly string[] }): { readonly key: string; readonly qualification: PlanQualification; readonly forHumans: readonly Assignment[] } {
    if (this.#stopped()) throw new Refusal('emergency-stop', 'work is stopped');
    if (!input.humans.length || input.humans.some((h) => Object.hasOwn(this.#o.roster, h))) throw new Refusal('invalid-humans', 'an approver must be a named person who is not an agent');
    const qualification = qualify(this.#o.api, this.#o.authority, input);
    const { scope, plan, roles, evaluations, humans } = input;
    const key = this.#state.update((state) => {
      const r = this.#store(state).register({ scope, plan, roles, evaluations: evaluationsOf(evaluations, input.model), policy: qualification.policy, humans });
      if (!r.ok) throw new Refusal('registration-refused', r.reason ?? 'the product refused the plan');
      state.runs[r.key] = structuredClone({ scope, plan, roles: roles.roles, qualification });
      return r.key;
    }, (k, state) => { this.#store(state).retire(k); });
    return { key, qualification, forHumans: qualification.assignments.filter((a) => a.outcome === 'human') };
  }

  claim(key: string, subtaskId: string, agentId: string, ttlMs: number): Answer<{ lease: Lease }> {
    if (this.#stopped()) return no('emergency-stop');
    const id = `${key}/${subtaskId}`;
    return this.#state.update((state) => {
      const run = runOf(state, key);
      const a = run?.qualification.assignments.find((x) => x.subtaskId === subtaskId);
      if (!run || !a) return no('unknown-subtask');
      if (a.outcome !== 'assigned') return no('needs-human');
      if (state.revoked.includes(agentId)) return no('agent-revoked');
      const lost = this.#unauthorized(run);
      if (lost) return no(lost);
      if (this.#overtime(state, id, run)) return no('budget-spent');
      const r = this.#store(state).claim(key, subtaskId, agentId, this.#o.clock.now(), ttlMs);
      if (!r.granted) return no(r.reason ?? 'refused', r.waitingFor);
      // The product granted a new epoch, so an earlier holder's work here is over.
      this.#live.get(id)?.stop.abort('superseded');
      const stop = new AbortController();
      state.used[id] ??= { startedAt: this.#o.clock.now(), toolCalls: 0, outputTokens: 0 };
      try {
        this.#discard(state, id);
      } catch (error) {
        this.#store(state).release(key, subtaskId, agentId, r.epoch!);
        throw error;
      }
      const lease: Lease = Object.freeze({ key, runId: run.scope.runId, subtaskId, agentId, epoch: r.epoch!, expiresAt: r.expiresAt!, mode: run.qualification.mode, signal: stop.signal });
      this.#live.set(id, { stop, lease });
      return { granted: true as const, lease };
    }, (a, state) => {
      if (!a.granted) return;
      this.#live.delete(id);
      this.#store(state).release(key, subtaskId, agentId, a.lease.epoch);
    });
  }

  #overtime(state: State, id: string, run: Run): boolean {
    const used = state.used[id];
    return used !== undefined && this.#o.clock.now() - used.startedAt > run.qualification.budget.maxWallMs;
  }

  /** Whether what qualified a run still stands. */
  #unauthorized(run: Run): string | null {
    const { mode, model, rolesDigest, evaluationsDigest } = run.qualification;
    if (!this.#o.authority.roles.has(rolesDigest)) return 'roles-withdrawn';
    if (!this.#o.authority.evaluations.has(evaluationsDigest)) return 'evaluations-withdrawn';
    return mode === 'live' && this.#o.authority.authorizeModel(model).granted !== true ? 'model-not-authorized' : null;
  }

  /**
   * Checked before every use of a lease. A lease that fails is halted: its
   * signal aborts, the product frees it, and its worktree is removed.
   */
  fence(lease: Lease): Answer {
    const live = this.#held(lease);
    if (!live) return no('stale-lease');
    // A stop and an expiry reach the work even when the record cannot be read.
    let reason = this.#stopped() ? 'emergency-stop' : live.stop.signal.aborted ? 'halted' : this.#o.clock.now() >= live.lease.expiresAt ? 'expired' : null;
    try {
      reason ??= this.#state.locked((state) => this.#check(state, lease));
    } catch (error) {
      reason = error instanceof Refusal ? error.code : 'lease-check-failed';
      // Somebody else is at work, or crashed. Nothing is known, so nothing is allowed, and nothing is thrown away.
      if (reason === 'supervisor-busy') return no(reason);
    }
    if (reason === null) return { granted: true };
    live.stop.abort(reason);
    try {
      this.halt(lease, reason);
    } catch { /* The work is aborted. Its entry stays, so that a later call or sweep cleans up. */ }
    return no(reason);
  }

  /** The entry of a lease given out here. The signal is one object for each claim, so a lease of an earlier run cannot pass for a new one. */
  #held(lease: Lease): { readonly stop: AbortController; lease: Lease } | null {
    const live = this.#live.get(`${lease.key}/${lease.subtaskId}`);
    return live && live.stop.signal === lease.signal && live.lease.epoch === lease.epoch && live.lease.agentId === lease.agentId && live.lease.runId === lease.runId ? live : null;
  }

  /** Every grant asks this under the lock that it is made under, so that nothing can change in between. */
  #check(state: State, lease: Lease): string | null {
    const run = runOf(state, lease.key);
    const reason = this.#stopped() ? 'emergency-stop' : state.revoked.includes(lease.agentId) ? 'agent-revoked' : lease.signal.aborted ? 'halted' : !run ? 'unknown-subtask' : run.scope.runId !== lease.runId ? 'stale-lease' : this.#overtime(state, `${lease.key}/${lease.subtaskId}`, run) ? 'budget-spent' : this.#unauthorized(run);
    if (reason) return reason;
    // A renewal by one millisecond is the product's only question that checks holder, epoch, expiry and clock together.
    const r = this.#store(state).renew(lease.key, lease.subtaskId, lease.agentId, this.#o.clock.now(), 1, lease.epoch);
    return r.granted ? null : r.reason ?? 'refused';
  }

  /** What a lease was given for, from the registered plan. */
  assignment(lease: Lease): Answer<{ scope: Scope; planDigest: string; baseSha: string; branch: string; paths: readonly string[] }> {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    const { run, subtask } = permitted(this.#state.read(), lease, 'propose_patch');
    return { granted: true, scope: run.scope, planDigest: run.qualification.planDigest, baseSha: run.plan.baseSha, branch: subtask.branch, paths: subtask.paths };
  }

  /**
   * Checks every lease this supervisor gave out and halts the ones that fail.
   * An expiry or a revocation made elsewhere is otherwise only noticed at the
   * next use, so whoever embeds this calls it on a timer.
   */
  sweep(): readonly { readonly lease: Lease; readonly reason: string }[] {
    return [...this.#live.values()].flatMap(({ lease }) => {
      const a = this.fence(lease);
      return a.granted || a.reason === 'supervisor-busy' ? [] : [{ lease, reason: a.reason }];
    });
  }

  renew(lease: Lease, ttlMs: number): Answer<{ lease: Lease }> {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    const r = this.#state.locked((state): LeaseAnswer => {
      const lost = this.#check(state, lease);
      return lost ? { granted: false, reason: lost } : this.#store(state).renew(lease.key, lease.subtaskId, lease.agentId, this.#o.clock.now(), ttlMs, lease.epoch);
    });
    if (!r.granted) return no(r.reason ?? 'refused');
    const renewed = Object.freeze({ ...lease, expiresAt: r.expiresAt! });
    const live = this.#held(lease);
    if (live) live.lease = renewed;
    return { granted: true, lease: renewed };
  }

  /** Ends a lease now. Safe to call twice. */
  halt(lease: Lease, reason = 'halted'): void {
    const id = `${lease.key}/${lease.subtaskId}`;
    const live = this.#held(lease);
    if (!live) return;
    live.stop.abort(reason);
    this.#state.update((state) => {
      // Epochs start again in every run, so a lease of an earlier run releases nothing in this one.
      if (runOf(state, lease.key)?.scope.runId === lease.runId) this.#store(state).release(lease.key, lease.subtaskId, lease.agentId, lease.epoch);
      // Another supervisor may have given the subtask to somebody else since. Their worktree stays.
      this.#discard(state, id, lease);
    });
    this.#live.delete(id);
  }

  /**
   * Takes an agent off the team for good. Its work here is aborted first, even
   * if the record cannot be written, and all its worktrees go. Work it does
   * under another supervisor is refused there at the next use or `sweep`.
   */
  revoke(agentId: string): void {
    const mine = [...this.#live].filter(([, live]) => live.lease.agentId === agentId);
    for (const [, live] of mine) live.stop.abort('agent-revoked');
    this.#state.update((state) => {
      if (!state.revoked.includes(agentId)) state.revoked.push(agentId);
    });
    // Saved first. A worktree that cannot be removed must not undo the revocation.
    this.#state.update((state) => {
      for (const [id, w] of Object.entries(state.worktrees)) if (w.agentId === agentId) this.#discard(state, id);
    });
    for (const [id] of mine) this.#live.delete(id);
  }

  /**
   * One tool use: granted only inside the function, the role's own bounds, the
   * subtask's paths and the budget its scores were earned under.
   */
  use(lease: Lease, tool: Tool, what: { readonly paths?: readonly string[]; readonly command?: string; readonly outputTokens?: number } = {}): Answer<{ maxSeconds: number }> {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    return this.#state.update((state) => {
      const lost = this.#check(state, lease);
      if (lost) return no(lost);
      const { run, subtask, bounds } = permitted(state, lease, tool);
      if (!bounds) return no('tool-not-permitted');
      const paths = what.paths ?? [];
      if (!paths.every(safePath)) return no('unsafe-path');
      if (tool === 'run_tests' && !bounds.commands?.includes(what.command ?? '')) return no('command-not-permitted');
      if (tool === 'propose_patch' && (!paths.length || paths.length > (bounds.maxFiles ?? 0) || !paths.every((p) => subtask.paths.includes(p) && bounds.paths?.some((g) => this.#o.api.globMatcher(g)(p))))) return no('path-not-owned');
      const used = state.used[`${lease.key}/${lease.subtaskId}`]!;
      const tokens = what.outputTokens ?? 0;
      const { budget } = run.qualification;
      if (!Number.isSafeInteger(tokens) || tokens < 0) return no('invalid-use');
      if (used.toolCalls + 1 > budget.maxToolCalls || used.outputTokens + tokens > budget.maxOutputTokens || this.#o.clock.now() - used.startedAt > budget.maxWallMs) return no('budget-spent');
      used.toolCalls += 1;
      used.outputTokens += tokens;
      return { granted: true as const, maxSeconds: bounds.maxSeconds };
    });
  }

  /** What a lease may read: frozen files at the base commit of its plan, and nobody's worktree. Counts as one tool call. */
  read(lease: Lease, repository: string, paths: readonly string[]): Answer<{ projection: Projection }> {
    const ok = this.use(lease, 'read_repo', { paths });
    if (!ok.granted) return ok;
    const run = runOf(this.#state.read(), lease.key);
    return run ? { granted: true, projection: project(repository, run.plan.baseSha, paths) } : no('unknown-subtask');
  }

  /**
   * The single worktree of a lease, in a synthetic repository. A repository
   * that holds the product's pinned commit is refused: nothing here writes to the product.
   */
  worktree(lease: Lease, repository: string): Answer<{ dir: string }> {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    let product = true;
    try {
      requireCommit(repository, PRODUCT_SHA);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      product = error.code !== 'PRODUCT_COMMIT_MISSING';
    }
    // Git runs here with the repository's own settings, so they may not name a program.
    if (product || !plainRepository(repository)) return no('repository-not-permitted');
    const id = `${lease.key}/${lease.subtaskId}`;
    return this.#state.update((state) => {
      const lost = this.#check(state, lease);
      if (lost) return no(lost);
      const { run, bounds } = permitted(state, lease, 'propose_patch');
      if (!bounds) return no('tool-not-permitted');
      if (state.worktrees[id]) return no('worktree-held');
      let tree: Worktree;
      try {
        tree = this.#store(state).allocateWorktree(lease.key, lease.subtaskId, lease.agentId, lease.epoch, this.#o.clock.now(), repository);
      } catch {
        return no('worktree-refused');
      }
      const { branch } = run.plan.subtasks.find((s) => s.id === lease.subtaskId)!;
      state.worktrees[id] = { dir: realpathSync(tree.dir), repository: realpathSync(repository), branch, baseSha: run.plan.baseSha, epoch: lease.epoch, agentId: lease.agentId, runId: lease.runId };
      return { granted: true as const, dir: state.worktrees[id].dir };
    }, (a, state) => { if (a.granted) this.#discard(state, id); });
  }

  /** Removes a recorded worktree, only that of one lease if one is given. Its branch goes too, unless somebody committed to it. */
  #discard(state: State, id: string, of?: Lease): void {
    const w = state.worktrees[id];
    if (!w || (of && (w.epoch !== of.epoch || w.agentId !== of.agentId || w.runId !== of.runId))) return;
    // Another process may have another temporary directory, so only the name is checked.
    if (!WORKTREE.test(basename(w.dir))) throw new Refusal('invalid-supervisor-state', 'a recorded worktree is not a temporary directory');
    rmSync(w.dir, { recursive: true, force: true });
    try {
      git(w.repository, ['worktree', 'prune']);
      git(w.repository, ['update-ref', '-d', `refs/heads/${w.branch}`, w.baseSha]);
    } catch { /* the repository is already gone */ }
    delete state.worktrees[id];
  }

  /** The product's review record for a delivered patch, worked out from its bytes and not from what anyone says about it. */
  #review(runId: string, subtaskId: string): unknown {
    const { api, deliveryOf, roster } = this.#o;
    const state = this.#state.read();
    const run = Object.values(state.runs).find((r) => r.scope.runId === runId);
    const decision = run?.qualification.routes.find((r) => r.subtaskId === subtaskId)?.decision;
    const d = run && deliveryOf(runId, subtaskId);
    if (!run || !decision || !d) return null;
    const known = (who: string, role: string): boolean => Object.hasOwn(roster, who) && roster[who] === role && !state.revoked.includes(who) && who !== d.author;
    if (!d.reviews.every((r) => known(r.reviewerIdentity, r.reviewerRole)) || !d.challenges.every((c) => known(c.challengerIdentity, c.challengerRole))) return null;
    const patchText = d.patch.toString('utf8');
    if (!Buffer.from(patchText).equals(d.patch)) return null; // the product hashes text; other bytes would not survive that
    const listed = api.patchFiles(d.repository, d.patch);
    if (listed.error || listed.special) return null;
    // The paths come from the trees before and after, because a header can leave one out. The branch head has to be this result.
    const effect = patchEffect(d.repository, run.plan.baseSha, d.patch);
    if (!effect || !HEX40.test(d.headSha) || git(d.repository, ['rev-parse', '--verify', '--quiet', `${d.headSha}^{tree}`]).stdout.toString('utf8').trim() !== effect.tree) return null;
    // One commit on the base, held by the branch. Its parents come from the object itself, since a grafts file can change what git's log shows. A longer history could carry something that the last tree no longer shows.
    const at = (...args: string[]): string => git(d.repository, args).stdout.toString('utf8').trim();
    const parents = at('cat-file', 'commit', d.headSha).split('\n\n', 1)[0]!.split('\n').filter((l) => l.startsWith('parent '));
    if (parents.length !== 1 || parents[0] !== `parent ${run.plan.baseSha}` || at('rev-parse', '--verify', '--quiet', `refs/heads/${d.branch}`) !== d.headSha) return null;
    const verdict = api.acceptDeliverable({ decision, patchText, reviews: d.reviews, challenges: d.challenges, authorIdentity: d.author });
    return { accepted: verdict.accepted, patchDigest: sha256(d.patch), baseSha: run.plan.baseSha, branch: d.branch, headSha: d.headSha, authorIdentity: d.author, leaseEpoch: d.leaseEpoch, changedPaths: effect.changed };
  }

  /** Hands in a finished patch. Accepted only with the independent reviews and challenge the plan requires. */
  complete(lease: Lease, patchDigest: string, headSha: string): { readonly accepted: boolean; readonly reasons: readonly Problem[] } {
    const ok = this.fence(lease);
    if (!ok.granted) return { accepted: false, reasons: [{ code: ok.reason, detail: 'the lease does not hold' }] };
    if (!HEX40.test(headSha)) return { accepted: false, reasons: [{ code: 'head-sha', detail: 'headSha' }] };
    return this.#state.update((state) => {
      const lost = this.#check(state, lease);
      if (lost) return { accepted: false, reasons: [{ code: lost, detail: 'the lease does not hold' }] };
      const { run, subtask, bounds } = permitted(state, lease, 'propose_patch');
      if (!bounds) return { accepted: false, reasons: [{ code: 'tool-not-permitted', detail: 'propose_patch' }] };
      const { branch } = subtask;
      const r = this.#store(state).complete(lease.key, lease.agentId, { schema: this.#o.api.HANDOFF_SCHEMA, runId: run.scope.runId, subtaskId: lease.subtaskId, agentId: lease.agentId, leaseEpoch: lease.epoch, branch, headSha, patchDigest }, this.#o.clock.now());
      if (r.accepted) {
        const id = `${lease.key}/${lease.subtaskId}`;
        this.#live.get(id)?.stop.abort('completed');
        this.#live.delete(id);
        this.#discard(state, id);
      }
      return { accepted: r.accepted, reasons: r.reasons };
    });
  }

  /**
   * Asks the product's broker about one external action. A grant uses up its
   * approval, and sends nothing. A rehearsal can only ask for a simulation:
   * its scores are synthetic and qualify nobody for the real thing.
   */
  external(lease: Lease, request: ExternalRequest, approvals: readonly HumanApproval[], how: { readonly simulated: boolean } = { simulated: false }): BrokerAnswer & { readonly simulated: boolean } {
    const { simulated } = how;
    const ok = this.fence(lease);
    if (!ok.granted) return { granted: false, reason: ok.reason, simulated };
    return this.#state.locked((state) => {
      const lost = this.#check(state, lease);
      if (lost) return { granted: false, reason: lost, simulated };
      if (!simulated && runOf(state, lease.key)?.qualification.mode !== 'live') return { granted: false, reason: 'rehearsal-only', simulated };
      return { ...this.#store(state).external(lease.key, lease.agentId, request, approvals, this.#o.clock.now()), simulated };
    });
  }

  /** Reopens a subtask after an edit, with everything that was built on it. Their leases end. */
  invalidate(key: string, subtaskId: string): readonly string[] {
    return this.#state.update((state) => {
      const reopened = this.#store(state).invalidate(key, subtaskId);
      for (const s of reopened) this.#end(state, `${key}/${s}`, 'invalidated');
      return reopened;
    });
  }

  /** Closes a run. A changed plan is a new run with a new run ID, and starts without leases or approvals. */
  retire(key: string): boolean {
    return this.#state.update((state) => {
      const run = runOf(state, key);
      // After a crash the product may know a run that this record does not.
      if (!run) return this.#store(state).retire(key);
      for (const s of run.plan.subtasks) {
        this.#end(state, `${key}/${s.id}`, 'retired');
        delete state.used[`${key}/${s.id}`];
      }
      delete state.runs[key];
      return this.#store(state).retire(key);
    });
  }

  #end(state: State, id: string, reason: string): void {
    this.#live.get(id)?.stop.abort(reason);
    this.#live.delete(id);
    this.#discard(state, id);
  }
}

const runOf = (state: State, key: string): Run | undefined => (Object.hasOwn(state.runs, key) ? state.runs[key] : undefined);

/** A tool's bounds, if the function, the role and the subtask all allow it. */
function permitted(state: State, lease: Lease, tool: Tool) {
  const run = runOf(state, lease.key);
  const a = run?.qualification.assignments.find((x) => x.subtaskId === lease.subtaskId);
  const subtask = run?.plan.subtasks.find((s) => s.id === lease.subtaskId);
  if (!run || !a || !subtask) throw new Refusal('invalid-supervisor-state', 'a leased subtask is not in its run');
  const bounds = a.tools.includes(tool) && subtask.actions.includes(tool) ? run.roles.find((r) => r.id === a.roleId)?.tools[tool] : undefined;
  return { run, subtask, bounds };
}
