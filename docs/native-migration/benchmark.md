# What native code has to prove

`benchmarks/native/manifest.v1.json` lists the workloads: the question, the input with its digest, the expected answer, the number of runs, the limits and why each limit is what it is. It was committed before the first run. A receipt names the digest of the manifest, so a later change of a limit makes every old receipt invalid.

```bash
node bin/run.mjs scripts/native-bench.ts run receipt.json
```

It takes about half a minute. The receipt counts only from a clean commit. This reads one again and computes the table from the single runs:

```bash
node bin/run.mjs scripts/native-bench.ts table benchmarks/native/receipts/2026-12-27-channel.json
```

The run builds `native/crates/sceno-compute` itself, from the commit that the receipt names. A program that is already there is not measured.

## How it decides

| Verdict | When |
| --- | --- |
| met | Every run gave the expected answer, and every limit holds |
| not met | A run failed or was wrong, or a limit does not hold |
| fixture only | It ran, but a fixture answered. That shows that the harness works |
| blocked | A device, program, weights, sealed tasks or a number is missing. The reason is listed, and there is no number |
| invalid | A workload that the manifest cannot measure yet, a receipt with another shape, another manifest, input or expected answer, a missing run, changed files, or a software renderer in place of a GPU |

- The seven classes stay apart: channel, geometry, GPU, tensor, inference, retrieval and ranker. There is no total.
- The 95th percentile needs 20 runs. Failed runs are counted and listed.
- The expected answers of the meshes come from counting faces, not from a program. `tests/bench/native/bench.test.ts` compares them with the exact reference.
- The baseline for the topology is TypeScript written for speed. The exact reference is slow on purpose, so it is not a fair opponent.
- Before the limits of the channel were set, its cost was known from a first look. The manifest says so for these two workloads.

This is a second kind of receipt next to `src/bench/hardware` and `src/evaluation`. Those still decide about hardware and about the quality of a model. A time from here says nothing about whether an answer is good.

A receipt is a file, and somebody who can write files can write a false one. The checks find mistakes and old programs, not a person who wants to deceive. So whoever approves a stage runs the benchmark again. `approvalProblem` says whether a receipt can carry an approval: every workload of the operation is met, with the approved program.

## What is blocked

GPU, tensor, inference, retrieval and ranker: there is no GPU here, PyTorch cannot be installed from here, no weights are approved, and nobody outside the team keeps sealed tasks yet. Their time limits are set already. Their inputs and expected answers have to be added in a new version of the manifest, before the first run.
