# What a run used

`src/bench/usage/` adds up a run of whole tasks: time, model load, tokens, tool calls, retrieval time, memory, money, failures and repeatability. `src/bench/hardware/` times a runtime on fixed prompts; see [hardware-benchmarks.md](hardware-benchmarks.md). Neither starts a model. Issue #13.

## Rules

- The plan names every task and the number of repetitions before the run. An attempt without a result counts as a failure and stays in the denominator.
- A value that nobody recorded is `unavailable` with its reason. It is never zero. One missing part makes a total or a maximum unknown.
- Speed covers answered attempts only. Tokens and money cover failed attempts too.
- Loading a model or index is kept apart from the time of a task.
- `billed` is what a provider charged. `estimated` is tokens times a price list, with its source and date. The two are never added.
- Repeatability needs three repetitions. It says how many tasks gave the same bytes each time, and how far the times spread.
- A refusal is an answer, not a failure. Whether it was right is scored elsewhere.
- `evidence` is `measured` only when real programs ran on the named host. The code cannot check that; whoever writes the plan states it.

## What each number comes from

| Asked for in #13 | Where | State |
| --- | --- | --- |
| Latency, throughput, first token, prefill, decode | Hardware harness | Not executed: no admitted model, no GPU, no Apple machine |
| Context length | Hardware harness and `largestContextTokens` | Not executed |
| Peak memory | Both | Measured for retrieval only |
| Model load | `coldLoadMs`, `loadMs` | Not executed for a model; the search table was timed |
| Tool calls, tokens | `totals` | No model has been run |
| Processor time | `cpuMs` | Measured for retrieval only |
| Device memory (VRAM) | `peakDeviceMemoryBytes`, hardware harness | Not executed: no GPU and no Apple machine here |
| Attempts side by side | `concurrency` in the plan | Only 1 was run |
| Runtime, model, quantization, settings | `subject` in the plan, by version and digest | No model |
| Device and system | `host` | Measured |
| Cost | `cost` | No billed amount, and no price list was looked up |
| Retrieval latency | `retrievalMs` | **Measured**, below |
| Failure rate, repeatability | `failureRate`, `repeatability` | Measured for retrieval only |

## Measured: code retrieval

```bash
node bin/run.mjs scripts/measure-retrieval-time.ts <product clone>
```

26 December 2026, `main` at `84933b5`, all 14,487 declarations of product `0c3769060f44`, exact and lexical search, Node 22, a shared virtual machine with 4 logical cores of an Intel Xeon at 2.30 GHz and 16 GB. 24 questions, 3 times each. The receipt is `contracts/bench/receipts/2026-12-26-code-retrieval.json`.

| | |
| --- | ---: |
| Middle time per question | 412 ms |
| 95th percentile (72 samples) | 451 ms |
| Middle processor time per question | 413 ms |
| First question, with the search table to build | 1,480 ms |
| Largest process memory, index included | 440 MB |
| Tasks with the same result each time | 24 of 24 |
| Failed or missing attempts | 0 of 72 |
| Tokens, device memory, cost | Unavailable: no model ran, no device was read, nothing was billed |

A run the day before, on another machine with a slower processor, had a middle time of 608 ms. The two may not be compared as versions.

Names, wordy questions and names that do not exist all take the same time. The reason: before and after ranking, the engine digests every chunk to show that it was not altered and to look up its grant. That work alone took 386 ms when timed by itself, so it is nearly all of the wait. The time of the search alone was not measured. Keeping those digests for as long as the chunks cannot change would remove most of the wait, and must not weaken the check against altered chunks. That is a change for #10.

This is one run on a shared machine. It says nothing about answer quality or about another computer.

## Limits

- An error in the timing script is recorded as a failed attempt. An error that ends the whole process leaves no receipt.
- A runner has to fill in the attempts. None exists for a model yet.
- Output per second is given only for a plan that runs one attempt after the other.
- Peak memory is the process maximum up to that attempt, so later attempts never show less.

## Undo

Revert the commit. Nothing reads these receipts.
