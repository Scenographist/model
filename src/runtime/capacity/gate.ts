// The one door to the compute of a machine. Every kind of work comes through it:
// answers of a model, embeddings, geometry and renders. It starts what fits,
// lets a bounded number wait, and says no with a reason to the rest.
//
// It keeps nothing. The product owns the lasting queue, the job leases and the
// bill; what waits here waits in memory, for as long as its caller does, and
// ends with the process. It has no permission to give either: `allowed` asks
// whoever has.
import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import type { MemoryHold, MemoryLedger } from './ledger.ts';

/** The first goes first. Set by the code that serves a route, and never taken from a request. */
export const LEVELS = ['interactive', 'engineering', 'batch'] as const;
export type Level = (typeof LEVELS)[number];

export interface Demand {
  /** Processor cores, places on an accelerator, or whatever else the policy counts. */
  readonly units: Readonly<Record<string, number>>;
  /** Of this piece of work alone. What a loaded model holds is under `model`. */
  readonly memory: readonly { readonly device: string; readonly bytes: number }[];
  /** Needed for a model that may not be loaded yet. `lanes` is how many it answers at once. */
  readonly model: { readonly key: string; readonly device: string; readonly bytes: number; readonly lanes: number } | null;
}
export interface Work {
  /** The product's id for it. The same one does not run twice at once. */
  readonly id: string;
  readonly scope: { readonly tenant: string; readonly project: string };
  readonly level: Level;
  readonly demand: Demand;
  /** It is worthless after this moment. */
  readonly deadline: number;
  /** How long it is expected to run at least. Null when nobody measured it. */
  readonly expectedMs: number | null;
  /** Asked when it comes, when it starts, and in between by `recheck`. Null: it may. */
  readonly allowed?: () => Refusal | null;
}
export interface Limits { readonly running: number; readonly waiting: number }
/** Explicit offline comparisons. Normal hosts use the incumbent order. */
export type QueueExperiment = { readonly kind: 'warm-affinity' } | { readonly kind: 'deadline-reservation'; readonly windowMs: number };
export interface Policy {
  readonly units: Readonly<Record<string, number>>;
  readonly all: Limits;
  readonly project: Limits & { /** The share of each unit and each store of memory that one project may hold. Of units always one at least. */ readonly share: number };
  /** After this long a piece of work goes before every level, and nothing small slips past it any more. */
  readonly agingMs: number;
}
/** What knows about loaded models. */
export interface Models {
  readonly isWarm: (key: string) => boolean;
  /** Bytes of models that nobody uses now, on any device of this store. */
  readonly idleBytes: (store: string) => number;
  /** Unloads such models until `bytes` are free, or as many as there are, and then says so. */
  readonly makeRoom: (store: string, bytes: number, done: () => void) => void;
}
export interface Hold {
  readonly waitedMs: number;
  /** The model is there now, so its memory is counted by whoever loaded it. */
  readonly loaded: () => void;
  /** Exactly once; later calls do nothing. `lost`: nobody confirmed that it ended, so its memory stays counted. */
  readonly release: (how?: 'ended' | 'lost') => void;
}
export interface Outcome { readonly start: (hold: Hold) => void; readonly refuse: (why: Refusal) => void }

interface Waiter { readonly work: Work; readonly project: string; readonly on: Outcome; readonly since: number; readonly seq: number; end: () => void }
/** `project`: only its own limits are in the way. `lane`: its model is busy. `machine`: there is too little left. */
type Obstacle = 'project' | 'lane' | 'machine' | null;

const LONGEST_TIMER_MS = 2 ** 31 - 1;
const NO_MODELS: Models = { isWarm: () => false, idleBytes: () => 0, makeRoom: (_s, _b, done) => { done(); } };
export const projectKey = ({ tenant, project }: Work['scope']): string => JSON.stringify([tenant, project]);

export class CapacityGate {
  readonly #o: { readonly clock: Clock; readonly policy: Policy; readonly ledger: MemoryLedger; readonly models: Models };
  readonly #waiting: Waiter[] = [];
  readonly #ids = new Set<string>();
  /** Units in use, by unit and then by project. */
  readonly #used = new Map<string, Map<string, number>>();
  readonly #running = new Map<string, number>();
  readonly #lanes = new Map<string, number>();
  /** How much of the machine each project has had, for turns among equals. */
  readonly #turns = new Map<string, number>();
  readonly #refused = new Map<string, number>();
  readonly #stopListening: () => void;
  readonly #experiment: QueueExperiment | undefined;
  #seq = 0;
  #pumping = false;
  /** While a model loads or makes room, nothing else may take memory. */
  #moving = false;
  #closed = false;

