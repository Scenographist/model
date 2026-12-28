# Mixed work on one machine

Issue #332. Scene requests, long questions, embeddings, geometry and renders use the same memory and processors. This is the one door that they all come through.

> **State: simulated.** The gate, the memory account and the pool of models are the real code, tested with stand-ins. No model ran, nothing was allocated, and no figure below was measured on any machine. Nothing calls the gate outside the tests yet.

```sh
node bin/run.mjs scripts/capacity.ts benchmarks/capacity/small-model.v1.json   # about 6 seconds
node bin/run.mjs scripts/capacity.ts benchmarks/capacity/large-model.v1.json
```

## Parts

| File | What it does |
| --- | --- |
| `src/runtime/capacity/ledger.ts` | One account of memory for models and jobs. Devices that share memory, as on Apple silicon, use the same store |
| `src/runtime/capacity/gate.ts` | Starts work, lets a bounded number wait, or refuses it |
| `src/runtime/capacity/serve.ts` | One request to a model through the gate: the runtime is chosen by `selectRuntime`, and the model comes from `WarmPool`, as before |
| `src/runtime/capacity/load.ts` | The simulated load, in virtual time |

It is not a second queue. The product owns the lasting queue, the job leases and the bill. Work waits here only in memory, for as long as its caller does, and the gate writes nothing. A caller that holds a job lease passes its id as the id of the work, and its end as the deadline. The gate gives no permission either: it asks the signed grant when work comes and again when it starts.

## What it decides

| Question | Rule |
| --- | --- |
| What goes first | Interactive, then engineering, then batch. The serving code sets the level, never the request |
| Between projects | At the same level, the one that has used the smallest part of the machine so far |
| Starvation | After `agingMs`, work goes before every level, and smaller work no longer slips past it. Where only the limits of its own project are in the way, just that project waits |
| Limits of a project | How many run and wait at once, and a share of each kind of processor and memory. One place of a kind is always allowed |
| Deadline | Refused at once when the time is not enough, and in the queue as soon as that is so |
| Memory | Everything is taken before the start, or nothing. A model that nobody uses is unloaded to make room; one in use never is |
| New models | One loads at a time. Until it is there, nothing else takes memory |
| Tenants | A loaded model belongs to one grant, so to one project. Projects never share one, even with equal weights |
| The end | Everything is given back once. When nobody confirmed that a process ended, its memory stays counted |

## Refusals

Refused work was never started, and nothing runs it later.

| Code | Meaning |
| --- | --- |
| `QUEUE_FULL`, `PROJECT_QUEUE_FULL` | As many wait as may. Come back later |
| `DEADLINE_PASSED`, `DEADLINE_UNREACHABLE` | There is no time left, or too little |
| `CAPACITY_IMPOSSIBLE` | It needs more than the machine has |
| `PROJECT_CAPACITY_IMPOSSIBLE` | It needs more than one project may have |
| `MEMORY_UNKNOWN` | Nobody measured the memory of this device |
| `MEMORY_BUDGET` | The pool found no room after all |
| `DUPLICATE_WORK` | This id is waiting or running here already |
| `CANCELLED`, `UNLOADED` | The caller left, or the machine is stopping |

A full queue refuses the newest, whatever its level. Keep the waiting limit of a project well below that of the machine, or a batch of one project can fill it.

## The simulation

The plans assume the sizes and speeds of a machine with 12 cores and 64 GiB of shared memory, 80% of it usable, and two sizes of model. Six projects send work for an hour, 40% of it from one of them. Load 1 is 13 pieces of work a minute. The large model came first and met the limits nowhere, so the small one was added; the limits stayed as they were set before the first run: 95% of the first texts within 20 seconds, at most 2% refused, and no wait over 5 minutes.

What it showed, for these assumptions only:

| Plan | Result |
| --- | --- |
| Small model: 3 GiB, loads in 5 s | Within the limits up to load 1 or 2, depending on the size of context. At load 4, 16% to 71% is refused |
| Large model: 16 GiB, loads in 20 s | Outside the limits at every load tried, even 0.25. Two such models fit, six projects need one each, and most of the time goes into loading |
| Large model, 8 answers of 16,384 tokens or 4 of 32,768 | Refused as a whole: larger than one project may have |

So with a model for each project, the number of projects decides more than the number of requests. Sharing weights between projects without sharing what was read would change that. It needs a decision on isolation, and is not done here.

In every cell, no work started twice, memory stayed within what is usable, and nothing was held at the end. Percentiles are given from 20 samples (95th) and 100 samples (99th) on; otherwise the receipt says why there is none. The receipts hold every cell and are made again byte for byte from the plans.

Left out: that a prompt already read is faster, that answers change speed while others come and go, heat, and memory that breaks into pieces. The cost of a validated output is `unavailable`: no price is approved, and a simulated answer cannot be validated.

## Before a real run

1. An admitted model, a signed grant, and an approved host, for each kind of hardware.
2. Speeds from `runtime-bench` on that host, in a plan of its own, with limits fixed beforehand.
3. The same mix with real processes. Only that can say what the machine holds.

## Turning it off

Nothing uses it by default. `serve` of the pool works as before, and a `WarmPool` without `ledger` keeps its own budget only. To take it back, revert the pull request; there is no stored state.
