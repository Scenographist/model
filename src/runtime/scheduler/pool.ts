// Keeps models loaded between requests, within a memory budget. What is loaded
// belongs to one grant and so to one project; nobody else can get it. A runtime
// that failed is not started again, and no other one takes its place, until
// there is a new grant.
import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import type { MemoryHold, MemoryLedger } from '../capacity/ledger.ts';
import type { GenerateInput, GenerateResult, Gateway } from '../gateway.ts';
import { sealProfile } from '../profile.ts';
import { type RuntimeOption, type SelectInput, type Selection, selectRuntime } from './select.ts';

export interface PoolOptions {
  readonly clock: Clock;
  /** Memory for all models on one device together. */
  readonly budgetBytes: (device: string) => number;
  /** When other work uses the same memory, the account that both take it from. It counts beside `budgetBytes`. */
  readonly ledger?: MemoryLedger;
  /** Requests that may wait for one model. */
  readonly maxWaiting: number;
  /** An unused model is unloaded after this long. */
  readonly idleMs: number;
}
export interface Lease { readonly gateway: Gateway; /** Gives it back. Later calls do nothing. */ readonly release: () => Promise<void> }

interface Waiter { readonly give: (gateway: Gateway) => void; readonly refuse: (error: unknown) => void }
interface Entry {
  readonly key: string; readonly option: string; readonly device: string; readonly bytes: number; readonly hold: MemoryHold | null; readonly gateways: readonly Gateway[];
  readonly free: Gateway[]; readonly waiting: Waiter[]; readonly loaded: Promise<void>;
  /** `lost`: it did not confirm that it let go of its memory, so the memory stays counted. */
  state: 'loading' | 'ready' | 'closing' | 'lost'; used: number; cancelIdle: (() => void) | null;
}

/** Refusals that are somebody's decision, not a failure of the runtime. */
const DECIDED = /^(?:ADMISSION_|SCOPE_|PURPOSE_|LICENSE_|MACHINE_|BUDGET_|SELF_APPROVAL|KILL_SWITCH|SIGNATURE_INVALID|REAL_MODEL_DISABLED|AUTHORITY_|INSUFFICIENT_MEMORY|MEMORY_UNKNOWN)/;

export class WarmPool {
  readonly #options: PoolOptions;
  readonly #entries = new Map<string, Entry>();
  readonly #failed = new Map<string, string>();
  #turn: Promise<unknown> = Promise.resolve();
  #uses = 0;
  #closed = false;

