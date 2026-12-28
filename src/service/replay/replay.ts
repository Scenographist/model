// What the service has to remember so that nothing runs twice: used nonces,
// claimed requests and cancellations. With a store it survives a restart. It
// holds digests, times and states only: no account, id, prompt or answer.
import type { Clock } from '../../core/clock.ts';
import { digestJson, HEX64 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { ChainedLog, eventSchema, type JournalContent, type JournalStore, readLog } from '../../storage/chained-log.ts';

/** How far the two clocks may differ. */
export const SKEW_MS = 60_000;
export const REPLAY_NAME = { project: 'model-service', environment: 'replay-v1' } as const;
/** `unknown`: the service ended while it ran. Nobody can say whether there was an answer. */
export type Outcome = 'completed' | 'failed' | 'cancelled' | 'unknown';
export interface Claim { readonly key: string; readonly cancelKey: string; readonly requestSha256: string; readonly until: number; state: 'pending' | Outcome }

type Event = { readonly at: number } & (
  | { readonly event: 'opened' } | { readonly event: 'kept' }
  | { readonly event: 'nonce'; readonly nonce: Nonce }
  | { readonly event: 'claimed'; readonly nonce: Nonce | null; readonly key: string; readonly cancelKey: string; readonly requestSha256: string; readonly until: number }
  | { readonly event: 'settled'; readonly key: string; readonly state: Outcome | 'released' }
  | { readonly event: 'cancelled'; readonly nonce: Nonce | null; readonly key: string; readonly until: number });
export interface Nonce { readonly key: string; readonly until: number }
type Change = Event extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never;

const HEX = { type: 'string', pattern: HEX64.source }, TIME = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const NONCE = { type: 'object', additionalProperties: false, required: ['key', 'until'], properties: { key: HEX, until: TIME } }, MAYBE = { oneOf: [{ type: 'null' }, NONCE] };
const SCHEMAS = {
  /** A new process has read everything. What was pending has no known end, and an older process can write no more. */
  opened: eventSchema('opened', {}),
  /** The first line after old lines were dropped. */
  kept: eventSchema('kept', {}),
  nonce: eventSchema('nonce', { nonce: NONCE }),
  claimed: eventSchema('claimed', { nonce: MAYBE, key: HEX, cancelKey: HEX, requestSha256: HEX, until: TIME }),
  settled: eventSchema('settled', { key: HEX, state: { enum: ['completed', 'failed', 'cancelled', 'unknown', 'released'] } }),
  cancelled: eventSchema('cancelled', { nonce: MAYBE, key: HEX, until: TIME }),
};

/** The product can work out the same digest for its own request, and look it up. */
export const scoped = (accountId: string, id: string): string => digestJson([accountId, id]);
const nonceKey = (keyId: string, nonce: string): string => digestJson(['nonce', keyId, nonce]);

class Known {
  readonly nonces = new Map<string, number>();
  /** Under the request and under its cancellation. */
  readonly claims = new Map<string, Claim>();
  readonly cancelled = new Map<string, number>();
  latest = 0;

  /** False if this event cannot follow the ones before it. */
  apply(e: Event): boolean {
    this.latest = Math.max(this.latest, e.at);
    if (e.event === 'opened') for (const c of this.claims.values()) if (c.state === 'pending') c.state = 'unknown';
    if ('nonce' in e && e.nonce) { if ((this.nonces.get(e.nonce.key) ?? 0) > e.at) return false; this.nonces.set(e.nonce.key, e.nonce.until); }
    if (e.event === 'cancelled') this.cancelled.set(e.key, e.until);
    if (e.event === 'claimed') {
      if (e.key === e.cancelKey || [e.key, e.cancelKey].some((k) => (this.claims.get(k)?.until ?? 0) > e.at)) return false;
      const { key, cancelKey, requestSha256, until } = e, claim: Claim = { key, cancelKey, requestSha256, until, state: 'pending' };
      this.claims.set(key, claim).set(cancelKey, claim);
    }
    if (e.event === 'settled') {
      const c = this.claims.get(e.key);
      if (c?.key !== e.key || c.state !== 'pending') return false;
      if (e.state === 'released') this.drop(c); else c.state = e.state;
    }
    return true;
  }
  drop(c: Claim): void { this.claims.delete(c.key); this.claims.delete(c.cancelKey); }
  forget(now: number): void {
    for (const map of [this.nonces, this.cancelled]) for (const [k, until] of map) if (until <= now) map.delete(k);
    // An expired request is refused before this memory is read, so it is not needed again.
    for (const c of this.claims.values()) if (c.state !== 'pending' && c.until <= now) this.drop(c);
  }
  events(): Event[] {
    const at = this.latest, claims = new Set(this.claims.values());
    return [{ event: 'kept', at },
      ...[...this.nonces].map(([key, until]): Event => ({ event: 'nonce', at, nonce: { key, until } })),
      ...[...claims].flatMap(({ state, ...c }): Event[] => [{ event: 'claimed', at, nonce: null, ...c }, ...(state === 'pending' ? [] : [{ event: 'settled' as const, at, key: c.key, state }])]),
      ...[...this.cancelled].map(([key, until]): Event => ({ event: 'cancelled', at, nonce: null, key, until }))];
  }
}

const damaged = (): Refusal => new Refusal('STORE_DAMAGED', 'the store does not verify: its events contradict each other');
function known(events: readonly Event[]): Known {
  const k = new Known();
  for (const e of events) if (!k.apply(e)) throw damaged();
  return k;
}

export interface ReplayReport { readonly lines: number; readonly nonces: number; readonly cancellations: number; readonly states: Readonly<Record<Claim['state'], number>>; /** What to ask the product about. `key` is `scoped(accountId, requestId)`. */ readonly unresolved: readonly { readonly key: string; readonly requestSha256: string; readonly until: number }[] }
/** Reads a store without opening it, for a person. A claim that is pending here may still be running. */
export function inspectReplay(content: JournalContent): ReplayReport {
  const { events } = readLog<Event>(content, REPLAY_NAME, SCHEMAS), k = known(events), claims = [...new Set(k.claims.values())], states = { pending: 0, completed: 0, failed: 0, cancelled: 0, unknown: 0 };
  for (const c of claims) states[c.state]++;
  return { lines: events.length, nonces: k.nonces.size, cancellations: k.cancelled.size, states, unresolved: claims.filter((c) => c.state === 'pending' || c.state === 'unknown').map((c) => ({ key: c.key, requestSha256: c.requestSha256, until: c.until })) };
}

export class Replay {
  readonly #clock: Clock;
  readonly #limit: number;
  readonly #known: Known;
  readonly #log: ChainedLog<Event> | null;
  private constructor(clock: Clock, limit: number, k: Known, log: ChainedLog<Event> | null) { this.#clock = clock; this.#limit = limit; this.#known = k; this.#log = log; }

  /** Forgets everything when the process ends. For fixtures only. */
  static memory(clock: Clock, limit = 10_000): Replay { return new Replay(clock, limit, new Known(), null); }
  /** `create` allows a store that does not exist yet: the first start, and no other. */
  static async open(o: { readonly store: JournalStore; readonly clock: Clock; readonly limit?: number; readonly create?: boolean }): Promise<Replay> {
    try {
      const { log, events } = await ChainedLog.open<Event>({ store: o.store, name: REPLAY_NAME, schemas: SCHEMAS, create: o.create === true });
      const replay = new Replay(o.clock, o.limit ?? 10_000, known(events), log);
      replay.now();
      replay.#known.apply({ event: 'opened', at: replay.#known.latest });
      replay.#known.forget(replay.#known.latest);
      await replay.#write({ event: 'opened' });
      return replay;
    } catch (error) { await o.store.close().catch(() => undefined); throw error; }
  }

  get durable(): boolean { return this.#log !== null; }
  /** Never earlier than a time that was seen before. A clock that goes back would make old signatures look fresh again. */
  now(): number { return this.#known.latest = Math.max(this.#known.latest, this.#clock.now()); }
  get problem(): 'STORE_DOWN' | 'CLOCK_BEHIND' | null {
    if (this.#log?.halted) return 'STORE_DOWN';
    return this.#known.latest - this.#clock.now() > SKEW_MS ? 'CLOCK_BEHIND' : null;
  }

  async #write(change: Change): Promise<void> {
    const log = this.#log;
    if (!log) return;
    await log.append({ ...change, at: this.#known.latest } as Event);
    const k = this.#known;
    // What is known now goes in after every line that waits already. Once is enough, so the last of them does it.
    if (log.idle && log.lines > 1000 + 4 * (k.nonces.size + k.claims.size + k.cancelled.size)) await log.replace(k.events());
  }

  /** Takes a nonce at once, so that nobody else can. It is durable only after one of the three writes below. */
  take(keyId: string, nonce: string): Nonce | 'REPLAYED' | 'BUSY' {
    const now = this.now(), k = this.#known, key = nonceKey(keyId, nonce);
    k.forget(now);
    if (k.nonces.has(key)) return 'REPLAYED';
    if (k.nonces.size >= this.#limit || (this.#log && this.#log.lines > 2000 + 16 * this.#limit)) return 'BUSY';
    const taken = { key, until: now + 2 * SKEW_MS + 1 };
    k.nonces.set(key, taken.until);
    return taken;
  }
  find(key: string): Claim | undefined { return this.#known.claims.get(key); }
  isCancelled(key: string): boolean { return this.#known.cancelled.has(key); }

  spend(nonce: Nonce): Promise<void> { return this.#write({ event: 'nonce', nonce }); }
  /** The claim counts here at once. Nothing may run before `written`. */
  claim(nonce: Nonce, c: Omit<Claim, 'state'>): { readonly claim: Claim; readonly written: Promise<void> } {
    const { claims } = this.#known;
    if (claims.has(c.key) || claims.has(c.cancelKey)) throw new Refusal('REQUEST_ID_REUSED', 'this id already names another request');
    if (claims.size + 2 > this.#limit) throw new Refusal('BUSY', 'too much to remember');
    const claim: Claim = { ...c, state: 'pending' };
    claims.set(c.key, claim).set(c.cancelKey, claim);
    return { claim, written: this.#write({ event: 'claimed', nonce, key: c.key, cancelKey: c.cancelKey, requestSha256: c.requestSha256, until: c.until }) };
  }
  /** `released`: it certainly stopped without an answer, so it may be asked again. */
  settle(claim: Claim, state: Outcome | 'released'): Promise<void> {
    if (state === 'released') this.#known.drop(claim); else claim.state = state;
    return this.#write({ event: 'settled', key: claim.key, state });
  }
  cancel(nonce: Nonce, key: string, forMs: number): Promise<void> {
    const { cancelled } = this.#known, until = this.now() + forMs;
    if (!cancelled.has(key) && cancelled.size >= this.#limit) throw new Refusal('BUSY', 'too much to remember');
    cancelled.set(key, until);
    return this.#write({ event: 'cancelled', nonce, key, until });
  }
  async close(): Promise<void> { await this.#log?.close(); }
}
