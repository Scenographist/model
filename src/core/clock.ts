/** Time as a dependency, so that deadlines and receipts can be replayed exactly. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** Runs `fn` once after `ms`. Returns a function that cancels it. */
  after(ms: number, fn: () => void): () => void;
}

/** Node fires a longer timer at once. */
const MAX_DELAY_MS = 2 ** 31 - 1;

export const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, fn) {
    if (!(ms >= 0 && ms <= MAX_DELAY_MS)) throw new RangeError(`a delay must be 0 to ${MAX_DELAY_MS} ms`);
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export const isoTime = (clock: Clock): string => new Date(clock.now()).toISOString();

/** The instant every synthetic fixture starts at. */
export const FIXTURE_EPOCH = Date.parse('2026-01-01T00:00:00.000Z');

/** Moves only when told to. Timers fire in due order, then in the order they were set. */
export class ManualClock implements Clock {
  #now: number;
  #seq = 0;
  #advancing = false;
  #timers: { due: number; seq: number; fn: () => void }[] = [];

  constructor(start: number = FIXTURE_EPOCH) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  after(ms: number, fn: () => void): () => void {
    if (!(ms >= 0)) throw new RangeError('a delay must be 0 or more');
    const timer = { due: this.#now + ms, seq: this.#seq++, fn };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((t) => t !== timer);
    };
  }

  /** Timers still waiting. Zero after a clean shutdown. */
  get pending(): number {
    return this.#timers.length;
  }

  advance(ms: number): void {
    if (!(ms >= 0)) throw new RangeError('a clock cannot move backwards');
    if (this.#advancing) throw new Error('a timer callback cannot advance its own clock');
    this.#advancing = true;
    try { this.#run(this.#now + ms); } finally { this.#advancing = false; }
  }

  #run(end: number): void {
    for (;;) {
      const next = this.#timers.filter((t) => t.due <= end).sort((a, b) => a.due - b.due || a.seq - b.seq)[0];
      if (!next) break;
      this.#timers = this.#timers.filter((t) => t !== next);
      this.#now = next.due;
      next.fn();
    }
    this.#now = end;
  }
}