  constructor(options: PoolOptions) { this.#options = options; }

  /** Keys of the models that can answer now. */
  warm(): ReadonlySet<string> { return new Set([...this.#entries.values()].filter((e) => e.state === 'ready').map((e) => e.key)); }
  /** Why a key may not be started again, or null. */
  failure(key: string): string | null { return this.#failed.get(key) ?? null; }
  status(): readonly { readonly option: string; readonly state: Entry['state']; readonly busy: number; readonly waiting: number; readonly bytes: number }[] {
    return [...this.#entries.values()].map((e) => ({ option: e.option, state: e.state, busy: e.gateways.length - e.free.length, waiting: e.waiting.length, bytes: e.bytes }));
  }

  /** Loaded and unused, the oldest first. */
  #idle(where: (e: Entry) => boolean): Entry[] { return [...this.#entries.values()].filter((e) => e.state === 'ready' && e.free.length === e.gateways.length && !e.waiting.length && where(e)).sort((a, b) => a.used - b.used); }
  #inStore(store: string): Entry[] { return this.#idle((e) => this.#options.ledger?.store(e.device) === store); }
  /** What unloading every unused model would give back. Without a ledger nothing is known about it. */
  idleBytes(store: string): number { return this.#inStore(store).reduce((n, e) => n + e.bytes, 0); }
  /** Unloads unused models, the oldest first, until so much is free for other work. */
  makeRoom(store: string, bytes: number): Promise<void> {
    return this.#inTurn(async () => {
      const { ledger } = this.#options;
      while (ledger && ledger.total(store) - ledger.used(store) < bytes) { const [oldest] = this.#inStore(store); if (!oldest) return; await this.#drop(oldest, new Refusal('EVICTED', 'the model was unloaded for other work')); }
    });
  }

  /** One at a time: whoever makes room must find it still there. */
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(work, work);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  async #drop(e: Entry, reason: Refusal): Promise<void> {
    if (e.state === 'closing' || e.state === 'lost') return;
    e.state = 'closing';
    e.cancelIdle?.();
    for (const w of e.waiting.splice(0)) w.refuse(reason);
    await Promise.all(e.gateways.map((g) => g.unload()));
    if (e.gateways.every((g) => g.state === 'closed')) { this.#entries.delete(e.key); e.hold?.free(); } else e.state = 'lost';
  }

  #revoked(e: Entry): Refusal | null {
    const [first] = e.gateways[0]!.info().denials;
    return first ? new Refusal(first.code, 'the permission for a loaded model is gone') : null;
  }

  /** Ends a model whose permission is gone. When only its requests are spent, the last ones that were paid for may still finish. */
  async #withdraw(e: Entry, gone: Refusal): Promise<void> {
    if (gone.code !== 'BUDGET_EXHAUSTED' || e.free.length === e.gateways.length) return this.#drop(e, gone);
    for (const w of e.waiting.splice(0)) w.refuse(gone);
  }

  async #start(option: RuntimeOption, key: string): Promise<Entry> {
    const { budgetBytes } = this.#options, bytes = option.profile.memory.limitBytes, device = option.admission.grant?.machine.device ?? 'unknown', budget = budgetBytes(device);
    const { ledger } = this.#options, store = ledger?.store(device) ?? null, scope = option.admission.grant?.scope;
    if (ledger && store === null) throw new Refusal('MEMORY_UNKNOWN', 'nobody measured the memory of this device');
    const held = (): Entry[] => [...this.#entries.values()].filter((e) => e.device === device), sum = (list: readonly Entry[]): number => list.reduce((n, e) => n + e.bytes, 0);
    const over = (gone: readonly Entry[] = []): boolean => sum(held().filter((e) => !gone.includes(e))) + bytes > budget || (ledger !== undefined && ledger.used(store!) - sum(gone) + bytes > ledger.total(store!));
    while (over()) {
      const idle = this.#idle((e) => (ledger ? ledger.store(e.device) === store : e.device === device)), [oldest] = idle;
      // Nothing is unloaded when that would not be enough.
      if (!oldest || over(idle)) throw new Refusal('MEMORY_BUDGET', 'the models in use leave no room, and none is stopped for another');
      await this.#drop(oldest, new Refusal('EVICTED', 'the model was unloaded'));
    }
    // Taken in the same turn as the last look, and before anything starts.
    const hold = ledger ? ledger.take(JSON.stringify([scope?.tenant, scope?.project]), device, bytes) : null;
    if (ledger && !hold) throw new Refusal('MEMORY_BUDGET', 'the memory was taken by other work');
    let gateways: readonly Gateway[] = [];
    try { gateways = option.open(); } catch (error) { hold?.free(); throw error; }
    // Without `shared`, one caller with a short limit would end the model of the others.
    if (gateways.length !== option.lanes || !gateways.length || !gateways.every((g) => g.shared)) { hold?.free(); throw new Refusal('PROTOCOL_ERROR', 'the option did not open its lanes for sharing'); }
    const loaded = (async () => {
      const all = await Promise.allSettled(gateways.map((g) => g.load())), bad = all.find((r) => r.status === 'rejected');
      if (bad) throw bad.reason;
    })();
    const entry: Entry = { key, option: option.id, device, bytes, hold, gateways, free: [...gateways], waiting: [], loaded, state: 'loading', used: ++this.#uses, cancelIdle: null };
    this.#entries.set(key, entry);
    try { await loaded; entry.state = 'ready'; return entry; } catch (error) {
      const code = error instanceof Refusal ? error.code : 'LOAD_FAILED';
      if (!DECIDED.test(code)) this.#failed.set(key, code);
      await this.#drop(entry, new Refusal(code, 'the model did not load'));
      throw error;
    }
  }

  async lease(option: RuntimeOption, signal?: AbortSignal): Promise<Lease> {
    const key = option.admission.cacheKey();
    // The lane is taken in the same turn, so that nobody can unload it in between.
    const { entry, lane } = await this.#inTurn(async () => {
      if (signal?.aborted) throw new Refusal('CANCELLED', 'the caller cancelled before it began');
      if (this.#closed) throw new Refusal('UNLOADED', 'the pool is closed');
      const failed = this.#failed.get(key);
      if (failed) throw new Refusal('RUNTIME_FAILED_BEFORE', `it failed with ${failed}; a new grant is needed`);
      const there = this.#entries.get(key), { profile, digest } = sealProfile(option.profile);
      // Whoever loaded it asked for themselves. This caller's own papers and authority count too.
      const own = option.admission.denials(profile, digest)[0];
      if (!there && own) throw new Refusal(own.code, own.reason);
      if (!there) return this.#take(await this.#start(option, key), signal);
      if (there.state !== 'ready') throw new Refusal('RUNTIME_UNAVAILABLE', 'the model is being unloaded, or did not let go');
      const gone = this.#revoked(there);
      if (gone) { await this.#withdraw(there, gone); throw gone; }
      if (own) throw new Refusal(own.code, own.reason);
      return this.#take(there, signal);
    });
    const gateway = await lane;
    let done = false;
    return { gateway, release: async () => { if (done) return; done = true; await this.#giveBack(entry, gateway); } };
  }

  #take(entry: Entry, signal?: AbortSignal): { entry: Entry; lane: Promise<Gateway> } {
    entry.cancelIdle?.();
    entry.cancelIdle = null;
    entry.used = ++this.#uses;
    const free = entry.free.shift();
    return { entry, lane: free ? Promise.resolve(free) : this.#wait(entry, signal) };
  }

  #wait(entry: Entry, signal?: AbortSignal): Promise<Gateway> {
    if (entry.waiting.length >= this.#options.maxWaiting) throw new Refusal('QUEUE_FULL', `${entry.waiting.length} requests are waiting already`);
    return new Promise<Gateway>((resolve, reject) => {
      const stop = (): void => { const i = entry.waiting.indexOf(waiter); if (i >= 0) entry.waiting.splice(i, 1); reject(new Refusal('CANCELLED', 'the caller cancelled while waiting')); };
      const end = (): void => signal?.removeEventListener('abort', stop);
      const waiter: Waiter = { give: (g) => { end(); resolve(g); }, refuse: (e) => { end(); reject(e as Error); } };
      if (signal?.aborted) { stop(); return; }
      signal?.addEventListener('abort', stop, { once: true });
      entry.waiting.push(waiter);
    });
  }

  async #giveBack(e: Entry, gateway: Gateway): Promise<void> {
    if (e.state !== 'ready') return;
    const gone = this.#revoked(e);
    // The last one to come back ends the model. Nobody gets this lane again.
    if (gone) { e.free.push(gateway); await this.#withdraw(e, gone); return; }
    if (gateway.state !== 'ready') {
      // One broken lane means one broken process.
      this.#failed.set(e.key, 'RUNTIME_LOST');
      await this.#drop(e, new Refusal('RUNTIME_LOST', 'the runtime failed during another request'));
      return;
    }
    const next = e.waiting.shift();
    if (next) { next.give(gateway); return; }
    e.free.push(gateway);
    if (e.free.length === e.gateways.length) e.cancelIdle = this.#options.clock.after(this.#options.idleMs, () => { if (e.free.length === e.gateways.length) void this.#inTurn(() => (e.free.length === e.gateways.length ? this.#drop(e, new Refusal('EVICTED', 'the model was unused')) : Promise.resolve())); });
  }

  /** Unloads everything whose permission is gone. For whoever learns of a revocation. */
  recheck(): Promise<void> {
    return this.#inTurn(async () => { for (const e of [...this.#entries.values()]) { if (e.state !== 'ready') continue; const gone = this.#revoked(e); if (gone) await this.#withdraw(e, gone); } });
  }

  close(): Promise<void> {
    this.#closed = true;
    return this.#inTurn(async () => { await Promise.all([...this.#entries.values()].map((e) => this.#drop(e, new Refusal('UNLOADED', 'the pool is closing')))); });
  }
}

export interface Served { readonly selection: Selection; /** Null when nothing was selected or it could not be started. */ readonly result: GenerateResult | null; readonly refusal: string | null }

/** Chooses, runs once and reports. It does not try again, and does not try another runtime. */
export async function serve(pool: WarmPool, input: Omit<SelectInput, 'warm'>, request: GenerateInput): Promise<Served> {
  const selection = selectRuntime({ ...input, warm: pool.warm() });
  if (selection.outcome === 'abstain') return { selection, result: null, refusal: selection.reason };
  try {
    const lease = await pool.lease(input.options.find((o) => o.id === selection.option)!, request.signal);
    try { return { selection, result: await lease.gateway.generate(request), refusal: null }; } finally { await lease.release(); }
  } catch (error) { if (error instanceof Refusal) return { selection, result: null, refusal: error.code }; throw error; }
}
