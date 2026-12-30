// A made-up day of mixed work, in virtual time, through the real gate and the
// real memory account. Only how long things take is assumed, and the plan says
// by what. So the order, the waits and the refusals are those of the code, and
// the speeds are nobody's measurement.
import { kvCacheBytes } from '../../bench/hardware/memory.ts';
import { available, type Observed, unavailable } from '../../bench/hardware/observation.ts';
import { digestJson } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { ManualClock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import { CapacityGate, LEVELS, projectKey, type Demand, type Models, type Policy, type QueueExperiment } from './gate.ts';
import { MemoryLedger, type MemoryHold } from './ledger.ts';

export const PLAN_SCHEMA = 'sceno.model.capacity-plan/v1', RECEIPT_SCHEMA = 'sceno.model.capacity-receipt/v1';
const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const count = { type: 'integer', minimum: 0 }, some = { type: 'integer', minimum: 1 }, rate = { type: 'number', minimum: 0 }, text = { type: 'string', minLength: 1, maxLength: 400 };
const job = closed({ perMinute: rate, ms: some, cores: count, bytes: count, deadlineMs: some, level: { enum: [...LEVELS] } });
const PLAN = closed({
  schema: { const: PLAN_SCHEMA }, about: text, evidence: { const: 'simulated' }, seed: count, minutes: some, drainMinutes: some, projects: { type: 'integer', minimum: 1, maximum: 64 }, busyProjectShare: { type: 'number', minimum: 0, maximum: 1 },
  contexts: { type: 'array', minItems: 1, maxItems: 8, items: some }, concurrency: { type: 'array', minItems: 1, maxItems: 8, items: some }, load: { type: 'array', minItems: 1, maxItems: 12, items: rate },
  machine: closed({ cores: some, hostBytes: some, deviceBytes: count, reserveShare: { type: 'number', minimum: 0, maximum: 0.9 }, acceleratorPlaces: some }),
  model: closed({ weightsBytes: some, kvBytesPerToken: some, workspaceBytes: count, loadMs: some, readTokensPerSecond: some, writeTokensPerSecond: some, slowdownPerLane: { type: 'number', minimum: 0, maximum: 4 }, hostBytesPerRequest: count }),
  text: closed({ interactive: closed({ perMinute: rate, contextShare: rate, outputTokens: some, deadlineMs: some }), engineering: closed({ perMinute: rate, contextShare: rate, outputTokens: some, deadlineMs: some }) }),
  jobs: closed({ embedding: job, geometry: job, render: job }), cancelShare: { type: 'number', minimum: 0, maximum: 1 },
  policy: closed({ running: some, waiting: count, projectRunning: some, projectWaiting: count, projectShare: { type: 'number', minimum: 0, maximum: 1 }, agingMs: count }),
  /** Fixed before anything runs. They judge the simulation, and no machine. */
  limits: closed({ firstTextP95Ms: some, refusedShare: { type: 'number', minimum: 0, maximum: 1 }, longestWaitMs: some }),
});
interface Job { readonly perMinute: number; readonly ms: number; readonly cores: number; readonly bytes: number; readonly deadlineMs: number; readonly level: (typeof LEVELS)[number] }
interface Ask { readonly perMinute: number; readonly contextShare: number; readonly outputTokens: number; readonly deadlineMs: number }
export interface CapacityPlan {
  readonly schema: string; readonly evidence: 'simulated'; readonly seed: number; readonly minutes: number; readonly drainMinutes: number; readonly projects: number; readonly busyProjectShare: number;
  readonly contexts: readonly number[]; readonly concurrency: readonly number[]; readonly load: readonly number[];
  readonly machine: { readonly cores: number; readonly hostBytes: number; /** 0: the accelerator uses the memory of the host. */ readonly deviceBytes: number; readonly reserveShare: number; readonly acceleratorPlaces: number };
  readonly model: { readonly weightsBytes: number; readonly kvBytesPerToken: number; readonly workspaceBytes: number; readonly loadMs: number; readonly readTokensPerSecond: number; readonly writeTokensPerSecond: number; readonly slowdownPerLane: number; readonly hostBytesPerRequest: number };
  readonly text: { readonly interactive: Ask; readonly engineering: Ask }; readonly jobs: { readonly embedding: Job; readonly geometry: Job; readonly render: Job }; readonly cancelShare: number;
  readonly policy: { readonly running: number; readonly waiting: number; readonly projectRunning: number; readonly projectWaiting: number; readonly projectShare: number; readonly agingMs: number };
  readonly limits: { readonly firstTextP95Ms: number; readonly refusedShare: number; readonly longestWaitMs: number };
}
export function readCapacityPlan(value: unknown): CapacityPlan {
  const problem = validate(PLAN, value).errors[0];
  if (problem) throw new Refusal('PLAN_INVALID', `${problem.path}: ${problem.message}`);
  return value as CapacityPlan;
}

/** Of how many samples a percentile may be given. */
const NEEDED = { p50: 1, p95: 20, p99: 100 } as const;
export interface Spread { readonly samples: number; readonly p50: Observed; readonly p95: Observed; readonly p99: Observed; readonly max: Observed }
export function spread(values: readonly number[]): Spread {
  const s = [...values].sort((a, b) => a - b), at = (p: number, min: number): Observed => (s.length >= min ? available(s[Math.max(0, Math.ceil(p * s.length) - 1)]!) : unavailable(`${s.length} samples, and ${min} are needed`));
  return { samples: s.length, p50: at(0.5, NEEDED.p50), p95: at(0.95, NEEDED.p95), p99: at(0.99, NEEDED.p99), max: at(1, 1) };
}
/** Jain's index: 1 when all got the same share of what they asked for, 1/n when one got everything. */
export const fairness = (shares: readonly number[]): Observed => { const sum = shares.reduce((a, b) => a + b, 0), squares = shares.reduce((a, b) => a + b * b, 0); return squares > 0 ? available((sum * sum) / (shares.length * squares)) : unavailable('nobody got anything'); };

export type Kind = 'interactive' | 'engineering' | 'embedding' | 'geometry' | 'render';
export interface Item { readonly at: number; readonly id: string; readonly kind: Kind; readonly project: string; readonly prompt: number; readonly output: number; readonly job: Job; readonly cancelAfter: number | null }
export interface Trial {
  readonly id: string; readonly tenant: string; readonly kind: Kind; readonly outcome: 'completed' | 'cancelled' | 'refused';
  readonly reason: string | null; readonly queueMs: number | null; readonly loadMs: number | null;
  readonly prefillMs: number | null; readonly executionMs: number | null; readonly firstTextMs: number | null;
  readonly reservedHighWaterBytes: number;
}
export interface Contention {
  readonly items: readonly Item[];
  readonly experiment?: QueueExperiment;
  readonly rateAt: (at: number) => number;
  readonly repeatedPrefix: ReadonlySet<string>;
  readonly revocations: readonly { readonly tenant: string; readonly at: number }[];
  readonly observe: (trial: Trial) => void;
}
export interface Cell {
  readonly contextTokens: number; readonly concurrency: number; readonly load: number; readonly state: 'simulated' | 'refused'; readonly reason: string | null; readonly withinLimits: boolean | null;
  readonly offered: number; readonly completed: number; readonly cancelled: number; readonly refused: Readonly<Record<string, number>>; readonly refusedShare: number;
  readonly completedPerMinute: number; readonly outputTokensPerSecond: number;
  readonly waitMs: Readonly<Record<Kind, Spread>>; readonly firstTextMs: Spread; readonly peakBytes: Readonly<Record<string, number>>; readonly usableBytes: Readonly<Record<string, number>>;
  readonly modelLoads: number; readonly fairness: Observed; readonly doubleStarts: number; readonly heldAfterwards: number;
}

function random(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }

/** Who asks for what, and when. The same plan always gives the same list. */
export function arrivals(plan: CapacityPlan, contextTokens: number, load: number): Item[] {
  const out: Item[] = [], kinds: readonly [Kind, Ask | null, Job][] = [
    ['interactive', plan.text.interactive, { perMinute: plan.text.interactive.perMinute, ms: 0, cores: 1, bytes: plan.model.hostBytesPerRequest, deadlineMs: plan.text.interactive.deadlineMs, level: 'interactive' }],
    ['engineering', plan.text.engineering, { perMinute: plan.text.engineering.perMinute, ms: 0, cores: 1, bytes: plan.model.hostBytesPerRequest, deadlineMs: plan.text.engineering.deadlineMs, level: 'engineering' }],
    ['embedding', null, plan.jobs.embedding], ['geometry', null, plan.jobs.geometry], ['render', null, plan.jobs.render],
  ];
  kinds.forEach(([kind, ask, job], k) => {
    const next = random(plan.seed * 31 + k), every = 60_000 / (job.perMinute * load);
    for (let at = -Math.log(1 - next()) * every; job.perMinute * load > 0 && at < plan.minutes * 60_000; at += -Math.log(1 - next()) * every) {
      const busy = next() < plan.busyProjectShare, project = `project-${busy ? 0 : Math.floor(next() * plan.projects)}`, size = 0.5 + next(), leave = next();
      const output = ask ? ask.outputTokens : 0, prompt = ask ? Math.max(1, Math.min(contextTokens - output, Math.round(contextTokens * ask.contextShare * size))) : 0;
      out.push({ at: Math.round(at), id: `${kind}-${out.length}`, kind, project, prompt, output, job: { ...job, ms: Math.max(1, Math.round(job.ms * size)) }, cancelAfter: leave < plan.cancelShare ? Math.round(leave / plan.cancelShare * 5000) : null });
    }
  });
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** Memory of the model with so many lanes, each with a whole context. */
export const modelBytes = (plan: CapacityPlan, contextTokens: number, lanes: number): number =>
  plan.model.weightsBytes + kvCacheBytes({ kind: 'declared', bytesPerToken: plan.model.kvBytesPerToken, fixedBytesPerSequence: 0 }, contextTokens, lanes) + plan.model.workspaceBytes;

export function simulate(plan: CapacityPlan, contextTokens: number, concurrency: number, load: number, contention?: Contention): Cell {
  const { machine, model, policy: p } = plan, usable = (n: number): number => Math.floor(n * (1 - machine.reserveShare)), clock = new ManualClock(0);
  const unified = machine.deviceBytes === 0, stores: Record<string, number> = unified ? { shared: usable(machine.hostBytes) } : { host: usable(machine.hostBytes), device: usable(machine.deviceBytes) };
  const ledger = new MemoryLedger({ stores, storeOf: unified ? { cpu: 'shared', accelerator: 'shared' } : { cpu: 'host', accelerator: 'device' } }), bytes = modelBytes(plan, contextTokens, concurrency);
  // What the pool does, in short: each project has a model of its own, whoever is unused longest goes first, and nothing in use is stopped.
  const house = new Map<string, { readonly hold: MemoryHold; ready: boolean; users: number; used: number }>(), idle = (): [string, MemoryHold][] => [...house].filter(([, m]) => m.ready && !m.users).sort(([, a], [, b]) => a.used - b.used).map(([k, m]) => [k, m.hold]);
  const home = ledger.store('accelerator')!, room = (n: number): void => { for (const [k, hold] of idle()) { if (ledger.total(home) - ledger.used(home) >= n) return; house.delete(k); hold.free(); } };
  let loads = 0, uses = 0;
  const policy: Policy = { units: { cores: machine.cores, accelerator: machine.acceleratorPlaces * concurrency }, all: { running: p.running, waiting: p.waiting }, project: { running: p.projectRunning, waiting: p.projectWaiting, share: p.projectShare }, agingMs: p.agingMs };
  const models: Models = { isWarm: (k) => house.get(k)?.ready ?? false, idleBytes: (store) => (store === home ? idle().reduce((n, [, h]) => n + h.bytes, 0) : 0), makeRoom: (_store, n, done) => { room(n); done(); } };
  const items = contention?.items ?? arrivals(plan, contextTokens, load), waits: Record<Kind, number[]> = { interactive: [], engineering: [], embedding: [], geometry: [], render: [] }, firstText: number[] = [], refused: Record<string, number> = {}, starts = new Map<string, number>(), asked = new Map<string, number>(), got = new Map<string, number>();
  let completed = 0, cancelled = 0, tokens = 0, writing = 0;
  const none = { offered: items.length, completed, cancelled, completedPerMinute: 0, outputTokensPerSecond: 0, waitMs: { interactive: spread([]), engineering: spread([]), embedding: spread([]), geometry: spread([]), render: spread([]) }, firstTextMs: spread([]), usableBytes: stores, fairness: unavailable('nothing ran'), doubleStarts: 0, heldAfterwards: 0 };
  // No text could ever be answered, so the rest would say nothing about this size.
  if (bytes > ledger.total(home) * p.projectShare) return { contextTokens, concurrency, load, state: 'refused', reason: 'a model with so many whole contexts is larger than one project may have', withinLimits: null, ...none, modelLoads: 0, refused: {}, refusedShare: 1, peakBytes: { needed: bytes } };
  const gate = new CapacityGate({ clock, policy, ledger, models, ...(contention?.experiment ? { experiment: contention.experiment } : {}) }), sum = (r: Record<string, number>): number => Object.values(r).reduce((a, b) => a + b, 0);
  const revoked = new Set<string>();
  for (const change of contention?.revocations ?? []) clock.after(change.at, () => { revoked.add(change.tenant); gate.recheck(); });
  for (const it of items) clock.after(it.at, () => {
    const { job, kind } = it, isText = it.output > 0, demand: Demand = { units: { cores: job.cores, ...(isText || kind === 'embedding' ? { accelerator: 1 } : {}) }, memory: [{ device: 'cpu', bytes: job.bytes }], model: isText ? { key: it.project, device: 'accelerator', bytes, lanes: concurrency } : null };
    const scope = contention ? { tenant: it.project, project: 'fixture-desk' } : { tenant: 'fixture', project: it.project };
    const allowed = (): Refusal | null => revoked.has(it.project) ? new Refusal('ADMISSION_REVOKED', 'the synthetic permission ended') : null;
    let active = false, leftEarly = false;
    let queueMs: number | null = null, loadMs: number | null = null, prefillMs: number | null = null, executionMs: number | null = null, firstTextMs: number | null = null, reservedHighWaterBytes = 0;
    const note = (outcome: Trial['outcome'], reason: string | null): void =>
      contention?.observe({ id: it.id, tenant: it.project, kind, outcome, reason, queueMs, loadMs, prefillMs, executionMs, firstTextMs, reservedHighWaterBytes });
    const refusedAs = (code: string): void => { refused[code] = (refused[code] ?? 0) + 1; note('refused', code); };
    // The fastest that it can be: alone.
    const alone = isText ? Math.round((it.prompt / model.readTokensPerSecond + it.output / model.writeTokensPerSecond) * 1000) : job.ms;
    asked.set(it.project, (asked.get(it.project) ?? 0) + 1);
    const back = gate.enter({ id: it.id, scope, level: job.level, demand, deadline: clock.now() + job.deadlineMs, expectedMs: alone, ...(contention ? { allowed } : {}) }, {
      refuse: ({ code }) => {
        queueMs ??= clock.now() - it.at;
        if (code === 'CANCELLED') { cancelled++; note('cancelled', code); } else refusedAs(code);
      },
      start: (hold) => {
        active = true;
        starts.set(it.id, (starts.get(it.id) ?? 0) + 1);
        waits[kind].push(hold.waitedMs);
        queueMs = hold.waitedMs;
        const own = isText ? house.get(it.project) : undefined;
        if (own) { own.users++; own.used = ++uses; }
        if (isText && !own) {
          room(bytes);
          const h = ledger.take(projectKey(scope), 'accelerator', bytes);
          if (!h) throw new Error('the gate let a model in that has no room');
          const fresh = { hold: h, ready: false, users: 1, used: ++uses };
          house.set(it.project, fresh);
          loads++;
          clock.after(model.loadMs, () => { fresh.ready = true; hold.loaded(); go(model.loadMs); });
          return;
        }
        go(0);
        function go(loading: number): void {
          loadMs = loading;
          if (contention) reservedHighWaterBytes = Object.keys(stores).reduce((n, store) => n + ledger.heldBy(store, projectKey(scope)), 0);
          const finish = (): void => {
            active = false;
            if (isText) house.get(it.project)!.users--;
            const gone = allowed();
            if (gone) refusedAs(gone.code);
            else if (leftEarly) { cancelled++; note('cancelled', 'CANCELLED'); }
            else { completed++; tokens += it.output; got.set(it.project, (got.get(it.project) ?? 0) + 1); note('completed', null); }
            hold.release();
          };
          if (contention && (allowed() || leftEarly)) { finish(); return; }
          if (isText) writing++;
          // Each answer at the same time makes the others slower. Taken once, at its start.
          const slower = (isText ? 1 + model.slowdownPerLane * (writing - 1) : 1) / (contention?.rateAt(clock.now()) ?? 1);
          const promptMs = it.prompt / model.readTokensPerSecond * 1000;
          const saved = contention?.repeatedPrefix.has(it.id) && own ? promptMs * 0.4 : 0;
          const reading = Math.round((promptMs - saved) * slower);
          if (isText) clock.after(reading, () => {
            if (leftEarly || allowed()) return;
            prefillMs = reading;
            firstTextMs = hold.waitedMs + loading + reading;
            firstText.push(firstTextMs);
          });
          executionMs = Math.round((alone - saved) * slower);
          clock.after(executionMs, () => { if (isText) writing--; finish(); });
        }
      },
    });
    // Whoever leaves while it runs is not counted apart: it holds its place until it has ended.
    if (it.cancelAfter !== null) clock.after(it.cancelAfter, () => { back(); if (contention && active) leftEarly = true; });
  });
  const end = (plan.minutes + plan.drainMinutes) * 60_000;
  clock.advance(end);
  gate.close();
  const left = gate.status(), held = left.running + sum(left.units as Record<string, number>);
  for (const m of house.values()) if (!m.users) m.hold.free();
  const bytesLeft = Object.keys(stores).reduce((n, s) => n + ledger.used(s), 0), first = spread(firstText), longest = Math.max(0, ...Object.values(waits).flat()), share = items.length ? sum(refused) / items.length : 0, { limits } = plan;
  return {
    contextTokens, concurrency, load, state: 'simulated', reason: null,
    withinLimits: first.p95.state === 'available' && first.p95.value <= limits.firstTextP95Ms && share <= limits.refusedShare && longest <= limits.longestWaitMs,
    offered: items.length, completed, cancelled, refused, refusedShare: share, completedPerMinute: completed / plan.minutes, outputTokensPerSecond: tokens / (plan.minutes * 60),
    waitMs: { interactive: spread(waits.interactive), engineering: spread(waits.engineering), embedding: spread(waits.embedding), geometry: spread(waits.geometry), render: spread(waits.render) }, firstTextMs: first,
    peakBytes: Object.fromEntries(Object.keys(stores).map((s) => [s, ledger.peak(s)])), usableBytes: stores,
    fairness: fairness([...asked].map(([project, n]) => (got.get(project) ?? 0) / n)), doubleStarts: [...starts.values()].filter((n) => n > 1).length, heldAfterwards: held + bytesLeft, modelLoads: loads,
  };
}

export interface CapacityReceipt {
  readonly schema: string; readonly evidence: 'simulated'; readonly planSha256: string; readonly cells: readonly Cell[];
  /** The largest load within the limits, for each size, where the next one is not. Null: none, or none was too much. */
  readonly saturation: readonly { readonly contextTokens: number; readonly concurrency: number; readonly lastGood: number | null; readonly firstBad: number | null }[];
  readonly costPerValidatedOutput: Observed; readonly hardware: Observed; readonly digest: string;
}
export function runCapacity(planValue: unknown): CapacityReceipt {
  const plan = readCapacityPlan(planValue), cells = plan.contexts.flatMap((c) => plan.concurrency.flatMap((n) => plan.load.map((l) => simulate(plan, c, n, l))));
  const saturation = plan.contexts.flatMap((contextTokens) => plan.concurrency.map((concurrency) => {
    const own = cells.filter((c) => c.contextTokens === contextTokens && c.concurrency === concurrency).sort((a, b) => a.load - b.load), at = own.findIndex((c) => !c.withinLimits);
    return { contextTokens, concurrency, lastGood: at < 0 ? own.at(-1)!.load : own[at - 1]?.load ?? null, firstBad: own[at]?.load ?? null };
  }));
  const body = { schema: RECEIPT_SCHEMA, evidence: 'simulated' as const, planSha256: digestJson(plan), cells, saturation, costPerValidatedOutput: unavailable('no price is approved, and a simulated answer cannot be validated'), hardware: unavailable('no real model ran on any machine') };
  return { ...body, digest: digestJson(body) };
}
