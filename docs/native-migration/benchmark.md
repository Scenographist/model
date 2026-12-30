# What native code has to prove

`benchmarks/native/manifest.v4.json` lists the workloads: the question, the input with its digest, the expected answer, the number of runs, the limits and why each limit is what it is. It was committed before the first run. A receipt names the digest of the manifest, so a later change of a limit makes every old receipt invalid. The first manifest stays for the first receipts. The second one keeps its workloads and limits, and adds the kinds of work that had no program then. The third one only takes the new scene cue samples for the planner. The fourth one asks the same with the same limits: the digest for the planner now covers the scenes and the right answers, and no longer the features that the same file holds.

```bash
node bin/run.mjs scripts/native-bench.ts run receipt.json
```

It takes about two minutes, half of it to build the programs. The receipt counts only from a clean commit. The workloads with PyTorch need `ml/.venv` from the locked packages. This reads one again and computes the table from the single runs:

```bash
node bin/run.mjs scripts/native-bench.ts table benchmarks/native/receipts/2026-12-27-channel.json
```

This writes one local page of all receipts, with the newest numbers beside the earlier ones for the same input. It holds no script and asks nothing of a network:

```bash
node bin/run.mjs scripts/native-bench.ts page native.html
```

The run builds `sceno-native`, `sceno-retrieval` and `sceno-job` itself, from the commit that the receipt names. A program that is already there is not measured.

## How it decides

| Verdict | When |
| --- | --- |
| met | Every run gave the expected answer, and every limit holds |
| not met | Every run gave the expected answer, and a limit does not hold |
| failed | A run failed or was wrong |
| software only | A software driver answered in place of a GPU. The answers are right, and the time says nothing |
| unsupported | This kind of machine can never run it |
| fixture only | It ran, but a fixture answered. That shows that the harness works |
| blocked | A device, program, weights, sealed tasks or a number is missing. The reason is listed, and there is no number |
| invalid | A workload that the manifest cannot measure yet, a receipt with another shape, another manifest, input or expected answer, a missing run, changed files, or a software renderer in place of a GPU |

- The twelve classes stay apart: channel, geometry, spatial, solver, tensor, planner, ranker, inference, retrieval, simulation, GPU and rendering. There is no total.
- The 95th percentile needs 20 runs. Failed runs are counted and listed.
- The expected answers of the meshes come from counting faces, not from a program. `tests/bench/native/bench.test.ts` compares them with the exact reference.
- The baseline for the topology is TypeScript written for speed. The exact reference is slow on purpose, so it is not a fair opponent.
- Before the limits of the channel were set, its cost was known from a first look. The manifest says so for these two workloads.

This is a second kind of receipt next to `src/bench/hardware` and `src/evaluation`. Those still decide about hardware and about the quality of a model. A time from here says nothing about whether an answer is good.

A receipt is a file, and somebody who can write files can write a false one. The checks find mistakes and old programs, not a person who wants to deceive. So whoever approves a stage runs the benchmark again. `approvalProblem` says whether a receipt can carry an approval: every workload of the operation is met, with the approved program.

## Once more on 28 December 2026

At `ad42afae`, with more branches in it. `benchmarks/native/receipts/2026-12-28-all-branches.json` has every run. **Every verdict is the one of the day before,** with the same inputs and limits, and all 20 attempts of every workload that ran were right. Against the run at `9f8a31fe` most times are up to 22% shorter, and the search over declarations and the light are 10 and 14% longer. That is what this machine varies by. What misses its limit:

| Workload | Result | Limit |
| --- | --- | --- |
| Topology of 10,000 and 100,000 faces | 0.72 and 1.52 times as fast as TypeScript | 1 and 3 |
| Binary frames instead of JSON | 2.9 times as fast | 5 |
| Gradient, p95 | 147 ms | 100 ms |
| Search over declarations | 0.32 times as fast | 1 |

## What came out on 27 December 2026

The table below is from commit `babde84b`. A later run at `9f8a31fe`, with the work of all branches in it, gave the same verdict for every workload: `benchmarks/native/receipts/2026-12-27-all-classes-combined.json`. All 20 attempts of every workload that ran were right again.

