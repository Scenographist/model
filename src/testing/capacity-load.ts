// A machine that does not exist, under a mixed load, in virtual time (#332). The gateways, the pool and the governor
// are the real ones. The work only sleeps. The machine keeps its own books of memory and starts, and compares them with
// nothing: it says what really ran at once, also when nobody governs it.
import { NativeAdmission } from '../admission/native-grant.ts';
import { summarize, type Summary } from '../bench/hardware/receipt.ts';
import { available, unavailable, type Observed } from '../bench/hardware/observation.ts';
import { type Clock, FIXTURE_EPOCH } from '../core/clock.ts';
import { digestJson } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';
import { registerSyntheticBackend, type StreamEvent } from '../runtime/backend.ts';
import { jobDemand, modelRoom, requestDemand, type WorkClass } from '../runtime/capacity/demand.ts';
import { CapacityGovernor, type Limits, type Receipt } from '../runtime/capacity/governor.ts';
import { generateWithin, jobWithin } from '../runtime/capacity/within.ts';
import { Gateway } from '../runtime/gateway.ts';
import { sealProfile } from '../runtime/profile.ts';
import { WarmPool } from '../runtime/scheduler/pool.ts';
import type { RuntimeOption } from '../runtime/scheduler/select.ts';
import { fixtureProfile } from './fixture-backend.ts';
import { MACHINE, nativeGrant, syntheticAuthority } from './synthetic-authority.ts';

interface Work { readonly share: number; readonly class: WorkClass; readonly deadlineMs: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly bytes?: Readonly<Record<string, number>>; readonly cpus?: number; readonly ms?: number }
export interface Mix {
  readonly schema: 'sceno.model.capacity-mix/v1'; readonly seed: number; readonly machine: { readonly bytes: Readonly<Record<string, number>>; readonly reserve: number; readonly cpus: number };
  readonly limits: Omit<Limits, 'bytes' | 'cpus'>; readonly projects: readonly string[]; readonly work: Readonly<Record<string, Work>>;
  readonly model: { readonly weightsBytes: number; readonly kvBytesPerToken: number; readonly workspaceBytes: number; readonly limitBytes: number; readonly contextTokens: number; readonly lanes: number; readonly loadMs: number; readonly inputTokensPerSecond: number; readonly outputTokensPerSecond: number; readonly slowdownPerNeighbour: number };
  /** Work takes up to this share longer or shorter than expected. */
  readonly spread: number; readonly cancelled: number; readonly malformed: number; readonly requests: number;
  readonly concurrency: readonly number[]; readonly arrivalsPerMinute: readonly number[];
  readonly targets: { readonly refusedAtMost: number; readonly lateAtMost: number; readonly shortQuestionFirstTextP95Ms: number };
}
/** `clients` ask again as soon as they have an answer. `perMinute` comes however busy it is. */
export type Load = { readonly clients: number } | { readonly perMinute: number };

/** Goes to the next timer when nothing else is left to do. */
class VirtualClock implements Clock {
  #now = FIXTURE_EPOCH; #seq = 0; #timers: { due: number; seq: number; fn: () => void }[] = [];
  now(): number { return this.#now; }
  after(ms: number, fn: () => void): () => void {
    const t = { due: this.#now + ms, seq: this.#seq++, fn };
    this.#timers.push(t);
    return () => { this.#timers = this.#timers.filter((o) => o !== t); };
  }
  step(): boolean {
    const t = this.#timers.reduce<{ due: number; seq: number; fn: () => void } | null>((a, b) => (!a || b.due < a.due || (b.due === a.due && b.seq < a.seq) ? b : a), null);
    if (!t) return false;
    this.#timers = this.#timers.filter((o) => o !== t);
    this.#now = t.due; t.fn();
    return true;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason as Error); return; }
      const stop = (): void => { cancel(); reject(signal!.reason as Error); }, cancel = this.after(ms, () => { signal?.removeEventListener('abort', stop); resolve(); });
      signal?.addEventListener('abort', stop, { once: true });
    });
  }
}

