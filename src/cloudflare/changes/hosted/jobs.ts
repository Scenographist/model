// Changes of #96 to #99 as jobs of the MCP server (#100). An agent asks once, the
// request returns at once, and a worker of the host carries the change out later.
// The job manager only keeps the queue. Everything that decides stays where it was:
// the policy engine, the approval, the last check of the executor and the ledger.
import { targetOf, type JournalPlanStore } from '../../architecture/broker-release/host/index.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import type { PolicyEngine } from '../../identity/policy/index.ts';
import type { ProfileAuthority, TrustedSession } from '../../identity/profile/index.ts';
import type { EffectAdapter } from '../../mcp/jobs/contract.ts';
import { type LedgerEffects, ledgerEffects } from '../../mcp/jobs/host.ts';
import type { TrustedSession as ServerSession } from '../../mcp/server/contract.ts';
import type { ChangePlan, EffectResult, Kind } from '../planner/index.ts';
import type { HostedChanges } from './hosted.ts';

/** What an executor does with an approved plan. `carries` has one for each. `input` is what the agent sent, for handles of its own such as `knownGoodRef`. */
export type Carry = (session: TrustedSession, plan: ChangePlan, grantRef: string, q: { readonly requestId: string; readonly input: Readonly<Record<string, unknown>> }) => Promise<Pick<EffectResult, 'status'>>;

export interface ChangeJobsOptions extends Pick<LedgerEffects, 'clock' | 'sessions' | 'reader' | 'queue'> {
  readonly hosted: HostedChanges;
  readonly plans: JournalPlanStore;
  readonly authority: ProfileAuthority;
  readonly engine: PolicyEngine;
  readonly ledger: Ledger;
  /** By kind of target. A kind that is not here is never sent. */
  readonly carry: ReadonlyMap<Kind, Carry>;
}

/** For `JobManagerOptions.adapter`. */
export function changeJobs({ hosted, plans, authority, engine, ledger, carry, ...common }: ChangeJobsOptions): EffectAdapter {
  return ledgerEffects({
    ...common, ledger, engine,
    async carry(session, { input }, action, _signal, witness) {
      const plan = plans.read(input.planRef), run = plan && carry.get(plan.target.kind), { grantRef, requestId } = input as Readonly<Record<string, unknown>>;
      if (!plan || !run || typeof grantRef !== 'string' || typeof requestId !== 'string') return 'not-sent';
      // Policy allowed an operation on a target. The plan has to be about both.
      const own = targetOf(authority.profile(session), plan), asked = authority.open(session, action.target);
      if (plan.operation?.id !== `${action.tool}/${action.variant}` || own.kind !== asked.kind || own.alias !== asked.alias) return 'not-sent';
      // Another plan would be a change that this job does not stand for.
      let sent = false;
      const r = await hosted.witnessed(async (ref) => ref === plan.ref && (sent = await witness()), () => run(session, plan, grantRef, { requestId, input }));
      if (r.status === 'ok') return 'accepted';
      if (!sent && (r.status === 'denied' || r.status === 'failed')) return 'not-sent';
      // Once the write was allowed only the ledger says what became of it, and not the answer of the executor.
      // A release can still be `pending` after its change was seen, because nobody knows yet whether it is healthy.
      const became = sent ? ledger.byPlan(plan.ref)?.status : undefined;
      if (became === 'failed') return 'rejected';
      if (became === 'succeeded') return 'accepted';
      throw new Error('the outcome is not known');
    },
    settle: (session, e) => hosted.settle(session, e.auditId),
    // The ledger has `succeeded` only after the planner has seen the change at the target.
    shown: async () => true,
  });
}

/** For `EnginePolicy.knows`: an approval that was given to this agent. Whether it fits the plan is checked when the job runs. */
export const knowsApproval = (engine: PolicyEngine, sessions: LedgerEffects['sessions']) => (session: ServerSession, ref: string): boolean => {
  const real = sessions.real(session);
  return real !== null && engine.approval(ref)?.request.subject === real.subject;
};
