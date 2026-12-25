// Changes that touch each other without having the same target: two rules of one
// ruleset, two consumers in one account. Only one of them may be open at a time.
import { OPEN_STATES, type Ledger } from './ports.ts';

export interface Locks {
  /** Makes `planRef` the holder if the holder is still `expected` (null: none), in one step. Returns the holder afterwards. */
  take(group: string, planRef: string, expected: string | null): Promise<string>;
  holder(group: string): Promise<string | null>;
}

/**
 * Call it from a guard, when the plan has its entry. There is nothing to
 * release: a lock is free as soon as the ledger says that its holder has ended.
 */
export async function holds(group: string, planRef: string, ports: { readonly locks: Locks; readonly ledger: Pick<Ledger, 'find'> }): Promise<boolean> {
  const old = await ports.locks.holder(group);
  if (old === planRef) return true;
  if (old !== null) {
    const entry = await ports.ledger.find(old);
    if (!entry || OPEN_STATES.includes(entry.state)) return false;
  }
  return await ports.locks.take(group, planRef, old) === planRef;
}
