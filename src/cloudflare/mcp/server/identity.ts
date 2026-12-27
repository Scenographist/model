/**
 * The adapter behind `identity.inspect` (#75). It asks no provider: the answer is in
 * the broker, about the session that asks. Policy has decided twice before this runs,
 * and the approval that the two sensitive views need is asked for here once more.
 */
import { type Clock, isoTime } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type PolicyEngine, sensitiveReads } from '../../identity/policy/index.ts';
import { type IdentityView, inspectIdentity, type ProfileAuthority } from '../../identity/profile/index.ts';
import { type BrokerPort, type ErrorCode, type Result, STATUS_OF } from './contract.ts';
import type { HostSessions } from './host.ts';

const VIEWS: readonly unknown[] = ['profile', 'permissions', 'tokenHealth'] satisfies readonly IdentityView[];

export interface IdentityAdapter { readonly authority: ProfileAuthority; readonly engine: PolicyEngine; readonly sessions: HostSessions; readonly clock: Clock; readonly auditRef: (requestId: string) => string }

export function identityBroker({ authority, engine, sessions, clock, auditRef }: IdentityAdapter): BrokerPort {
  return { async call({ tool, input }, session): Promise<Result> {
    const requestId = String(input['requestId']), base = { v: 1, requestId, evidenceRefs: [], warnings: [], observedAt: isoTime(clock), auditId: auditRef(requestId) } as const;
    const no = (code: ErrorCode): Result => ({ ...base, status: STATUS_OF[code], error: { code, retryable: false } });
    const { view, target } = input, real = sessions.real(session);
    if (!real) return no('DENIED');
    if (tool !== 'identity.inspect' || !VIEWS.includes(view) || typeof target !== 'string') return no('INVALID');
    try {
      // A session has one project, and only that one can be asked about.
      if (target !== authority.resolve(real, { kind: 'project', alias: authority.profile(real).project }).ref) return no('DENIED');
      return { ...base, status: 'ok', data: inspectIdentity(authority, real, { view: view as IdentityView }, sensitiveReads(engine, target)) as unknown as Result['data'] };
    } catch (e) {
      // Why is in the ledger. A reason here could tell about credentials.
      if (e instanceof Refusal) return no('DENIED');
      return no('UNAVAILABLE');
    }
  } };
}
