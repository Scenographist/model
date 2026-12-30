// What the route has to be told before a native answer may count, and before it
// may count again after a trip. The channel knows no key, receipt or file, so the
// answers come from outside: ../native-operations/promotion.
import type { Setting } from './route.ts';

export interface Denial { readonly code: string; readonly reason: string }
/** `unclean-end`: the process ended while the native path answered. Then nobody knows whether it had just found a difference. */
export const REASONS = ['different', 'failures', 'switched-off', 'unclean-end'] as const;
export type Reason = (typeof REASONS)[number];
export interface Trip { readonly id: string; readonly reason: Reason; readonly at: number; readonly programSha256: string }
export interface SignedReset { readonly keyId: string; readonly document: { readonly capability: string; readonly trip: string }; readonly signature: string }

/** Whether somebody with the right to do so decided this. */
export interface StageCheck {
  readonly environment: string;
  /** Empty only if one decision covers this setting completely, now. Asked for every question. */
  denials(setting: Setting, program: { readonly sha256: string; readonly name: string; readonly version: string }): readonly Denial[];
  /** Why a signed document does not end this trip, or empty. */
  resetDenials(signed: unknown, capability: string, trip: string): readonly Denial[];
}
/** Which capabilities are off, also after a restart. */
export interface TripStore {
  /** After one failed write nothing native may answer any more. */
  readonly broken: boolean;
  readonly durable: boolean;
  get(capability: string): Trip | null;
  /** Holds at once, and resolves when it will also hold after a restart. */
  trip(capability: string, reason: Reason, programSha256: string): Promise<void>;
  /** Resolves when the store knows that this capability answers natively from now on. */
  serve(capability: string, programSha256: string): Promise<void>;
  reset(signed: SignedReset, by: StageCheck): Promise<void>;
}
