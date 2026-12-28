// Each executor of #96 to #99 as a `Carry`, so that an approved change of any of them
// can run as a job (#100). The job names the plan. The executor still makes every check.
import type { TrustedSession } from '../../identity/profile/index.ts';
import { type ReleaseContext, workerBuild, workerDeploy } from '../dev-release/index.ts';
import { applyEdge, EDGE_KINDS, type EdgeWork } from '../edge-changes/index.ts';
import type { ChangePlan, Kind } from '../planner/index.ts';
import { type RecoveryPorts, releasePromote, workerRollback } from '../recovery/index.ts';
import { applyState, STATE_KINDS, type StateContext } from '../state-changes/index.ts';
import type { HostedChanges } from './hosted.ts';
import type { Carry } from './jobs.ts';

type For<T> = (session: TrustedSession) => T;
export interface CarryPorts {
  readonly hosted: HostedChanges;
  readonly state?: For<StateContext>;
  readonly edge?: For<EdgeWork>;
  readonly release?: For<ReleaseContext>;
  readonly recovery?: For<RecoveryPorts>;
  /** What a release or a recovery reads next to its target, such as the frontend of the service. */
  readonly around?: (plan: ChangePlan) => readonly { readonly ref: string; readonly kind: Kind }[];
}
type Tool = (input: unknown) => Promise<{ readonly status: string }>;
const STATUS = ['ok', 'pending', 'denied', 'failed', 'unknown'] as const;

/** For `ChangeJobsOptions.carry`. What is not given is never sent. */
export function carries({ hosted, state, edge, release, recovery, around = () => [] }: CarryPorts): ReadonlyMap<Kind, Carry> {
  /** The tools of a release look before and after their change, and know their target by the handle of the plan. */
  const tool = (pick: (session: TrustedSession, operation: string) => Tool | null): Carry => async (session, plan, _grantRef, { input }) => {
    const run = pick(session, plan.operation?.id ?? '');
    if (!run) return { status: 'denied' };
    const { status } = await hosted.reading(session, plan.target, () => run({ ...input, target: plan.target.ref }), around(plan));
    // A word that is not known here, such as `unavailable`, is no proof of anything.
    return { status: STATUS.find((s) => s === status) ?? 'unknown' };
  };
  const releases = tool((session, id) => {
    if (release && id.startsWith('worker.build/')) return (input) => workerBuild(input, release(session));
    if (release && id.startsWith('worker.deploy/')) return (input) => workerDeploy(input, release(session));
    if (recovery && id.startsWith('worker.rollback/')) return (input) => workerRollback(input, recovery(session));
    if (recovery && id.startsWith('release.promote/')) return (input) => releasePromote(input, recovery(session));
    return null;
  });
  const own = (kinds: readonly Kind[], carry: Carry | null): (readonly [Kind, Carry])[] => (carry ? kinds.map((k) => [k, carry] as const) : []);
  return new Map([
    ...own(STATE_KINDS, state ? (session, plan, grantRef, { requestId }) => applyState(plan, grantRef, { requestId }, state(session)) : null),
    ...own(EDGE_KINDS, edge ? (session, plan, grantRef, { requestId }) => applyEdge(plan, grantRef, { requestId }, edge(session)) : null),
    ...own(['worker.build', 'worker.version'], release ? releases : null),
    ...own(['worker.deployment'], release || recovery ? releases : null),
    ...own(['pages.deployment'], recovery ? releases : null),
  ]);
}