export interface Row {
  readonly work: string; readonly asked: number; readonly done: number; readonly late: number; readonly refused: Readonly<Record<string, number>>; readonly failed: Readonly<Record<string, number>>;
  readonly waitedMs: Tail; readonly firstTextMs: Tail; readonly wallMs: Tail; readonly outputTokensPerSecond: Tail;
}
type Tail = Pick<Summary, 'samples' | 'p50' | 'p95' | 'max'> & { readonly p99: Observed };
export interface LoadResult {
  readonly load: Load; readonly governed: boolean; readonly rows: readonly Row[]; readonly minutes: number; readonly donePerMinute: number;
  readonly refusedShare: number; readonly lateShare: number;
  /** From the books of the machine. `overcommitted`: how often something started without the memory for it. */
  readonly machine: { readonly peakBytes: Readonly<Record<string, number>>; readonly peakCpus: number; readonly mostAtOnce: number; readonly modelLoads: number; readonly overcommitted: number; readonly startedTwice: number; readonly foreignScope: number; readonly ranAfterRefusal: number; readonly leftOver: number };
  /** Longest wait of any project over the longest of the one that waited least. */
  readonly unevenness: Observed;
  /** Seconds of a lane, and gigabytes of the device times seconds, for one answer that passed its schema. Also what failed is paid for. */
  readonly perAnswer: { readonly laneSeconds: Observed; readonly deviceGigabyteSeconds: Observed };
  readonly receipts: number;
}

const MIN_P99 = 100, GPU = 'cuda:0';
function tail(values: readonly number[]): Tail {
  const { samples, p50, p95, max } = summarize(values.map((v) => available(Math.round(v * 10) / 10))), s = [...values].sort((a, b) => a - b);
  return { samples, p50, p95, max, p99: s.length >= MIN_P99 ? available(Math.round(s[Math.ceil(0.99 * s.length) - 1]! * 10) / 10) : unavailable(`${s.length} samples; a 99th percentile needs ${MIN_P99}`) };
}

