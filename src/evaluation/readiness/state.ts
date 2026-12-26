/** What the product itself records at the pin. No level is met, and nothing here changes that. */
import { PRODUCT_SHA } from '../../product/pin.ts';
import { assessReadiness, type Readiness } from './gates.ts';

/** Restated from docs/intelligence/qualification-levels.md. A test compares each phrase with the pinned document. */
export const PRODUCT_NOTES = [
  { gate: 'L0.provenance', says: '65 historical evidence rows are unresolved, and 20 referenced resources have no original catalogue row.' },
  { gate: 'L0.rights', says: 'All 162 catalogue IDs are staged with every use denied. No rights have been independently verified.' },
  { gate: 'L0.restore', says: 'Restore has run only on emulated storage.' },
  { gate: 'L1.symbols', says: 'Measured once, not accepted' },
  { gate: 'L1.retrieval', says: 'No corpus has verified retrieval rights, and no retrieval evaluation has run.' },
  { gate: 'L1.stale', says: 'No real generation has been installed.' },
  { gate: 'L2.tasks', says: 'No admitted model, runtime or task set.' },
  { gate: 'L3.classes', says: 'There are no real runs.' },
  { gate: 'L3.baselines', says: 'Needs an owner-approved baseline.' },
  { gate: 'L5.repairs', says: 'No real repair has been admitted.' },
] as const;

export const currentReadiness = (): Readiness => assessReadiness({ commit: PRODUCT_SHA, attestations: [], retrievalMinimum: null, pilot: null, rollbackOwner: 'product-owner' });
