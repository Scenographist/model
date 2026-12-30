// Which native capabilities were switched off, and why. It outlives the process
// and a new program: only a reviewed reset ends a trip.
import { randomUUID } from 'node:crypto';
import { digestJson, HEX64 } from '../../core/digest.ts';
import { type Clock, systemClock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import { ChainedLog, eventSchema, type JournalContent, type JournalStore, readLog } from '../../storage/chained-log.ts';
import { type Reason, REASONS, type SignedReset, type StageCheck, type Trip, type TripStore } from '../../native/eligibility.ts';

export const TRIPS_NAME = { project: 'native-route', environment: 'trips-v1' } as const;

type Event = { readonly at: number } & (
  | { readonly event: 'closed' }
  | { readonly event: 'serving'; readonly capability: string; readonly programSha256: string }
  | { readonly event: 'tripped'; readonly capability: string; readonly programSha256: string; readonly reason: Reason; readonly trip: string }
  | { readonly event: 'reset'; readonly capability: string; readonly trip: string; readonly resetSha256: string });
type Change = Event extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never;
const HEX = { type: 'string', pattern: HEX64.source }, NAME = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const SCHEMAS = {
  closed: eventSchema('closed', {}),
  /** Written before the first native answer of a process may count. */
  serving: eventSchema('serving', { capability: NAME, programSha256: HEX }),
  tripped: eventSchema('tripped', { capability: NAME, programSha256: HEX, reason: { enum: [...REASONS] }, trip: HEX }),
  reset: eventSchema('reset', { capability: NAME, trip: HEX, resetSha256: HEX }),
};

function read(events: readonly Event[]): { trips: Map<string, Trip>; serving: Map<string, string>; latest: number } {
  const trips = new Map<string, Trip>(), serving = new Map<string, string>();
  for (const e of events) {
    if (e.event === 'closed') serving.clear();
    if (e.event === 'serving') serving.set(e.capability, e.programSha256);
    // The first trip stays. A reset for it cannot hide a second one, because nothing runs in between.
    if (e.event === 'tripped') { if (!trips.has(e.capability)) trips.set(e.capability, { id: e.trip, reason: e.reason, at: e.at, programSha256: e.programSha256 }); }
    if (e.event === 'reset') {
      if (trips.get(e.capability)?.id !== e.trip) throw new Refusal('STORE_DAMAGED', 'a reset has no trip');
      trips.delete(e.capability); serving.delete(e.capability);
    }
  }
  return { trips, serving, latest: events.at(-1)?.at ?? 0 };
}
/** Reads a store without opening it, for a person. */
export function inspectTrips(content: JournalContent): { readonly trips: readonly (Trip & { readonly capability: string })[]; readonly serving: readonly string[] } {
  const { trips, serving } = read(readLog<Event>(content, TRIPS_NAME, SCHEMAS).events);
  return { trips: [...trips].map(([capability, t]) => ({ capability, ...t })), serving: [...serving.keys()].filter((c) => !trips.has(c)) };
}

export class Trips implements TripStore {
  readonly #log: ChainedLog<Event> | null;
  readonly #clock: Clock;
  readonly #trips: Map<string, Trip>;
  readonly #serving = new Map<string, Promise<void>>();
  /** The write of each trip of this process. Whoever comes second waits for the same one, and learns of the same failure. */
  readonly #written = new Map<string, Promise<void>>();
  readonly #resetting = new Set<string>();
  #latest: number;
  private constructor(log: ChainedLog<Event> | null, clock: Clock, state: ReturnType<typeof read>) { this.#log = log; this.#clock = clock; this.#trips = state.trips; this.#latest = state.latest; }

  /** Forgets every trip when the process ends. It counts only where nothing but fixtures runs. */
  static memory(clock: Clock = systemClock): Trips { return new Trips(null, clock, read([])); }
  /** `create` allows a store that does not exist yet: the first start, and no other. */
  static async open(o: { readonly store: JournalStore; readonly clock?: Clock; readonly create?: boolean }): Promise<Trips> {
    try {
      const { log, events } = await ChainedLog.open<Event>({ store: o.store, name: TRIPS_NAME, schemas: SCHEMAS, create: o.create === true });
      const state = read(events), trips = new Trips(log, o.clock ?? systemClock, state);
      for (const [capability, programSha256] of state.serving) if (!state.trips.has(capability)) await trips.trip(capability, 'unclean-end', programSha256);
      // Each start adds two lines. What ended is not needed again.
      if (log.lines > 1000) await log.replace([...trips.#trips].map(([capability, t]) => ({ event: 'tripped', at: trips.#latest, capability, programSha256: t.programSha256, reason: t.reason, trip: t.id })));
      return trips;
    } catch (error) { await o.store.close().catch(() => undefined); throw error; }
  }
  get broken(): boolean { return this.#log?.halted ?? false; }
  get durable(): boolean { return this.#log !== null; }
  get(capability: string): Trip | null { return this.#trips.get(capability) ?? null; }

  async #write(change: Change): Promise<void> {
    this.#latest = Math.max(this.#latest, this.#clock.now());
    await this.#log?.append({ ...change, at: this.#latest } as Event);
  }
  trip(capability: string, reason: Reason, programSha256: string): Promise<void> {
    if (this.#trips.has(capability)) return this.#written.get(capability) ?? Promise.resolve();
    const at = Math.max(this.#latest, this.#clock.now()), id = digestJson([capability, reason, at, randomUUID()]);
    this.#trips.set(capability, { id, reason, at, programSha256 });
    const written = this.#write({ event: 'tripped', capability, programSha256, reason, trip: id });
    this.#written.set(capability, written);
    return written;
  }
  serve(capability: string, programSha256: string): Promise<void> {
    let written = this.#serving.get(capability);
    if (!written) this.#serving.set(capability, written = this.#write({ event: 'serving', capability, programSha256 }));
    return written;
  }
  async reset(signed: SignedReset, by: StageCheck): Promise<void> {
    const { capability = '' } = ((signed as Partial<SignedReset> | null)?.document ?? {}), trip = this.get(capability);
    if (!trip) throw new Refusal('RESET_REFUSED', 'there is no such trip');
    const denials = by.resetDenials(signed, capability, trip.id);
    if (denials.length) throw new Refusal('RESET_REFUSED', denials.map((d) => d.code));
    if (this.#resetting.has(capability)) throw new Refusal('RESET_REFUSED', 'a reset for this capability is already being recorded');
    this.#resetting.add(capability);
    try {
      await this.#write({ event: 'reset', capability, trip: trip.id, resetSha256: digestJson(signed.document) });
      // The next native answer has to be announced again.
      this.#serving.delete(capability);
      this.#trips.delete(capability);
      this.#written.delete(capability);
    } finally { this.#resetting.delete(capability); }
  }
  /** Only an end like this one says that nothing was found and lost. */
  async close(): Promise<void> {
    if (this.#serving.size && !this.broken) await this.#write({ event: 'closed' }).catch(() => undefined);
    await this.#log?.close();
  }
}