  constructor({ models = NO_MODELS, experiment, ...rest }: { readonly clock: Clock; readonly policy: Policy; readonly ledger: MemoryLedger; readonly models?: Models; readonly experiment?: QueueExperiment }) {
    const { all, project, agingMs, units } = rest.policy, whole = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
    if (![all.running, project.running].every((n) => whole(n) && n > 0) || ![all.waiting, project.waiting, ...Object.values(units)].every(whole) || !(agingMs >= 0) || !(project.share > 0 && project.share <= 1)) throw new RangeError('a limit is not usable');
    this.#o = { models, ...rest };
    if (experiment?.kind === 'deadline-reservation' && !whole(experiment.windowMs)) throw new RangeError('a reservation window needs whole milliseconds');
    this.#experiment = experiment && { ...experiment };
    this.#stopListening = rest.ledger.onFree(() => { this.#pump(); });
  }

  status(): { readonly running: number; readonly waiting: number; readonly refused: Readonly<Record<string, number>>; readonly units: Readonly<Record<string, number>> } {
    return { running: this.#sum(this.#running), waiting: this.#waiting.length, refused: Object.fromEntries([...this.#refused].sort()), units: Object.fromEntries(Object.keys(this.#o.policy.units).map((u) => [u, this.#sum(this.#used.get(u))])) };
  }
  #sum(m: ReadonlyMap<string, number> | undefined): number { return [...(m?.values() ?? [])].reduce((a, b) => a + b, 0); }
  #add(m: Map<string, number>, key: string, n: number): void { const v = (m.get(key) ?? 0) + n; if (v) m.set(key, v); else m.delete(key); }

  /** So many of a unit may one project have. A share of a single place would be none for everybody. */
  #own(unit: string): number { const total = this.#o.policy.units[unit]!; return Math.min(total, Math.max(1, Math.floor(total * this.#o.policy.project.share))); }

  /** Bytes by store: its own, and those of its model where that is not loaded. Null for a device that nobody measured. */
  #bytes({ demand: { memory, model } }: Work, cold: boolean): Map<string, number> | null {
    const out = new Map<string, number>();
    for (const m of [...memory, ...(model && cold ? [model] : [])]) {
      const store = this.#o.ledger.store(m.device);
      if (store === null) return null;
      this.#add(out, store, m.bytes);
    }
    return out;
  }

  /** Why it could never run here, whoever else is there. */
  #impossible(work: Work): Refusal | null {
    const { policy, ledger } = this.#o, { share } = policy.project, bytes = this.#bytes(work, true);
    if (!bytes) return new Refusal('MEMORY_UNKNOWN', 'nobody measured the memory of this device');
    for (const [unit, n] of Object.entries(work.demand.units)) {
      const total = Object.hasOwn(policy.units, unit) ? policy.units[unit]! : 0;
      if (!(Number.isSafeInteger(n) && n >= 0) || n > total) return new Refusal('CAPACITY_IMPOSSIBLE', `it needs ${n} of ${total} ${unit}`);
      if (n > this.#own(unit)) return new Refusal('PROJECT_CAPACITY_IMPOSSIBLE', `it needs more ${unit} than one project may have`);
    }
    for (const [store, n] of bytes) {
      if (!Number.isSafeInteger(n) || n < 0 || n > ledger.total(store)) return new Refusal('CAPACITY_IMPOSSIBLE', `it needs ${n} of ${ledger.total(store)} bytes`);
      if (n > ledger.total(store) * share) return new Refusal('PROJECT_CAPACITY_IMPOSSIBLE', 'it needs more memory than one project may have');
    }
    if (work.demand.model && !(work.demand.model.lanes > 0)) return new Refusal('CAPACITY_IMPOSSIBLE', 'its model has no lane');
    return null;
  }