export async function runLoad(mix: Mix, load: Load, { governed = true, requests = mix.requests }: { governed?: boolean; requests?: number } = {}): Promise<LoadResult> {
  const clock = new VirtualClock(), { machine, model } = mix;
  let x = mix.seed >>> 0 || 1;
  const random = (): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };

  // The machine itself. Nothing in here asks the governor or the pool.
  const used = new Map<string, number>(), peak = new Map<string, number>(), starts = new Map<string, number>();
  let atOnce = 0, mostAtOnce = 0, overcommitted = 0, foreignScope = 0, modelLoads = 0, laneMs = 0, deviceByteMs = 0, generating = 0;
  const take = (what: Readonly<Record<string, number>>): (() => void) => {
    const from = clock.now();
    let over = false;
    for (const [k, n] of Object.entries(what)) { const v = (used.get(k) ?? 0) + n; used.set(k, v); peak.set(k, Math.max(peak.get(k) ?? 0, v)); over ||= v > (k === 'cpus' ? machine.cpus : machine.bytes[k] ?? 0); }
    if (over) overcommitted++;
    return () => { for (const [k, n] of Object.entries(what)) { used.set(k, used.get(k)! - n); if (k === GPU) deviceByteMs += n * (clock.now() - from); } };
  };
  const began = (id: string): void => { starts.set(id, (starts.get(id) ?? 0) + 1); atOnce++; mostAtOnce = Math.max(mostAtOnce, atOnce); };

  const options = new Map(mix.projects.map((project) => {
    const { profile } = sealProfile({ ...fixtureProfile(), endpoint: `inproc:${project}`, memory: { requiredBytes: model.limitBytes, limitBytes: model.limitBytes }, limits: { maxOutputTokens: 1024, maxWallMs: 600_000, maxResponseBytes: 65_536, loadMs: 600_000, unloadMs: 1000 }, identity: { ...fixtureProfile().identity, contextTokens: model.contextTokens } });
    const authority = syntheticAuthority(), scope = { tenant: 'synthetic-tenant', project }, first = nativeGrant(profile, { scope, machine: { ...MACHINE, device: GPU } });
    const admission = new NativeAdmission({ signed: authority.issue({ ...first, budgets: { ...first.budgets, requests: 1_000_000 }, expiresAt: FIXTURE_EPOCH + 86_400_000 * 30 }), authority, scope, purpose: 'evaluation', machine: { ...MACHINE, device: GPU }, clock });
    const open = (): readonly Gateway[] => {
      // The lanes share one process, which holds its memory once.
      let users = 0, give: (() => void) | null = null, loaded: Promise<void> | null = null;
      return Array.from({ length: model.lanes }, () => {
        let on = false;
        const backend = registerSyntheticBackend({
          info: () => ({ name: profile.runtime.name, version: profile.runtime.version, endpoint: profile.endpoint }),
          load: async (p: typeof profile) => { on = true; if (users++ === 0) { modelLoads++; give = take({ [GPU]: model.limitBytes }); loaded = clock.sleep(model.loadMs); } await loaded; return p.identity; },
          countTokens: async (text: string) => Number(/in=(\d+)/.exec(text)![1]),
          async *generate(request: { prompt: string }, signal: AbortSignal): AsyncGenerator<StreamEvent> {
            const [, id, whose, input, output, factor, bad] = /^id=(\S+) for=(\S+) in=(\d+) out=(\d+) f=(\S+) bad=(\d)$/.exec(request.prompt)!, tokens = Number(output), from = clock.now();
            if (whose !== project) foreignScope++;
            began(id!); generating++;
            try {
              const slow = Number(factor) * (1 + model.slowdownPerNeighbour * (generating - 1));
              await clock.sleep((Number(input) * 1000 * slow) / model.inputTokensPerSecond, signal);
              yield { type: 'text', text: bad === '1' ? '{"ok":' : '{"ok":true' };
              await clock.sleep((tokens * 1000 * slow) / model.outputTokensPerSecond, signal);
              yield { type: 'text', text: bad === '1' ? '"' : '}' };
              yield { type: 'end', stopReason: 'stop', usage: { inputTokens: Number(input), outputTokens: tokens } };
            } finally { generating--; atOnce--; laneMs += clock.now() - from; }
          },
          unload: async () => { if (on && --users === 0) give?.(); on = false; return { released: true }; },
        });
        return new Gateway({ profile, shared: true, backend, grant: admission, epoch: () => 1, deviceBytes: machine.bytes[GPU]!, clock });
      });
    };
    const option: RuntimeOption = { id: project, candidate: project, build: project, runtime: 'fixture-runtime', platform: 'cuda', profile, admission, lanes: model.lanes, structured: 'checked', open };
    return [project, { option, room: modelRoom(admission.cacheKey(), GPU, profile, model, model.lanes) }] as const;
  }));

  const bytes = Object.fromEntries(Object.entries(machine.bytes).map(([k, n]) => [k, Math.floor(n * (1 - machine.reserve))]));
  const receipts: Receipt[] = [], refusedIds = new Set<string>();
  // Without a governor there are only the limits that each part had until now: a line for each model, and none for jobs.
  const governor = new CapacityGovernor({ limits: { ...mix.limits, bytes, cpus: machine.cpus }, clock, log: (r) => receipts.push(r) });
  const pool = new WarmPool({ clock, budgetBytes: (d) => bytes[d] ?? 0, maxWaiting: governed ? 0 : mix.limits.waitingPerProject, idleMs: 600_000 });

  interface Seen { readonly name: string; readonly project: string; readonly code: string; readonly ran: boolean; readonly late: boolean; readonly waited: number | null; readonly first: number | null; readonly wall: number; readonly rate: number | null }
  const seen: Seen[] = [], names = Object.keys(mix.work), shares = names.reduce((n, k) => n + mix.work[k]!.share, 0);
  let next = 0;
  async function one(): Promise<void> {
    const id = `r${next++}`;
    let pick = random() * shares;
    const name = names.find((k) => (pick -= mix.work[k]!.share) < 0) ?? names[0]!, w = mix.work[name]!, project = mix.projects[Math.floor(random() * mix.projects.length)]!, factor = 1 + (random() * 2 - 1) * mix.spread, cancels = random() < mix.cancelled, bad = random() < mix.malformed;
    const from = clock.now(), deadline = from + w.deadlineMs, { option, room } = options.get(project)!, stop = new AbortController(), signal = stop.signal, scope = { tenant: 'synthetic-tenant', project };
    const uncancel = cancels ? clock.after(random() * w.deadlineMs * 0.5, () => stop.abort()) : () => {};
    let first: number | null = null, code = 'OK', began_ = null as number | null;
    try {
      if (w.inputTokens !== undefined) {
        const expected = ((w.inputTokens * 1000) / model.inputTokensPerSecond + (w.outputTokens! * 1000) / model.outputTokensPerSecond) + (pool.warm().has(room.key) ? 0 : model.loadMs);
        const input = { prompt: `id=${id} for=${project} in=${w.inputTokens} out=${w.outputTokens} f=${factor.toFixed(3)} bad=${bad ? 1 : 0}`, output: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } } } as const, maxInputTokens: w.inputTokens, maxOutputTokens: w.outputTokens!, signal, onFirstText: () => { first = clock.now() - from; } };
        if (governed) {
          const result = await generateWithin(governor, pool, option, room, { id, scope, work: w.class, expectedMs: expected, deadline, signal }, input);
          code = result.ok ? 'OK' : result.code;
        } else {
          requestDemand(room, w.inputTokens, w.outputTokens!);
          const lease = await pool.lease(option, signal);
          try { const result = await lease.gateway.generate(input); code = result.ok ? 'OK' : result.code; } finally { await lease.release(); }
        }
      } else {
        const demand = jobDemand(w.bytes!, w.cpus!), run = async (s: AbortSignal) => {
          began(id); began_ = clock.now();
          const give = take({ ...w.bytes, cpus: w.cpus! });
          try { await clock.sleep(w.ms! * factor, s); return { released: true, value: null } as const; } catch (error) { return { released: true, error: error as Error }; } finally { give(); atOnce--; }
        };
        if (governed) await jobWithin(governor, pool, { id, scope, work: w.class, demand, expectedMs: w.ms!, deadline, denied: () => null, signal }, run, (ms, fn) => clock.after(ms, fn));
        else { const end = await run(signal); if ('error' in end) throw end.error; }
      }
    } catch (error) { code = error instanceof Refusal ? error.code : signal.aborted ? 'CANCELLED' : (error as Error).name === 'TimeoutError' ? 'WALL_BUDGET_EXCEEDED' : 'UNEXPECTED'; if (code === 'UNEXPECTED') throw error; }
    uncancel();
    const ran = starts.has(id), wall = clock.now() - from;
    if (!ran) refusedIds.add(id);
    const waited = governed ? receipts.findLast((r) => r.id === id)?.waitedMs ?? null : began_ === null ? null : began_ - from;
    seen.push({ name, project, code, ran, late: code === 'OK' && clock.now() > deadline, waited, first, wall, rate: code === 'OK' && first !== null && wall > first ? (w.outputTokens! * 1000) / (wall - first) : null });
  }

  let finished = false;
  const all = 'clients' in load
    ? Promise.all(Array.from({ length: load.clients }, async () => { while (next < requests) { const before = clock.now(); await one(); if (clock.now() === before) await clock.sleep(1000); } }))
    : (async () => { const open: Promise<void>[] = []; while (next < requests) { open.push(one()); await clock.sleep((-Math.log(1 - random()) * 60_000) / load.perMinute); } await Promise.all(open); })();
  const end = all.finally(() => { finished = true; });
  end.catch(() => {});
  // Whatever can go on without time goes on first. One turn of the loop runs all of it.
  while (!finished) { await new Promise((r) => setImmediate(r)); if (!finished && !clock.step()) { await new Promise((r) => setImmediate(r)); if (!finished && !clock.step()) throw new Error('the load hangs'); } }
  await end;
  const minutes = (clock.now() - FIXTURE_EPOCH) / 60_000;
  await pool.close();
  const leftOver = [...used.values()].filter((n) => n !== 0).length + governor.status().running + governor.status().waiting;

  const count = (list: readonly Seen[]): Record<string, number> => Object.fromEntries([...new Set(list.map((s) => s.code))].sort().map((c) => [c, list.filter((s) => s.code === c).length]));
  const rows = names.map((work): Row => {
    const mine = seen.filter((s) => s.name === work), done = mine.filter((s) => s.code === 'OK'), numbers = (f: (s: Seen) => number | null, of = done): Tail => tail(of.map(f).filter((n): n is number => n !== null));
    return { work, asked: mine.length, done: done.length, late: done.filter((s) => s.late).length, refused: count(mine.filter((s) => !s.ran)), failed: count(mine.filter((s) => s.ran && s.code !== 'OK')), waitedMs: numbers((s) => s.waited, mine.filter((s) => s.ran)), firstTextMs: numbers((s) => s.first), wallMs: numbers((s) => s.wall), outputTokensPerSecond: numbers((s) => s.rate) };
  });
  const answers = seen.filter((s) => s.code === 'OK' && mix.work[s.name]!.inputTokens !== undefined).length, done = seen.filter((s) => s.code === 'OK').length, waits = mix.projects.map((p) => Math.max(0, ...seen.filter((s) => s.project === p && s.ran).map((s) => s.waited ?? 0)));
  const round = (n: number, by = 100): number => Math.round(n * by) / by, refused = seen.filter((s) => !s.ran && s.code !== 'CANCELLED').length;
  return {
    load, governed, rows, minutes: round(minutes), donePerMinute: round(done / minutes), refusedShare: round(refused / seen.length, 1e4), lateShare: round(seen.filter((s) => s.late || s.code === 'WALL_BUDGET_EXCEEDED').length / seen.length, 1e4),
    machine: { peakBytes: Object.fromEntries([...peak].filter(([k]) => k !== 'cpus').sort()), peakCpus: peak.get('cpus') ?? 0, mostAtOnce, modelLoads, overcommitted, startedTwice: [...starts.values()].filter((n) => n > 1).length, foreignScope, ranAfterRefusal: [...refusedIds].filter((id) => starts.has(id)).length, leftOver },
    unevenness: Math.min(...waits) > 0 ? available(round(Math.max(...waits) / Math.min(...waits))) : unavailable('one project never waited'),
    perAnswer: { laneSeconds: answers ? available(round(laneMs / 1000 / answers)) : unavailable('no answer passed'), deviceGigabyteSeconds: answers ? available(round(deviceByteMs / 1e12 / answers)) : unavailable('no answer passed') },
    receipts: receipts.length,
  };
}

