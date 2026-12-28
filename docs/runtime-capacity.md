# Capacity under a mixed load

`src/runtime/capacity/` decides who may start now, who waits and who is told no, when requests to models, embeddings, geometry and renders share one machine. Issue #332.

It is not a scheduler or a ledger of its own. It runs nothing, loads nothing and bills nothing. [The pool](hardware-benchmarks.md) still loads and lends models, [the supervisor](native-supervisor.md) still ends processes, and the product still owns jobs, credits and answers. **Nothing in production uses it yet, and no number here comes from a model.**

## What a request says

| | |
| --- | --- |
| Demand | Bytes for each device and for the machine, processors, and for a model its lane and the tokens of prompt and whole answer |
| Expected time | From a measurement on this machine |
| Deadline | When whoever asked stops waiting |
| Class | `interactive`: a person waits. `background`: nobody does |
| Scope | Tenant and project. Its limits and its turn follow from it |
| Lease | The product's own job, only for the receipt |

A model needs its weights, its cache for all lanes and its workspace. When nobody read or measured one of them the answer is `DEMAND_UNKNOWN`, never zero. When they are more than the profile allows it is `NEVER_FITS`, before anything is loaded.

## Every no

| Code | When |
| --- | --- |
| `DEMAND_UNKNOWN` | A size, a time or the deadline is missing |
| `NEVER_FITS` | It would not run alone on an empty machine |
| `DEADLINE_UNREACHABLE` | It could not end in time even if nobody else came. Told at once |
| `QUEUE_FULL`, `PROJECT_QUEUE_FULL` | As much waits as may wait |
| `DEADLINE_PASSED` | Others took longer than they said |
| `DUPLICATE_REQUEST` | A request with this id runs or waits. The answer of a finished one comes from the [service](model-service.md) |
| `CANCELLED`, `UNLOADED` | The caller or the host stopped |
| A code of the admission | The grant is asked again right before the start and never remembered |

Whoever gets a no never ran. Each request leaves one receipt with its wait, its reservation and its code, and no content.

## The order

1. Work that waited longer than its class may. Nothing overtakes it: what gets free is kept for it until it fits.
2. People before batches.
3. The project that got least time so far. A project cannot save up turns while it is away.

A large job can so wait behind small ones only for `patienceMs`, and then for what already runs.

## Memory

- A model is counted once, however many requests share it, with the limit in its profile.
- Before a job starts on a device, the pool unloads models that nobody uses, and loads none into the memory of the job (`WarmPool.reserve`).
- When a process does not confirm its end, its memory stays counted until the host starts again. A job that throws has confirmed nothing.
- `limits.bytes` is what work may take. The host sets it below the size of the machine.

## The simulation

```bash
node bin/run.mjs scripts/capacity-load.ts
```

The real governor, pool and gateways run in virtual time on [an invented machine](../benchmarks/capacity/mix.v1.json) of 32 GiB and one 24 GiB device. The machine keeps its own books of what really ran. Raw: `benchmarks/capacity/receipts/simulation.json`. 600 requests for each line:

| Load | Refused | First text of a short question, p95 | Started without memory | The same without the governor |
| --- | --- | --- | --- | --- |
| 1 client | 0% | 8.9 s | 0 | 33 |
| 2 clients | 0% | 12.0 s | 0 | 48 |
| 4 clients | 4.5% | 22.2 s | 0 | 53 |
| 8 clients | 20.8% | 23.8 s | 0 | 38 |

Without the governor more answers come out in a minute, because the invented machine never fails when its memory is overdrawn. A real one would.

With arrivals at a fixed rate the targets in the file hold up to **8 a minute** and are first missed at **12**. Most of the first-text time is loading: three projects with a grant each cannot share a model, and only two fit. These two numbers belong to the invented machine and are no promise about any other.

## This machine, with real processes and no model

```bash
node bin/run.mjs scripts/capacity-host.ts
```

The llama.cpp stand-in under the supervisor, and jobs that fill memory and use a processor, 48 requests at each of 1, 2, 4 and 8 at once, on 4 processors. All 192 ended, none started twice, the jobs held at most 1088 of 2048 MiB, and nothing was left. The admission itself took 0.03 ms or less at the 95th percentile. Raw: `benchmarks/capacity/receipts/host-stand-in.json`. The targets stand in the script and were written before the first run.

## Before a real run

- An approved host, model and grant. None exists.
- A file like the mix with measured sizes and rates of that host, and its targets, committed before the run.
- Workspace and expected times from the [serving benchmark](hardware-benchmarks.md).
- 100 answers of each kind for a 99th percentile. With fewer the receipt says so.

## Limits

- One governor for one host process. Two hosts on one machine do not know of each other.
- The forecast is the best case. Work that takes longer than it said makes others miss their deadline, and they are told then.
- A running job is never stopped to make room.
- Lanes slow each other down; the forecast does not know by how much.
- Cost is given as lane seconds and device gigabyte-seconds for each answer that passed its schema. Money needs a price that nobody approved.

## Undo

Revert the commit. `WarmPool` behaves as before when nobody calls `reserve`.