| What changed | Before | After |
| --- | --- | --- |
| Search over declarations, p50 | 25 ms | 7.6 ms. The rights of a text are worked out once and not for every question. TypeScript takes 2.7 ms, so the limit is still not met |
| Everything else, p50 | | 2% to 26% slower. No verdict changed |

The slower times come from the machine. 12 MB through the channel took 51 ms in the night and 77 ms now, so the code of the night and the code of now ran in turns, four times each: 64 to 69 ms for both. So a difference of a quarter between two receipts proves nothing by itself.

One machine with 4 cores and no GPU, commit `babde84b`. `benchmarks/native/receipts/2026-12-27-all-classes-after-merge.json` holds every single run. All 20 attempts of every workload that ran were right.

| Workload | Verdict | p50 ms | p95 ms | What it says |
| --- | --- | --- | --- | --- |
| `spatial-boxes` | met | 64 | 68 | 3.3 times as fast as a loop in TypeScript, with the way there and back |
| `solver-gaps` | met | 7.3 | 8.7 | Fast enough. But the best layout it gave moves the plinths 42% further than needed |
| `tensor-attention` | met | 12 | 15 | Largest error 9e-8. The first answer takes 1.2 s, because PyTorch loads |
| `tensor-gradient` | **not met** | 133 | 138 | The limit is 100. 111 of the 133 ms are outside the calculation: 34 MB go to the process |
| `planner-orders` | met | 86 | 88 | Sixteen scenes. The planner without learning orders exactly the possible edits |
| `retrieval-declarations` | **not met** | 25 | 36 | Right for all 60 questions and no withheld text shown. The search in TypeScript takes 2.5 ms for the same |
| `simulation-floor-light` | met | 204 | 363 | Largest error 6e-16, with the start of the program and its files |
| `gpu-rays-software` | software only | 121 | 132 | All 20,000 rays right on llvmpipe |
| `channel-instead-of-json` | **not met** | 72 | 80 | 3.3 times as fast as JSON. The limit was 5 |
| `mesh-topology-10k`, `-100k` | **not met** | 2.5, 16 | 2.8, 18 | 0.78 and 1.57 times as fast as TypeScript. The limits are 1 and 3 |

- Topology was made faster after this run: 0.85 and 1.99 times as fast (`2026-12-27-faster-topology.json`). Both limits are still not met. [geometry.md](../native/geometry.md) says where the rest goes.
- **Topology and the search over declarations stay in TypeScript** at these sizes. The corpus here is small and made up; `docs/native/retrieval.md` measures the product's own code.
- What is not met stays off or in TypeScript, and no limit was moved: the gradient (100 ms), the search over declarations, the channel against JSON (5 times) and the topology (1 and 3 times).
- The numbers of the channel and of JSON were known from a first look, and so were those of the boxes and the planner. The manifest says so. Nobody had timed the others. Two earlier runs of the harness ended with faults of the harness; no limit and no input changed after them.
- For the solver, the column for the largest error holds how much further than needed the plinths move. No limit was set for it before the run, so it is reported and not judged. The solver tries 400 layouts and says itself that its search is not complete. With 4,000 it came to 9%, in a separate look.
- Not measured: tokens per second, device memory and cost. The two programs that are not on the channel do not report their memory.

## What is blocked

| Workloads | What is missing |
| --- | --- |
| `gpu-rays` | An NVIDIA GPU. Program, input and expected answer are ready |
| `inference-first-token` | A GPU, approved weights and a program that is connected |
| `inference-first-token-apple` | The same on an Apple machine. Linux can never run it |
| `retrieval-embedding`, `ranker-candidates` | Approved weights, and tasks that a person outside the team keeps sealed |
| `render-still` | The pinned Blender |

Their limits are set already. Those without an input or an expected answer need a new version of the manifest before their first run.

Historical timing compares the same frozen workload, toolchain, host
fingerprint, device and evidence class. An observed limit miss stays visible
when a separate observation is missing. A timed channel fixture exercises
the harness but grants no approval for a workload. Use a fresh receipt from
the measured program and an independent reviewer for that decision.
