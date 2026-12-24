import type { ProductModules } from '../policy/index.ts';
import type { Domain, Tool } from './functions.ts';

export interface ModelIdentity { readonly id: string; readonly digest: string; readonly generation: string | null }
export interface Budget { readonly maxOutputTokens: number; readonly maxWallMs: number; readonly maxToolCalls: number }
export interface Problem { readonly code: string; readonly detail: string }

export interface Role {
  readonly id: string;
  readonly version: number;
  readonly domain: Domain;
  readonly owns: readonly string[];
  readonly tools: Readonly<Partial<Record<Tool, { readonly maxSeconds: number; readonly commands?: readonly string[]; readonly paths?: readonly string[]; readonly maxFiles?: number }>>>;
  readonly reviews: readonly string[];
  readonly mustReview?: readonly string[];
}
export interface RolesDoc { readonly schema: string; readonly version: number; readonly roles: readonly Role[] }

export interface Evaluation {
  readonly roleId: string; readonly roleVersion: number; readonly taskClass: string;
  readonly suiteId: string; readonly suiteDigest: string; readonly planDigest: string; readonly runDigest: string; readonly oracleDigest: string; readonly startingSha: string;
  readonly model: ModelIdentity; readonly runtime: { readonly name: string; readonly version: string }; readonly seed: number; readonly budget: Budget;
  readonly trials: number; readonly passes: number; readonly interventions: number;
  readonly producedBy: string; readonly scorerId: string; readonly contamination: 'clean' | 'suspected';
}
export interface EvaluationsDoc { readonly schema: string; readonly results: readonly Evaluation[] }

export interface RoutePolicy {
  readonly minTrials: number; readonly minLowerBound: number; readonly tieMargin: number; readonly z: number;
  readonly classBars: Readonly<Record<string, number>>;
  /** The owner's number. While it is null no role can meet L3. */
  readonly maxInterventionRate: number | null;
}

export interface Task {
  readonly schema: string; readonly id: string; readonly baseSha: string; readonly taskClass: string;
  readonly paths: readonly string[]; readonly domains: readonly string[]; readonly actions: readonly string[];
}
export interface Cited { readonly taskClass: string; readonly runDigest: string; readonly suiteDigest: string; readonly budget: Budget; readonly trials: number; readonly passes: number; readonly lowerBound: number }
export interface RouteDecision {
  readonly decision: 'route' | 'abstain'; readonly taskId: string; readonly baseSha: string; readonly roleId: string | null; readonly roleVersion: number | null;
  readonly evidence: readonly Cited[] | null; readonly requiredReviewers: readonly string[]; readonly reasons: readonly Problem[];
}

export interface Subtask {
  readonly id: string; readonly taskClass: string; readonly paths: readonly string[]; readonly actions: readonly string[]; readonly dependsOn: readonly string[]; readonly branch: string;
}
export interface TeamPlan { readonly schema: string; readonly taskId: string; readonly baseSha: string; readonly subtasks: readonly Subtask[] }
export interface Scope { readonly repository: string; readonly issue: number; readonly runId: string }

export interface Handoff {
  readonly schema: string; readonly runId: string; readonly subtaskId: string; readonly agentId: string; readonly leaseEpoch: number;
  readonly branch: string; readonly headSha: string; readonly patchDigest: string;
}
export interface Review {
  readonly schema: string; readonly taskId: string; readonly reviewerRole: string; readonly reviewerIdentity: string; readonly authorIdentity: string;
  readonly baseSha: string; readonly patchDigest: string; readonly verdict: 'approve' | 'reject'; readonly findings: readonly string[];
}
export interface Challenge {
  readonly schema: string; readonly challengerIdentity: string; readonly challengerRole: string; readonly patchDigest: string; readonly reproduced: boolean; readonly claim: string; readonly evidenceDigest: string;
}
export interface ExternalRequest {
  readonly agentId: string; readonly action: string; readonly subtaskId: string; readonly target: string; readonly planDigest: string; readonly leaseEpoch: number; readonly payloadDigest: string;
  readonly draft?: boolean; readonly repository: string; readonly issue: number; readonly runId: string;
}
export interface HumanApproval { readonly schema: string; readonly approver: string; readonly requestDigest: string; readonly expiresAt: number }

