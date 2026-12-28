// Who may start now, who waits, and who is told no (#332). It runs nothing, loads nothing and bills nothing. Whoever
// has a ticket runs the work through the pool or a supervised process, which keep their own limits. While work waits
// here nothing waits behind it: a ticket is only given when its lane and its memory are free.
//
//   told no at once    it can never fit, its line is full, or it cannot end before its deadline
//   order              whoever waited too long, then people before batches, then the project that got least
//   no overtaking      whoever waited too long keeps what gets free, until there is enough for it
import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import { type Demand, HOST, type ModelRoom, type WorkClass } from './demand.ts';

export interface Limits {
  /** What work may take on each device and on `host`, after the reserve for everything else on this machine. */
  readonly bytes: Readonly<Record<string, number>>;
  readonly cpus: number;
  /** Pieces of work at once, in all and for one project. */
  readonly running: number;
  readonly runningPerProject: number;
  readonly waiting: number;
  readonly waitingPerProject: number;
  /** After this long nothing overtakes a piece of work any more. */
  readonly patienceMs: Readonly<Record<WorkClass, number>>;
}
export interface Scope { readonly tenant: string; readonly project: string }
export interface Ask {
  /** The id of the request. While one runs or waits, a second one with it is refused. */
  readonly id: string;
  /** The lease of the product's own job, for its receipt. This side neither makes nor ends one. */
  readonly lease?: string | null;
  readonly scope: Scope;
  readonly work: WorkClass;
  readonly demand: Demand;
  /** From a measurement of this work on this machine. */
  readonly expectedMs: number;
  /** When whoever asked stops waiting, by the clock. */
  readonly deadline: number;
  /** A code when the work is no longer permitted. Asked right before it starts, and never answered from memory. */
  readonly denied: () => string | null;
  readonly signal?: AbortSignal;
}
export interface Receipt {
  readonly schema: 'sceno.model.capacity-receipt/v1'; readonly id: string; readonly lease: string | null; readonly work: WorkClass;
  /** `refused` and `gone` never started. */
  readonly state: 'done' | 'refused' | 'gone'; readonly code: string | null;
  readonly waitedMs: number; readonly heldMs: number | null; readonly expectedMs: number;
  readonly reserved: { readonly bytes: Readonly<Record<string, number>>; readonly cpus: number; readonly tokens: number } | null;
}
export interface Ticket {
  /** What is left until the deadline. The work gets this as its limit. */
  readonly remainingMs: number;
  readonly waitedMs: number;
  /** Gives everything back. `kept`: the memory was not given back for certain, so it stays counted. Later calls do nothing. */
  readonly release: (end?: { readonly kept?: boolean }) => void;
}

interface Item { readonly ask: Ask; readonly seq: number; readonly project: string; readonly entered: number; startedAt: number }
interface Waiting extends Item { readonly give: () => void; readonly refuse: (code: string, why: string, state?: Receipt['state']) => void }
/** Everything that a decision reads, so that a forecast can try it out on a copy. */
interface State { readonly used: Map<string, number>; readonly models: Map<string, number>; /** Models that did not confirm that they let go. */ readonly stuck: Set<string>; readonly running: Map<string, number>; count: number; readonly tags: Map<string, number>; virtual: number }

const projectOf = (s: Scope): string => JSON.stringify([s.tenant, s.project]);
const add = (m: Map<string, number>, k: string, n: number): void => { const v = (m.get(k) ?? 0) + n; if (v === 0) m.delete(k); else m.set(k, v); };
const RANK: Readonly<Record<WorkClass, number>> = { interactive: 0, background: 1 };

export class CapacityGovernor {
  readonly #limits: Limits;
  readonly #clock: Clock;
  readonly #log: (receipt: Receipt) => void;
  readonly #state: State = { used: new Map(), models: new Map(), stuck: new Set(), running: new Map(), count: 0, tags: new Map(), virtual: 0 };
  readonly #waiting: Waiting[] = [];
  readonly #active = new Map<string, Item>();
  #seq = 0;
  #closed = false;

