// One request to a model through the door of the machine. Choosing the runtime,
// the permission and the loaded models stay where they are: this only decides
// when it may begin, and gives everything back once.
import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import type { GenerateInput } from '../gateway.ts';
import { sealProfile } from '../profile.ts';
import { type Lease, type Served, type WarmPool } from '../scheduler/pool.ts';
import { selectRuntime, type SelectInput } from '../scheduler/select.ts';
import { CapacityGate, type Demand, type Level, type Models, type Policy } from './gate.ts';
import type { MemoryLedger } from './ledger.ts';

export const modelsOf = (pool: WarmPool): Models => ({ isWarm: (key) => pool.warm().has(key), idleBytes: (store) => pool.idleBytes(store), makeRoom: (store, bytes, done) => { pool.makeRoom(store, bytes).then(done, done); } });
/** The pool must have been made with the same ledger. */
export const gateFor = (pool: WarmPool, o: { readonly clock: Clock; readonly policy: Policy; readonly ledger: MemoryLedger }): CapacityGate => new CapacityGate({ ...o, models: modelsOf(pool) });

export interface ModelWork {
  readonly id: string; readonly level: Level; readonly deadline: number;
  /** Beside the model: cores for the text, a place on the accelerator, and memory for this answer alone. */
  readonly units: Demand['units']; readonly memory: Demand['memory'];
}

/** As `serve` of the pool, behind the gate. The pool never makes anybody wait here, because the gate counts its lanes. */
export async function serveWithin(gate: CapacityGate, pool: WarmPool, input: Omit<SelectInput, 'warm'>, request: GenerateInput, work: ModelWork): Promise<Served> {
  const selection = selectRuntime({ ...input, warm: pool.warm() });
  if (selection.outcome === 'abstain') return { selection, result: null, refusal: selection.reason };
  const option = input.options.find((o) => o.id === selection.option)!, { profile, digest } = sealProfile(option.profile), device = option.admission.grant!.machine.device;
  const allowed = (): Refusal | null => { const [d] = option.admission.denials(profile, digest); return d ? new Refusal(d.code, d.reason) : null; };
  const demand: Demand = { units: work.units, memory: work.memory, model: { key: selection.key, device, bytes: profile.memory.limitBytes, lanes: option.lanes } };
  try {
    return await gate.run({ id: work.id, scope: input.need.scope, level: work.level, demand, deadline: work.deadline, expectedMs: selection.warm ? selection.expectedMs : null, allowed }, async (hold) => {
      const lease: Lease = await pool.lease(option, request.signal);
      hold.loaded();
      try { return { selection, result: await lease.gateway.generate(request), refusal: null }; } finally { await lease.release(); }
    }, request.signal);
  } catch (error) { if (error instanceof Refusal) return { selection, result: null, refusal: error.code }; throw error; }
}