  /** Starts it now or later, or refuses it. One of the two is called, once. The result takes it back while it waits. */
  enter(work: Work, on: Outcome): () => void {
    const { clock, policy } = this.#o, project = projectKey(work.scope), now = clock.now(), late = work.deadline - (work.expectedMs ?? 0);
    const no = (why: Refusal): (() => void) => { this.#count(why); on.refuse(why); return () => undefined; };
    if (this.#closed) return no(new Refusal('UNLOADED', 'the machine takes no more work'));
    if (this.#ids.has(work.id)) return no(new Refusal('DUPLICATE_WORK', 'this piece of work is here already'));
    const gone = work.allowed?.() ?? null;
    if (gone) return no(gone);
    if (!(work.deadline > now)) return no(new Refusal('DEADLINE_PASSED', 'its time is over'));
    if (late < now) return no(new Refusal('DEADLINE_UNREACHABLE', 'it would end too late even if it began now'));
    const never = this.#impossible(work);
    if (never) return no(never);
    if (![...this.#waiting.map((w) => w.project), ...this.#running.keys()].includes(project)) {
      // Whoever was away has not saved up turns.
      const others = [...new Set([...this.#waiting.map((w) => w.project), ...this.#running.keys()])].map((p) => this.#turns.get(p) ?? 0);
      this.#turns.set(project, Math.max(this.#turns.get(project) ?? 0, others.length ? Math.min(...others) : 0));
    }
    const waiter: Waiter = { work, project, on, since: now, seq: this.#seq++, end: () => undefined };
    this.#ids.add(work.id);
    this.#waiting.push(waiter);
    this.#pump();
    const at = this.#waiting.indexOf(waiter);
    if (at >= 0) {
      // Counted only now, because what starts at once does not wait.
      const full = this.#waiting.length > policy.all.waiting ? 'QUEUE_FULL' : this.#waiting.filter((w) => w.project === project).length > policy.project.waiting ? 'PROJECT_QUEUE_FULL' : null;
      if (full) { this.#refuse(waiter, new Refusal(full, 'as many are waiting as may')); return () => undefined; }
      const wait = (): void => {
        const left = late - clock.now();
        if (left > 0) { waiter.end = clock.after(Math.min(left, LONGEST_TIMER_MS), wait); return; }
        this.#refuse(waiter, new Refusal(work.expectedMs === null ? 'DEADLINE_PASSED' : 'DEADLINE_UNREACHABLE', 'it waited until there was too little time left'));
      };
      wait();
    }
    return () => { this.#refuse(waiter, new Refusal('CANCELLED', 'the caller cancelled while waiting')); };
  }

  #count(why: Refusal): void { this.#refused.set(why.code, (this.#refused.get(why.code) ?? 0) + 1); }
  /** Does nothing for work that has started or was refused before. */
  #refuse(w: Waiter, why: Refusal): void {
    const at = this.#waiting.indexOf(w);
    if (at < 0) return;
    this.#waiting.splice(at, 1);
    this.#ids.delete(w.work.id);
    w.end();
    this.#count(why);
    w.on.refuse(why);
    // It may have been the one that everybody waited behind.
    this.#pump();
  }

  #obstacle(w: Waiter): Obstacle {
    const { work, project } = w, { policy, ledger, models } = this.#o, { model, units } = work.demand, cold = model !== null && !models.isWarm(model.key), bytes = this.#bytes(work, cold)!;
    if ((this.#running.get(project) ?? 0) >= policy.project.running) return 'project';
    for (const [u, n] of Object.entries(units)) if ((this.#used.get(u)?.get(project) ?? 0) + n > this.#own(u)) return 'project';
    for (const [store, n] of bytes) if (n > 0 && ledger.heldBy(store, project) + n > ledger.total(store) * policy.project.share) return 'project';
    if (model && (this.#lanes.get(model.key) ?? 0) >= model.lanes) return 'lane';
    if (this.#sum(this.#running) >= policy.all.running) return 'machine';
    for (const [u, n] of Object.entries(units)) if (this.#sum(this.#used.get(u)) + n > policy.units[u]!) return 'machine';
    const needs = [...bytes].filter(([, n]) => n > 0);
    if (this.#moving && (cold || needs.length)) return 'machine';
    for (const [store, n] of needs) {
      const free = ledger.total(store) - ledger.used(store);
      if (free >= n) continue;
      // No model goes for work that may not run any more. Starting it refuses it.
      if (work.allowed?.()) return null;
      // Made before anything is taken, for a new model and for what the work itself needs together. Then all are looked at again.
      if (free + models.idleBytes(store) < n) return 'machine';
      this.#moving = true;
      models.makeRoom(store, n, () => { this.#moving = false; this.#pump(); });
      // What was unloaded may have been its own model, so nothing from above still holds.
      return this.#moving || ledger.total(store) - ledger.used(store) < n ? 'machine' : this.#obstacle(w);
    }
    return null;
  }

  #urgent({ work }: Waiter, now: number): boolean {
    const option = this.#experiment, expected = work.expectedMs;
    return option?.kind === 'deadline-reservation' && expected !== null && work.deadline - expected - now <= option.windowMs;
  }

  #order(): Waiter[] {
    const { clock, policy, models } = this.#o, now = clock.now(), old = (w: Waiter): boolean => now - w.since >= policy.agingMs, turn = (w: Waiter): number => this.#turns.get(w.project) ?? 0;
    const warm = ({ work: { demand: { model } } }: Waiter): boolean => this.#experiment?.kind === 'warm-affinity' && model !== null && models.isWarm(model.key);
    return [...this.#waiting].sort((a, b) => Number(old(b)) - Number(old(a)) || (old(a) ? a.seq - b.seq
      : Number(this.#urgent(b, now)) - Number(this.#urgent(a, now)) || LEVELS.indexOf(a.work.level) - LEVELS.indexOf(b.work.level)
      || Number(warm(b)) - Number(warm(a)) || turn(a) - turn(b) || a.seq - b.seq));
  }

  /** Starts whatever may start now. */
  #pump(): void {
    // Starting something can call back in here; the loop below sees what that changed.
    if (this.#pumping || this.#closed) return;
    this.#pumping = true;
    try {
      for (let again = true; again;) {
        again = false;
        const behind = new Set<string>();
        for (const w of this.#order()) {
          if (behind.has(w.project)) continue;
          const obstacle = this.#obstacle(w);
          if (obstacle === null) { this.#start(w); again = true; break; }
          // Small work must not keep the machine too full for one that has waited long. Where only the limits
          // of its own project are in the way, just that project waits for it.
          const now = this.#o.clock.now();
          if (now - w.since < this.#o.policy.agingMs && !this.#urgent(w, now)) continue;
          if (obstacle === 'machine') break;
          if (obstacle === 'project') behind.add(w.project);
        }
      }
      // Turns only mean something among those who are here.
      if (!this.#waiting.length && !this.#running.size) this.#turns.clear();
    } finally { this.#pumping = false; }
  }

  #start(w: Waiter): void {
    const { work, project } = w, { policy, ledger, models, clock } = this.#o, { units, memory, model } = work.demand;
    this.#waiting.splice(this.#waiting.indexOf(w), 1);
    w.end();
    const gone = work.allowed?.() ?? null;
    if (gone) { this.#ids.delete(work.id); this.#count(gone); w.on.refuse(gone); return; }
    const cold = model !== null && !models.isWarm(model.key), held: MemoryHold[] = [];
    for (const m of memory) { const h = ledger.take(project, m.device, m.bytes); if (!h) throw new Error('memory was promised twice'); held.push(h); }
    for (const [u, n] of Object.entries(units)) if (n) { const of = this.#used.get(u) ?? new Map<string, number>(); this.#used.set(u, of); this.#add(of, project, n); }
    this.#add(this.#running, project, 1);
    if (model) this.#add(this.#lanes, model.key, 1);
    if (cold) this.#moving = true;
    const share = Math.max(...Object.entries(units).map(([u, n]) => n / Math.max(1, policy.units[u]!)), ...memory.map((m) => m.bytes / Math.max(1, ledger.total(ledger.store(m.device)!))), 1 / policy.all.running);
    this.#turns.set(project, (this.#turns.get(project) ?? 0) + share * (work.expectedMs ?? 1000));
    let open = true, moving = cold;
    const loaded = (): void => { if (moving) { moving = false; this.#moving = false; this.#pump(); } };
    w.on.start({ waitedMs: clock.now() - w.since, loaded, release: (how = 'ended') => {
      if (!open) return;
      open = false;
      for (const [u, n] of Object.entries(units)) if (n) this.#add(this.#used.get(u)!, project, -n);
      this.#add(this.#running, project, -1);
      if (model) this.#add(this.#lanes, model.key, -1);
      this.#ids.delete(work.id);
      if (how === 'ended') for (const h of held) h.free();
      loaded();
      this.#pump();
    } });
  }

  /** Refuses what waits without a permission by now. For whoever learns of a revocation. */
  recheck(): void { for (const w of [...this.#waiting]) { const gone = w.work.allowed?.() ?? null; if (gone) this.#refuse(w, gone); } }

  /** Refuses everything that waits. What runs ends as it would have, and gives back what it holds. */
  close(): void {
    this.#closed = true;
    this.#stopListening();
    for (const w of [...this.#waiting]) this.#refuse(w, new Refusal('UNLOADED', 'the machine takes no more work'));
  }

  /** Waits, runs `body` once, and gives everything back when that has ended, however it did. */
  run<T>(work: Work, body: (hold: Hold) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) { reject(new Refusal('CANCELLED', 'the caller cancelled before it began')); return; }
      let cancel = (): void => undefined;
      const stop = (): void => cancel(), done = (): void => signal?.removeEventListener('abort', stop);
      signal?.addEventListener('abort', stop, { once: true });
      cancel = this.enter(work, {
        refuse: (why) => { done(); reject(why); },
        start: (hold) => { done(); void (async () => body(hold))().finally(() => { hold.release(); }).then(resolve, reject); },
      });
    });
  }
}
