import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import type { ServiceRequest, ServiceResponse } from '../../service/contract.ts';
import { scoped } from '../../service/replay/replay.ts';
import { CapacityGate, type Demand, type Policy, type Work } from './gate.ts';
import type { MemoryLedger } from './ledger.ts';

/** Called after authentication, validation and the replay claim. */
export type ServiceDispatch = (request: ServiceRequest, signal: AbortSignal, run: () => Promise<ServiceResponse>) => Promise<ServiceResponse>;

/** A single local host shares the existing gate between its service and workers. */
export class LocalDispatch {
  readonly #clock: Clock;
  readonly #gate: CapacityGate;
  readonly #ledger: MemoryLedger;
  readonly #reconciled: () => boolean;
  #closed = false;

  constructor({ clock, ledger, policy, reconciled }: { readonly clock: Clock; readonly ledger: MemoryLedger; readonly policy: Policy; readonly reconciled: () => boolean }) {
    this.#clock = clock;
    this.#ledger = ledger;
    this.#reconciled = reconciled;
    this.#gate = new CapacityGate({ clock, ledger, policy });
  }

  #unreconciled(): Refusal | null {
    return this.#reconciled() ? null : new Refusal('CAPACITY_UNCERTAIN', 'prior child processes must be accounted for before admission');
  }

  status(): ReturnType<CapacityGate['status']> { return this.#gate.status(); }
  recheck(): void { this.#gate.recheck(); }
  close(): void { this.#closed = true; this.#gate.close(); }

  /** Reserve before opening a resident process. Give it back only after a confirmed exit. */
  reserveResident(owner: string, device: string, bytes: number, ended: () => boolean): () => boolean {
    if (this.#closed) throw new Refusal('UNLOADED', 'the host is no longer admitting processes');
    const problem = this.#unreconciled();
    if (problem) throw problem;
    const held = this.#ledger.take(owner, device, bytes);
    if (!held) throw new Refusal('MEMORY_BUDGET', 'there is no room for the resident process');
    return () => {
      if (!ended()) return false;
      held.free();
      return true;
    };
  }

  /** When no terminal observation is available, retain the work's memory. */
  run<T>(work: Work, execute: () => Promise<T>, ended: () => boolean, signal?: AbortSignal): Promise<T> {
    const allowed = (): Refusal | null => this.#unreconciled() ?? work.allowed?.() ?? null;
    return this.#gate.run({ ...work, allowed }, async (hold) => {
      try { return await execute(); }
      finally {
        let confirmed = false;
        try { confirmed = ended(); } finally { hold.release(confirmed ? 'ended' : 'lost'); }
      }
    }, signal);
  }

  service({ scope, transient, allowed, ended }: { readonly scope: Work['scope']; readonly transient: Pick<Demand, 'units' | 'memory'>; readonly allowed: () => Refusal | null; readonly ended: () => boolean }): ServiceDispatch {
    return (request, signal, run) => {
      if (request.caller.accountId !== scope.tenant || request.caller.projectId !== scope.project) {
        throw new Refusal('NOT_PERMITTED', 'the service was configured for another scope');
      }
      return this.run({
        id: `service:${scoped(scope.tenant, request.requestId)}`, scope, level: 'interactive',
        demand: { ...transient, model: null }, deadline: Math.min(request.expiresAtMs, this.#clock.now() + request.budget.maxWallMs),
        expectedMs: null, allowed,
      }, run, ended, signal);
    };
  }
}
