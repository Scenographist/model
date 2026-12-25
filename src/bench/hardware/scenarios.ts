// Which machine sizes could hold a model at all. Capacity is the only question
// answered: speed and cost stay unavailable until someone measures them.
import { estimateMemory, fitMemory, type Fit, type MemoryInput } from './memory.ts';
import { available, type Observed, unavailable } from './observation.ts';

export interface Scenario {
  readonly name: string;
  readonly kind: 'owned' | 'purchase' | 'rental' | 'hybrid';
  /** Memory a model could occupy on one device, before headroom. */
  readonly capacityBytes: Observed;
  /** Where the capacity came from. Nominal figures are not measurements. */
  readonly basis: 'measured' | 'nominal' | 'hypothetical';
}

export interface ScenarioResult extends Scenario {
  readonly fit: Fit;
  readonly decodeTokensPerSecond: Observed;
  readonly cost: Observed;
  readonly recommendation: 'none';
}

const GiB = 1024 ** 3;

const unverified = unavailable('no inventory or specification was verified');

/** The options issue #13 names. Their capacity stays open until someone records it with a source. */
export const NAMED_SCENARIOS: readonly Scenario[] = [
  { name: 'Existing Apple Silicon machine', kind: 'owned' }, { name: 'M5 Pro Mac mini', kind: 'purchase' }, { name: 'Mac Studio', kind: 'purchase' },
  { name: 'NVIDIA workstation', kind: 'purchase' }, { name: 'GPU server', kind: 'purchase' }, { name: 'Rented GPU', kind: 'rental' }, { name: 'Local machine with rented overflow', kind: 'hybrid' },
].map((s) => ({ ...s, capacityBytes: unverified, basis: 'nominal' }) as Scenario);

/** Round sizes to reason with. They are not product specifications. */
export const HYPOTHETICAL_SCENARIOS: readonly Scenario[] = [16, 24, 48, 96, 128, 256].map((n) => (
  { name: `${n} GiB device`, kind: 'purchase', capacityBytes: available(n * GiB), basis: 'hypothetical' }));

export const compareScenarios = (scenarios: readonly Scenario[], memory: MemoryInput, headroomFraction?: number): ScenarioResult[] => {
  const estimate = estimateMemory(memory);
  return scenarios.map((s) => ({
    ...s, fit: fitMemory(estimate, s.capacityBytes, headroomFraction),
    decodeTokensPerSecond: unavailable('not measured on this device'), cost: unavailable('not assessed'), recommendation: 'none',
  }));
};