  constructor({ limits, clock, log = () => {} }: { limits: Limits; clock: Clock; log?: (receipt: Receipt) => void }) {
    const numbers = [...Object.values(limits.bytes), limits.cpus, limits.running, limits.runningPerProject, limits.waiting, limits.waitingPerProject, ...Object.values(limits.patienceMs)];
    if (!(HOST in limits.bytes) || numbers.some((n) => !Number.isFinite(n) || n < 0)) throw new RangeError('every limit is a number, also the memory of the machine');
    this.#limits = structuredClone(limits); this.#clock = clock; this.#log = log;
  }

  /** Counts only: no id, project or content. */
  status(): { readonly running: number; readonly waiting: number; readonly used: Readonly<Record<string, number>> } {
    return { running: this.#state.count, waiting: this.#waiting.length, used: Object.fromEntries([...this.#state.used].sort(([a], [b]) => (a < b ? -1 : 1))) };
  }

  #room(r: ModelRoom): readonly (readonly [string, number])[] { return [[`lane:${r.key}`, r.lanes], [`tokens:${r.key}`, r.cacheTokens]]; }
  /** What it adds to the present state. A model that others use already is not paid for again. */
  #needs({ bytes, cpus, model }: Demand, s: State): Map<string, number> {
    const out = new Map<string, number>(Object.entries(bytes).map(([d, n]) => [`bytes:${d}`, n] as const));
    if (cpus) out.set('cpus', cpus);
    if (model) {
      const { room, tokens } = model;
      out.set(`lane:${room.key}`, 1).set(`tokens:${room.key}`, tokens);
      if (!s.models.has(room.key)) add(out, `bytes:${room.device}`, room.bytes);
    }
    return out;
  }
  #limit(name: string, d: Demand): number {
    if (name === 'cpus') return this.#limits.cpus;
    if (name.startsWith('bytes:')) return this.#limits.bytes[name.slice(6)] ?? 0;
    return d.model ? this.#room(d.model.room).find(([n]) => n === name)?.[1] ?? 0 : 0;
  }
  #fits(d: Demand, s: State): boolean {
    for (const [name, n] of this.#needs(d, s)) if ((s.used.get(name) ?? 0) + n > this.#limit(name, d)) return false;
    return true;
  }
  #hold(d: Demand, s: State): void {
    for (const [name, n] of this.#needs(d, s)) add(s.used, name, n);
    if (d.model) add(s.models, d.model.room.key, 1);
  }
  #begin(i: Item, s: State): void {
    this.#hold(i.ask.demand, s);
    add(s.running, i.project, 1); s.count++;
    // Start-time fair queueing: a project pays for what it was given, and none can save up while it is away.
    const tag = Math.max(s.virtual, s.tags.get(i.project) ?? 0);
    s.virtual = tag; s.tags.set(i.project, tag + Math.max(1, i.ask.expectedMs));
    for (const [p, t] of s.tags) if (t <= s.virtual && !s.running.has(p)) s.tags.delete(p);
  }
  #end(i: Item, s: State, kept = false): void {
    const { bytes, cpus, model } = i.ask.demand;
    add(s.running, i.project, -1); s.count--;
    if (cpus) add(s.used, 'cpus', -cpus);
    if (model) {
      const { room, tokens } = model;
      add(s.used, `lane:${room.key}`, -1); add(s.used, `tokens:${room.key}`, -tokens);
      add(s.models, room.key, -1);
      if (kept) s.stuck.add(room.key);
      if (!s.models.has(room.key) && !s.stuck.has(room.key)) add(s.used, `bytes:${room.device}`, -room.bytes);
    }
    if (!kept) for (const [d, n] of Object.entries(bytes)) add(s.used, `bytes:${d}`, -n);
  }

  /** The ones that may start now, in order. `s` is changed as if they had. */
  #choose<T extends Item>(waiting: readonly T[], state: State, now: number): T[] {
    const late = (i: Item): boolean => now - i.entered >= this.#limits.patienceMs[i.ask.work], started: T[] = [], left = [...waiting];
    for (;;) {
      const tag = (i: Item): number => Math.max(state.virtual, state.tags.get(i.project) ?? 0);
      left.sort((a, b) => Number(late(b)) - Number(late(a)) || (late(a) ? a.seq - b.seq : RANK[a.ask.work] - RANK[b.ask.work] || tag(a) - tag(b) || a.seq - b.seq));
      let next: T | undefined;
      // What the late ones wait for counts against everybody after them, in this choice only.
      let view = state;
      for (const i of left) {
        if (state.count >= this.#limits.running) break;
        if ((state.running.get(i.project) ?? 0) >= this.#limits.runningPerProject) continue;
        // A model that a late one only waits for is not there yet, so the real state counts too.
        if (this.#fits(i.ask.demand, view) && (view === state || this.#fits(i.ask.demand, state))) { next = i; break; }
        if (late(i)) { if (view === state) view = copy(state); this.#hold(i.ask.demand, view); }
      }
      if (!next) return started;
      left.splice(left.indexOf(next), 1);
      this.#begin(next, state);
      started.push(next);
    }
  }

  /** When it would start if everything takes as long as expected and nobody else came. The best case, so a no is a real no. */
  #forecast(item: Item): number {
    const s = copy(this.#state), waiting: Item[] = [...this.#waiting, item], running = [...this.#active.values()].map((i) => ({ i, end: Math.max(this.#clock.now(), i.startedAt + i.ask.expectedMs) }));
    let now = this.#clock.now();
    for (;;) {
      for (const i of this.#choose(waiting, s, now)) {
        if (i === item) return now;
        waiting.splice(waiting.indexOf(i), 1);
        running.push({ i, end: now + i.ask.expectedMs });
      }
      running.sort((a, b) => a.end - b.end);
      const first = running.shift();
      if (!first) return Infinity;
      now = first.end;
      this.#end(first.i, s);
    }
  }

  #receipt(i: Item, state: Receipt['state'], code: string | null): void {
    const now = this.#clock.now(), { ask } = i, ran = state === 'done';
    const receipt: Receipt = { schema: 'sceno.model.capacity-receipt/v1', id: ask.id, lease: ask.lease ?? null, work: ask.work, state, code, waitedMs: (ran ? i.startedAt : now) - i.entered, heldMs: ran ? now - i.startedAt : null, expectedMs: ask.expectedMs,
      reserved: ran ? { bytes: ask.demand.bytes, cpus: ask.demand.cpus, tokens: ask.demand.model?.tokens ?? 0 } : null };
    try { this.#log(receipt); } catch { /* a log that breaks stops no work */ }
  }

  /** Resolves when the work may start. Rejects with a stable code, and then nothing of it ever ran. */
  enter(ask: Ask): Promise<Ticket> {
    const now = this.#clock.now(), project = projectOf(ask.scope), item: Item = { ask, seq: this.#seq++, project, entered: now, startedAt: now };
    const no = (code: string, why: string): Promise<never> => { this.#receipt(item, 'refused', code); return Promise.reject(new Refusal(code, why)); };
    if (!(ask.expectedMs > 0) || !Number.isFinite(ask.expectedMs) || !Number.isFinite(ask.deadline)) return no('DEMAND_UNKNOWN', 'nobody measured how long this takes, or it has no deadline');
    if (this.#closed) return no('UNLOADED', 'nothing is taken any more');
    if (ask.signal?.aborted) return no('CANCELLED', 'the caller cancelled before it began');
    const denied = ask.denied();
    if (denied) return no(denied, 'this work is not permitted');
    if (this.#active.has(ask.id) || this.#waiting.some((w) => w.ask.id === ask.id)) return no('DUPLICATE_REQUEST', 'a request with this id runs or waits');
    // Alone on an empty machine. Memory that somebody did not give back is gone for this too.
    const empty: State = { used: new Map(this.#lost), models: new Map(), stuck: new Set(), running: new Map(), count: 0, tags: new Map(), virtual: 0 };
    if (!this.#fits(ask.demand, empty) || this.#limits.running < 1 || this.#limits.runningPerProject < 1) return no('NEVER_FITS', 'it needs more than this machine may give to one piece of work');
    const start = this.#forecast(item);
    if (start + ask.expectedMs > ask.deadline) return no('DEADLINE_UNREACHABLE', 'it could not end before its deadline, even if nobody else came');
    if (start > now) {
      if (this.#waiting.length >= this.#limits.waiting) return no('QUEUE_FULL', `${this.#waiting.length} pieces of work are waiting`);
      if (this.#waiting.filter((w) => w.project === project).length >= this.#limits.waitingPerProject) return no('PROJECT_QUEUE_FULL', 'this project has as much waiting as it may');
    }
    return new Promise<Ticket>((resolve, reject) => {
      const leave = (): boolean => { const i = this.#waiting.indexOf(w); if (i >= 0) this.#waiting.splice(i, 1); stopTimer(); ask.signal?.removeEventListener('abort', stop); return i >= 0; };
      const w: Waiting = Object.assign(item, {
        give: () => { leave(); resolve(this.#ticket(w)); },
        refuse: (code: string, why: string, state: Receipt['state'] = 'gone') => { if (!leave()) return; this.#receipt(w, state, code); reject(new Refusal(code, why)); },
      });
      const stop = (): void => { w.refuse('CANCELLED', 'the caller cancelled while it waited'); this.#pump(); };
      const stopTimer = this.#clock.after(Math.max(0, ask.deadline - ask.expectedMs - now) + 1, () => { w.refuse('DEADLINE_PASSED', 'it waited until it could no longer end in time'); this.#pump(); });
      ask.signal?.addEventListener('abort', stop, { once: true });
      this.#waiting.push(w);
      this.#pump();
    });
  }

  /** Memory that was never given back, by its name in `used`. */
  readonly #lost = new Map<string, number>();
  #ticket(i: Item): Ticket {
    let done = false;
    const now = this.#clock.now();
    return {
      remainingMs: i.ask.deadline - now, waitedMs: now - i.entered,
      release: ({ kept = false } = {}) => {
        if (done) return;
        done = true;
        const { bytes, model } = i.ask.demand;
        if (kept) for (const [d, n] of Object.entries(bytes)) add(this.#lost, `bytes:${d}`, n);
        if (kept && model && !this.#state.stuck.has(model.room.key)) add(this.#lost, `bytes:${model.room.device}`, model.room.bytes);
        this.#active.delete(i.ask.id);
        this.#end(i, this.#state, kept);
        this.#receipt(i, 'done', kept ? 'MEMORY_KEPT' : null);
        this.#pump();
      },
    };
  }
  #pump(): void {
    if (this.#closed) return;
    // Whoever lost the permission while waiting takes no place from the others.
    for (const w of [...this.#waiting]) { const code = w.ask.denied(); if (code) w.refuse(code, 'the permission is gone'); }
    const now = this.#clock.now();
    for (const w of this.#choose(this.#waiting, this.#state, now)) { w.startedAt = now; this.#active.set(w.ask.id, w); w.give(); }
  }

  /** For whoever learns of a revocation, or that a limit of the machine is free again. */
  recheck(): void { this.#pump(); }
  /** Refuses whatever waits. What runs goes on and gives its ticket back. */
  close(): void { this.#closed = true; for (const w of [...this.#waiting]) w.refuse('UNLOADED', 'nothing is taken any more'); }
}
const copy = (s: State): State => ({ used: new Map(s.used), models: new Map(s.models), stuck: new Set(s.stuck), running: new Map(s.running), count: s.count, tags: new Map(s.tags), virtual: s.virtual });