/** What the targets of the mix say about each rate, and the last one before the first that misses. */
export function envelope(mix: Mix, results: readonly LoadResult[]): { readonly rates: readonly { readonly perMinute: number; readonly misses: readonly string[] }[]; readonly safePerMinute: number | null; readonly saturatedAtPerMinute: number | null } {
  const rates = results.flatMap((r) => ('perMinute' in r.load ? [{ r, perMinute: r.load.perMinute }] : [])).sort((a, b) => a.perMinute - b.perMinute).map(({ r, perMinute }) => {
    const first = r.rows.find((row) => row.work === 'short question')?.firstTextMs.p95, misses: string[] = [];
    if (r.refusedShare > mix.targets.refusedAtMost) misses.push('refused');
    if (r.lateShare > mix.targets.lateAtMost) misses.push('late');
    if (first?.state !== 'available') misses.push('first text not measured'); else if (first.value > mix.targets.shortQuestionFirstTextP95Ms) misses.push('first text');
    return { perMinute, misses };
  });
  const bad = rates.findIndex((r) => r.misses.length);
  return { rates, safePerMinute: (bad < 0 ? rates.at(-1) : rates[bad - 1])?.perMinute ?? null, saturatedAtPerMinute: bad < 0 ? null : rates[bad]!.perMinute };
}
export const mixDigest = (mix: Mix): string => digestJson(mix);