export interface LeaseAnswer { readonly granted: boolean; readonly reason?: string; readonly epoch?: number; readonly expiresAt?: number; readonly waitingFor?: readonly string[] }
export interface BrokerAnswer { readonly granted: boolean; readonly reason: string; readonly approvalDigest?: string | null }
export interface Worktree { readonly dir: string; remove(): void }

export interface TeamStore {
  create(): void;
  register(o: { scope: Scope; plan: TeamPlan; roles: RolesDoc; evaluations: EvaluationsDoc; policy: RoutePolicy; humans: readonly string[] }): { ok: true; key: string; planDigest: string } | { ok: false; reason?: string; problems?: readonly Problem[] };
  claim(key: string, id: string, agentId: string, now: number, ttlMs: number): LeaseAnswer;
  renew(key: string, id: string, agentId: string, now: number, ttlMs: number, epoch: number): LeaseAnswer;
  release(key: string, id: string, agentId: string, epoch: number): LeaseAnswer;
  complete(key: string, agentId: string, handoff: Handoff, now: number): { accepted: boolean; reasons: readonly Problem[]; handoffDigest?: string };
  external(key: string, agentId: string, request: ExternalRequest, approvals: readonly HumanApproval[], now: number): BrokerAnswer;
  invalidate(key: string, id: string): readonly string[];
  retire(key: string): boolean;
  allocateWorktree(key: string, id: string, agentId: string, epoch: number, now: number, repositoryRoot: string): Worktree;
}
export interface TrustedTeam { roster: Readonly<Record<string, string>>; reviewOf(runId: string, subtaskId: string): unknown; isApproved(digest: string): boolean }

/** This repository's view of the product's specialists, team, store and scorecard modules at the pin. */
export interface TeamApi {
  readonly DEFAULT_POLICY: RoutePolicy;
  readonly FORBIDDEN_ACTIONS: readonly string[];
  readonly TASK_SCHEMA: string; readonly REVIEW_SCHEMA: string; readonly PLAN_SCHEMA: string; readonly HANDOFF_SCHEMA: string; readonly APPROVAL_SCHEMA: string; readonly CHALLENGE_SCHEMA: string;
  readonly MAX_LEASE_MS: number;
  digest(value: unknown): string;
  globMatcher(glob: string): (path: string) => boolean;
  validateRoles(doc: unknown): readonly Problem[];
  validateEvaluations(doc: unknown): readonly Problem[];
  validatePolicy(policy: unknown): readonly Problem[];
  wilsonLower(passes: number, trials: number, z?: number): number;
  checkPlan(plan: unknown, roles: RolesDoc, evaluations: EvaluationsDoc, policy: RoutePolicy): { ok: boolean; problems: readonly Problem[]; routes: readonly { subtaskId: string; decision: RouteDecision }[]; order: readonly string[]; planDigest?: string };
  decompose(task: Task, roles: RolesDoc): TeamPlan;
  requestDigest(request: ExternalRequest): string;
  acceptDeliverable(o: { decision: RouteDecision; patchText: string; reviews: readonly Review[]; challenges: readonly Challenge[]; authorIdentity: string }): { accepted: boolean; reasons: readonly Problem[]; patchDigest: string };
  patchFiles(workdir: string, bytes: Buffer): { files?: readonly string[]; special?: string | null; error?: string };
  scorecard(roles: RolesDoc, evaluations: EvaluationsDoc, policy: RoutePolicy): { l3ThresholdsMet: boolean; roles: readonly { roleId: string; l3ThresholdsMet: boolean; classes: readonly { taskClass: string; met: boolean; reasons: readonly Problem[] }[] }[] };
  readonly TeamStore: new (root: string, trusted: TrustedTeam) => TeamStore;
}

export async function loadTeamApi(product: ProductModules): Promise<TeamApi> {
  const at = 'scripts/intelligence/';
  const [specialists, team, store, cards, exec] = await Promise.all(['specialists', 'team', 'team-store', 'scorecards', 'controlled-exec'].map((m) => product.load<Partial<TeamApi>>(`${at}${m}.mjs`)));
  return { ...exec, ...cards, ...store, ...team, ...specialists } as TeamApi;
}
