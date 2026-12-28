// Puts a queue, a consumer or another stateful resource back to an earlier
// configuration, through the executor of #97. Evidence gives only names. What
// they stand for comes from the host.
import { Refusal } from '../../../core/refusal.ts';
import type { ChangePlan, ChangeRequest, EffectResult } from '../../changes/planner/index.ts';
import { applyState, planState, type StateContext } from '../../changes/state-changes/index.ts';
import type { HostedChanges } from '../../changes/hosted/index.ts';
import type { TrustedSession } from '../../identity/profile/index.ts';
import type { Repairs } from './repair.ts';

export interface ConfigurationOptions {
  readonly hosted: HostedChanges;
  readonly now: () => number;
  /** The ports of the executor for this session. */
  readonly context: (session: TrustedSession) => StateContext;
  /** The name in the evidence, and the resource of the project that it stands for. */
  readonly resources: ReadonlyMap<string, { readonly ref: string; readonly kind: 'queue' | 'queue.consumer' }>;
  /** An earlier configuration that somebody keeps, as a request to go back to it. Null when it is not known or belongs to another resource. */
  readonly earlier: (toRef: string, targetRef: string) => Promise<ChangeRequest | null>;
}

export class ConfigurationRepairs implements Repairs {
  readonly actions = ['restore-configuration'] as const;
  readonly #o: ConfigurationOptions;
  constructor(options: ConfigurationOptions) { this.#o = options; }

  async plan(session: TrustedSession, step: Parameters<Repairs['plan']>[1]): Promise<ChangePlan> {
    const target = this.#o.resources.get(step.targetRef);
    if (!target) throw new Refusal('NOT_FOUND', 'no such resource');
    return this.#o.hosted.reading(session, target, async () => {
      const request = await this.#o.earlier(step.toRef, target.ref);
      if (!request || request.action !== 'configure' || request.targetRef !== target.ref || request.kind !== target.kind) throw new Refusal('NOT_FOUND', 'no such earlier configuration of this resource');
      return planState(request, this.#o.context(session));
    });
  }
  run(session: TrustedSession, plan: ChangePlan, grantRef: string, requestId: string, notAfter: number, fits: () => boolean): Promise<EffectResult> {
    const inTime = (): boolean => this.#o.now() < notAfter && fits();
    // The executor has read the resource already, and other checks came after that. This is the last read before the write.
    const same = async (): Promise<boolean> => { const { ref, kind } = plan.target; try { const there = await this.#o.hosted.for(session).observer.read(ref, kind); return there.state === 'present' && !there.unknownFields.length && there.digest === plan.beforeDigest; } catch { return false; } };
    return this.#o.hosted.witnessed(async () => inTime() && (await same()) && inTime(), () => applyState(plan, grantRef, { requestId }, this.#o.context(session)), inTime);
  }
  look(session: TrustedSession, plan: ChangePlan, entryRef: string): Promise<EffectResult> { return this.#o.hosted.for(session).host.look(entryRef, plan); }
}
