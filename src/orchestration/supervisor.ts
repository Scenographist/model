import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import { canonicalJson, HEX40, recordDigest, sha256 } from '../policy/index.ts';
import { git, requireCommit } from '../product/git.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import type { Tool } from './functions.ts';
import { evaluationsOf, qualify } from './qualify.ts';
import type { Assignment, PlanQualification, QualifyInput, TeamAuthority } from './qualify.ts';
import type { BrokerAnswer, Challenge, ExternalRequest, HumanApproval, Problem, Review, Role, Scope, TeamApi, TeamStore, Worktree } from './team-api.ts';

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
  worktrees: Record<string, { dir: string; repository: string; branch: string; baseSha: string; epoch: number }>;
}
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
  }

  create(): void {
    this.#write(EMPTY, 'wx');
  }

  update<T>(change: (state: State) => T): T {
    try {
      mkdirSync(this.#lock, { mode: 0o700 });
    } catch {
      throw new Refusal('supervisor-busy', 'another supervisor holds the lock');
    }
    try {
      const state = this.read();
      const result = change(state);
      this.#write(state, 'w');
      return result;
    } finally {
      rmdirSync(this.#lock);
    }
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
  readonly #live = new Map<string, { epoch: number; agentId: string; stop: AbortController }>();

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
    });
    return { key, qualification, forHumans: qualification.assignments.filter((a) => a.outcome === 'human') };
  }

  claim(key: string, subtaskId: string, agentId: string, ttlMs: number): Answer<{ lease: Lease }> {
    if (this.#stopped()) return no('emergency-stop');
    const id = `${key}/${subtaskId}`;
    return this.#state.update((state) => {
      const run = state.runs[key];
      const a = run?.qualification.assignments.find((x) => x.subtaskId === subtaskId);
      if (!run || !a) return no('unknown-subtask');
      if (a.outcome !== 'assigned') return no('needs-human');
      if (state.revoked.includes(agentId)) return no('agent-revoked');
      const lost = this.#unauthorized(run);
      if (lost) return no(lost);
      const r = this.#store(state).claim(key, subtaskId, agentId, this.#o.clock.now(), ttlMs);
      if (!r.granted) return no(r.reason ?? 'refused', r.waitingFor);
      // The product granted a new epoch, so an earlier holder's work here is over.
      this.#live.get(id)?.stop.abort('superseded');
      const stop = new AbortController();
      this.#live.set(id, { epoch: r.epoch!, agentId, stop });
      state.used[id] ??= { startedAt: this.#o.clock.now(), toolCalls: 0, outputTokens: 0 };
      this.#discard(state, id);
      return { granted: true as const, lease: Object.freeze({ key, subtaskId, agentId, epoch: r.epoch!, expiresAt: r.expiresAt!, mode: run.qualification.mode, signal: stop.signal }) };
    });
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
    const state = this.#state.read();
    const live = this.#live.get(`${lease.key}/${lease.subtaskId}`);
    if (!live || live.epoch !== lease.epoch || live.agentId !== lease.agentId) return no('stale-lease');
    const run = state.runs[lease.key];
    let reason = this.#stopped() ? 'emergency-stop' : state.revoked.includes(lease.agentId) ? 'agent-revoked' : live.stop.signal.aborted ? 'halted' : run ? this.#unauthorized(run) : 'unknown-subtask';
    if (!reason) {
      // A renewal by one millisecond is the product's only question that checks holder, epoch, expiry and clock together.
      const r = this.#store(state).renew(lease.key, lease.subtaskId, lease.agentId, this.#o.clock.now(), 1, lease.epoch);
      if (r.granted) return { granted: true };
      reason = r.reason ?? 'refused';
    }
    this.halt(lease, reason);
    return no(reason);
  }

  renew(lease: Lease, ttlMs: number): Answer<{ lease: Lease }> {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    const r = this.#store(this.#state.read()).renew(lease.key, lease.subtaskId, lease.agentId, this.#o.clock.now(), ttlMs, lease.epoch);
    return r.granted ? { granted: true, lease: Object.freeze({ ...lease, expiresAt: r.expiresAt! }) } : no(r.reason ?? 'refused');
  }

  /** Ends a lease now. Safe to call twice. */
  halt(lease: Lease, reason = 'halted'): void {
    const id = `${lease.key}/${lease.subtaskId}`;
    const live = this.#live.get(id);
    if (live?.epoch !== lease.epoch) return;
    live.stop.abort(reason);
    this.#state.update((state) => {
      this.#store(state).release(lease.key, lease.subtaskId, lease.agentId, lease.epoch);
      this.#discard(state, id);
    });
    this.#live.delete(id);
  }

  /** Takes an agent off the team for good, and halts whatever it holds. */
  revoke(agentId: string): void {
    this.#state.update((state) => { if (!state.revoked.includes(agentId)) state.revoked.push(agentId); });
    for (const [id, live] of [...this.#live]) {
      if (live.agentId !== agentId) continue;
      live.stop.abort('agent-revoked');
      this.#state.update((state) => this.#discard(state, id));
      this.#live.delete(id);
    }
  }

  /**
   * One tool use: granted only inside the function, the role's own bounds, the
   * subtask's paths and the budget its scores were earned under.
   */
  use(lease: Lease, tool: Tool, what: { readonly paths?: readonly string[]; readonly command?: string; readonly outputTokens?: number } = {}): Answer {
    const ok = this.fence(lease);
    if (!ok.granted) return ok;
    return this.#state.update((state) => {
      const run = state.runs[lease.key]!;
      const a = run.qualification.assignments.find((x) => x.subtaskId === lease.subtaskId)!;
      const subtask = run.plan.subtasks.find((s) => s.id === lease.subtaskId)!;
      const bounds = run.roles.find((r) => r.id === a.roleId)?.tools[tool];
      if (!a.tools.includes(tool) || !bounds || !subtask.actions.includes(tool)) return no('tool-not-permitted');
      const paths = what.paths ?? [];
      if (tool === 'run_tests' && !bounds.commands?.includes(what.command ?? '')) return no('command-not-permitted');
      if (tool === 'propose_patch' && (!paths.length || paths.length > (bounds.maxFiles ?? 0) || !paths.every((p) => subtask.paths.includes(p) && bounds.paths?.some((g) => this.#o.api.globMatcher(g)(p))))) return no('path-not-owned');
      const used = state.used[`${lease.key}/${lease.subtaskId}`]!;
      const tokens = what.outputTokens ?? 0;
      const { budget } = run.qualification;
      if (!Number.isSafeInteger(tokens) || tokens < 0) return no('invalid-use');
      if (used.toolCalls + 1 > budget.maxToolCalls || used.outputTokens + tokens > budget.maxOutputTokens || this.#o.clock.now() - used.startedAt > budget.maxWallMs) return no('budget-spent');
      used.toolCalls += 1;
      used.outputTokens += tokens;
      return { granted: true as const };
    });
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
    if (product) return no('repository-not-permitted');
    const id = `${lease.key}/${lease.subtaskId}`;
    return this.#state.update((state) => {
      if (state.worktrees[id]) return no('worktree-held');
      const run = state.runs[lease.key]!;
      let tree: Worktree;
      try {
        tree = this.#store(state).allocateWorktree(lease.key, lease.subtaskId, lease.agentId, lease.epoch, this.#o.clock.now(), repository);
      } catch {
        return no('worktree-refused');
      }
      const { branch } = run.plan.subtasks.find((s) => s.id === lease.subtaskId)!;
      state.worktrees[id] = { dir: realpathSync(tree.dir), repository: realpathSync(repository), branch, baseSha: run.plan.baseSha, epoch: lease.epoch };
      return { granted: true as const, dir: state.worktrees[id].dir };
    });
  }

  /** Removes a recorded worktree. Its branch goes too, unless somebody committed to it. */
  #discard(state: State, id: string): void {
    const w = state.worktrees[id];
    if (!w) return;
    if (dirname(w.dir) !== realpathSync(tmpdir()) || !WORKTREE.test(basename(w.dir))) throw new Refusal('invalid-supervisor-state', 'a recorded worktree is not a temporary directory');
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
    if (listed.error || listed.special || !listed.files?.length) return null;
    const verdict = api.acceptDeliverable({ decision, patchText, reviews: d.reviews, challenges: d.challenges, authorIdentity: d.author });
    return { accepted: verdict.accepted, patchDigest: sha256(d.patch), baseSha: run.plan.baseSha, branch: d.branch, headSha: d.headSha, authorIdentity: d.author, leaseEpoch: d.leaseEpoch, changedPaths: listed.files };
  }

  /** Hands in a finished patch. Accepted only with the independent reviews and challenge the plan requires. */
  complete(lease: Lease, patchDigest: string, headSha: string): { readonly accepted: boolean; readonly reasons: readonly Problem[] } {
    const ok = this.fence(lease);
    if (!ok.granted) return { accepted: false, reasons: [{ code: ok.reason, detail: 'the lease does not hold' }] };
    if (!HEX40.test(headSha)) return { accepted: false, reasons: [{ code: 'head-sha', detail: 'headSha' }] };
    const state = this.#state.read();
    const run = state.runs[lease.key]!;
    const { branch } = run.plan.subtasks.find((s) => s.id === lease.subtaskId)!;
    const r = this.#store(state).complete(lease.key, lease.agentId, { schema: this.#o.api.HANDOFF_SCHEMA, runId: run.scope.runId, subtaskId: lease.subtaskId, agentId: lease.agentId, leaseEpoch: lease.epoch, branch, headSha, patchDigest }, this.#o.clock.now());
    if (r.accepted) {
      const id = `${lease.key}/${lease.subtaskId}`;
      this.#live.get(id)?.stop.abort('completed');
      this.#live.delete(id);
      this.#state.update((s) => this.#discard(s, id));
    }
    return { accepted: r.accepted, reasons: r.reasons };
  }

  /** Asks the product's broker about one external action. A grant uses up its approval, and sends nothing. */
  external(lease: Lease, request: ExternalRequest, approvals: readonly HumanApproval[]): BrokerAnswer {
    const ok = this.fence(lease);
    if (!ok.granted) return { granted: false, reason: ok.reason };
    return this.#store(this.#state.read()).external(lease.key, lease.agentId, request, approvals, this.#o.clock.now());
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
      const run = state.runs[key];
      if (!run) return false;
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
