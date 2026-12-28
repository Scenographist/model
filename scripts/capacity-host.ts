/**
 * The governor on this machine with real processes that hold no model: the llama.cpp stand-in under the supervisor, and
 * jobs that fill memory and use a processor. It measures the admission and its books, and says nothing about a model.
 *
 *   node bin/run.mjs scripts/capacity-host.ts
 *
 * It needs Bubblewrap, 3 processors and 6 GB of free memory, and takes under a minute.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, freemem } from 'node:os';
import { available, unavailable } from '../src/bench/hardware/observation.ts';
import { summarize } from '../src/bench/hardware/receipt.ts';
import { systemClock } from '../src/core/clock.ts';
import { Refusal } from '../src/core/refusal.ts';
import { jobDemand, modelRoom } from '../src/runtime/capacity/demand.ts';
import { CapacityGovernor, type Receipt } from '../src/runtime/capacity/governor.ts';
import { generateWithin, type JobEnd, jobWithin } from '../src/runtime/capacity/within.ts';
import { WarmPool } from '../src/runtime/scheduler/pool.ts';
import type { RuntimeOption } from '../src/runtime/scheduler/select.ts';
import { llamaRig } from '../src/testing/native-llama.ts';

const MB = 1024 ** 2, HOST_BYTES = 2048 * MB, CPUS = 3, REQUESTS = 48;
if (cpus().length < CPUS || freemem() < 6144 * MB) { console.error('this machine is too small or too busy for this measurement'); process.exit(2); }
// Frozen before the first run. They are about the admission, not about a model.
const TARGETS = { overheadP95Ms: 5, overcommitted: 0, startedTwice: 0, leftOver: 0 };
const JOBS = { geometry: { mb: 300, cpus: 1, ms: 250, work: 'interactive' }, embeddings: { mb: 250, cpus: 1, ms: 500, work: 'background' }, render: { mb: 700, cpus: 2, ms: 900, work: 'background' } } as const;
const RESERVE = 80, WORKER = 'const [mb,ms]=process.argv.slice(1).map(Number);const b=Buffer.alloc(mb*2**20,1);const e=Date.now()+ms;let n=0;while(Date.now()<e)n+=b[n%b.length];process.exit(0)';

const live = new Map<number, number>(), rssOf = (pid: number): number => { try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) * 1024; } catch { return 0; } };
const job = (mb: number, ms: number, signal: AbortSignal): Promise<JobEnd<null>> => new Promise((resolve) => {
  const child = spawn(process.execPath, ['-e', WORKER, String(mb), String(ms)], { env: {}, stdio: 'ignore' }), stop = (): void => { child.kill('SIGKILL'); };
  if (child.pid) live.set(child.pid, mb);
  signal.addEventListener('abort', stop, { once: true });
  child.once('error', (error) => resolve({ released: child.pid === undefined, error }));
  child.once('exit', (code) => { live.delete(child.pid!); signal.removeEventListener('abort', stop); resolve(code === 0 ? { released: true, value: null } : { released: true, error: new Error('the job ended') }); });
});

const rigs = ['a', 'b'].map((n) => llamaRig({ name: `capacity-${n}`, shared: true }));
// One grant is one project. The stand-ins share one made-up scope, so the projects of the jobs differ by name only.
const options: RuntimeOption[] = rigs.map((r, i) => ({ id: `m${i}`, candidate: `m${i}`, build: 'stand-in', runtime: r.profile.runtime.name, platform: 'cpu', profile: r.profile, admission: r.admission, lanes: 1, structured: 'checked', open: () => [r.gateway] }));
const budget = 1024 * MB, pool = new WarmPool({ clock: systemClock, budgetBytes: () => budget, maxWaiting: 0, idleMs: 600_000 }), cells: object[] = [];
let failed = false;
try {
  for (const o of options) await (await pool.lease(o)).release();
  for (const concurrency of [1, 2, 4, 8]) {
    const receipts: Receipt[] = [], starts = new Map<string, number>(), waits: number[] = [], overhead: number[] = [], walls: number[] = [], codes: Record<string, number> = {};
    const governor = new CapacityGovernor({ limits: { bytes: { host: HOST_BYTES, cpu: budget }, cpus: CPUS, running: 8, runningPerProject: 4, waiting: 16, waitingPerProject: 8, patienceMs: { interactive: 2000, background: 5000 } }, clock: systemClock, log: (r) => receipts.push(r) });
    let peak = 0, mostJobs = 0, over = 0, next = 0;
    const watch = setInterval(() => { const sum = [...live.keys()].reduce((n, pid) => n + rssOf(pid), 0); peak = Math.max(peak, sum); mostJobs = Math.max(mostJobs, live.size); if (sum > HOST_BYTES) over++; }, 20), began = performance.now();
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < REQUESTS) {
        const n = next++, id = `c${concurrency}-${n}`, kind = (['chat', 'geometry', 'chat', 'embeddings', 'chat', 'chat', 'geometry', 'render'] as const)[n % 8]!, project = `p${n % 3}`, from = performance.now(), scope = { tenant: 'synthetic-tenant', project };
        const start = (): void => { starts.set(id, (starts.get(id) ?? 0) + 1); };
        let code = 'OK';
        try {
          if (kind === 'chat') {
            const i = n % 2, o = options[i]!, room = modelRoom(o.admission.cacheKey(), 'cpu', o.profile, { weightsBytes: 0, kvBytesPerToken: 0, workspaceBytes: 128 * MB }, 1);
            const r = await generateWithin(governor, pool, o, room, { id, scope, work: 'interactive', expectedMs: 50, deadline: Date.now() + 10_000 }, { prompt: 'hello', output: { kind: 'text' }, maxInputTokens: 16, onFirstText: start });
            if (!r.ok) code = r.code;
          } else {
            const j = JOBS[kind];
            await jobWithin(governor, pool, { id, scope, work: j.work, demand: jobDemand({ host: (j.mb + RESERVE) * MB }, j.cpus), expectedMs: j.ms + 150, deadline: Date.now() + 30_000, denied: () => null }, (signal) => { start(); return job(j.mb, j.ms, signal); }, (ms, fn) => systemClock.after(ms, fn));
          }
        } catch (error) { if (!(error instanceof Refusal)) throw error; code = error.code; }
        codes[code] = (codes[code] ?? 0) + 1; walls.push(performance.now() - from);
      }
    }));
    clearInterval(watch);
    const seconds = (performance.now() - began) / 1000;
    for (const r of receipts) waits.push(r.waitedMs);
    // What the admission itself costs: one that starts at once, on a machine with nothing to do.
    for (let i = 0; i < 200; i++) { const t = performance.now(); (await governor.enter({ id: `o${i}`, scope: { tenant: 't', project: 'p' }, work: 'interactive', demand: jobDemand({ host: 1 }, 0), expectedMs: 1, deadline: Date.now() + 1000, denied: () => null })).release(); overhead.push(performance.now() - t); }
    const s = governor.status(), leftOver = s.running + s.waiting + Object.keys(s.used).length + live.size, twice = [...starts.values()].filter((n) => n > 1).length, cost = summarize(overhead.map((n) => available(Math.round(n * 1000) / 1000)));
    failed ||= over > TARGETS.overcommitted || twice > TARGETS.startedTwice || leftOver > TARGETS.leftOver || cost.p95.state !== 'available' || cost.p95.value > TARGETS.overheadP95Ms;
    const ms = (all: readonly number[]) => { const { samples, p50, p95, max } = summarize(all.map((v) => available(Math.round(v)))); return { samples, p50, p95, p99: unavailable(`${samples} samples; a 99th percentile needs 100`), max }; };
    cells.push({ concurrency, codes, perSecond: Math.round((REQUESTS / seconds) * 10) / 10, waitedMs: ms(waits), wallMs: ms(walls), peakJobMiB: Math.round(peak / MB), mostJobs, overcommitted: over, startedTwice: twice, leftOver, admissionMs: { p50: cost.p50, p95: cost.p95 } });
  }
} finally { await pool.close(); for (const r of rigs) await r.supervisor.endAll(); }
console.log(JSON.stringify({ schema: 'sceno.model.capacity-host/v1', at: new Date().toISOString(), evidence: 'real processes, no model', cpu: cpus()[0]?.model ?? null, processors: cpus().length, limits: { hostMiB: HOST_BYTES / MB, cpus: CPUS }, targets: TARGETS, outcome: failed ? 'failed' : 'passed', cells }, null, 1));
process.exitCode = failed ? 1 : 0;
