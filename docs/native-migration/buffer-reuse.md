# Geometry that is sent once

Issue 326. A question about a mesh used to carry the whole mesh, each time. Copying, hashing and checking it took longer than the answer was worth. Now `sceno-native` can hold what it has checked, and a question names it by a handle.

Nothing uses this yet. It is a second way beside the present one, and it is switched on by an approval, not by this document.

## How it goes

`src/native/buffer-session.ts` is the only door.

```ts
const session = new BufferSession({ spec, programSha256, authorize });
const mesh = session.freeze(scope, 'mesh', tensors);   // a private copy, nothing is sent yet
await session.ask(mesh, 'mesh.topology');              // sends it once, then asks
await session.ask(mesh, 'mesh.solid');                 // only asks
await session.release(mesh);
```

| Held | Can be asked with version 2 of | A question brings |
|---|---|---|
| `mesh` | `mesh.solid`, `mesh.topology` | nothing |
| `boxes` | `boxes.ask` | sections 3 and 4 |
| `scene` | `scene.ask` | sections 10, 11 and 23, with its own texts |

Version 1 of each stays as it was. The frames, the contract `scenographist.native-compute/v1` and `worker.ts` did not change.

## What a handle is bound to

A handle is a SHA-256 over all of this and a number that the process draws when it starts. It opens nothing by itself: the process compares every line again for every question.

| Bound to | So this is refused |
|---|---|
| account and project | another project, also one of the same account |
| scene, revision, digest of the document | a question about another state of the scene |
| purpose | geometry sent for looking, used for an export |
| capabilities, named when it is sent | a question nobody announced |
| digest of the content | a handle for something else than the caller means |
| epoch of the rights | everything from before a change of rights |
| life of the process | every handle from before a restart |

Every misuse gets the same code and sentence, `BUFFER_NOT_HELD`. It does not say which line was wrong, or whether the thing exists.

**Rights are asked before and after.** `authorize` answers with the epoch or null. It is asked before a question, and again when the answer is there and nobody has seen it. A higher epoch ends everything of that project in the process. A lower one never comes back: the process and the session both remember the highest epoch of every project, whatever had to make room, and the session also when the process is a new one. `withdraw` ends everything of a project also when the epoch stays the same: what is kept, what runs and what waits. If the process cannot be told, it is stopped.

**A handle that ended is not a right that ended.** Making room, a withdrawal and a restart end the handle. Whoever has the right of today may then send the geometry again and gets another handle. Whoever has the right of yesterday gets nothing, before and after.

**Nobody can change what was sent.** `freeze` copies. With `take: true` the memory changes hands instead, and the arrays of the caller are empty. A tensor that shares its memory with something else is copied all the same.

**If it does not work,** the present way answers: version 1, or the code in TypeScript. The session itself falls back to nothing. It sends a geometry once more when the process lost it, and refuses after that.

No path, file or shared memory is part of it. Bytes come over the one channel of the process, and a request with any field more than those above is refused. Shared memory was not tried: with a held mesh, nothing large is sent any more.

## Limits

| | Limit | When it is reached |
|---|---|---|
| Held in one process | 256 MiB and 64 things | what was used longest ago goes, and is sent again when it is asked about |
| Projects known to one process, and to one session | 65,536 | a new project is refused, `BUFFER_NOT_HELD` by the process and `LIMIT_EXCEEDED` by the session; none is forgotten |
| Kept by the session, to send again | 256 MiB, can be set | refused, `LIMIT_EXCEEDED` |
| Questions that wait | 8, can be set | refused, `BUSY` |
| Sending again for one question | once | refused, `BUFFER_NOT_HELD` |

The two 256 MiB add up: the session keeps its copy because the process may restart or throw things out. The bytes that are counted are those of the arrays, not of the allocator around them.

A question that is cancelled while its geometry is on the way leaves nothing behind.

## Measured

Limits written before the code: [buffer-reuse.v1.json](../../benchmarks/native/buffer-reuse.v1.json). Receipt with every single time: [2026-12-28](../../benchmarks/native/buffer-reuse/2026-12-28.json), at `12411003`, on a shared cloud machine with 4 cores (Intel(R) Xeon(R) Processor @ 2.10GHz). 20 rounds, in each one question of every kind in random order.

| Workload | Sent along, p50 / p95 ms | Held, p50 / p95 ms | TypeScript, p50 / p95 ms | Sent along, times as fast | Held, times as fast | Verdict |
|---|---|---|---|---|---|---|
| `mesh-10k` | 2.45 / 2.84 | 1.88 / 2.34 | 1.84 / 2.36 | 0.75 | 0.98 | not met: 0.98 times as fast, the limit is 3 |
| `mesh-100k` | 11.84 / 14.07 | 5.85 / 6.65 | 26.31 / 37.61 | 2.22 | 4.50 | met |
| `mesh-100k-mixed` | 18.12 / 18.94 | 11.82 / 14.46 | 49.37 / 53.87 | 2.72 | 4.18 | met |
| `mesh-1m` | 148 / 173 | 63.49 / 74.88 | 454 / 521 | 3.06 | 7.15 | met |
| `boxes-10k` | 6.97 / 7.77 | 2.77 / 3.51 | 14.72 / 15.25 | 2.11 | 5.31 | met |
| `boxes-100k` | 50.04 / 53.41 | 3.28 / 4.36 | 172 / 181 | 3.43 | 52.41 | met |
| `boxes-1m` | 608 / 624 | 3.03 / 3.97 | 354 / 394 | 0.58 | 117 | met |

Every answer was compared with a formula: 483 answers, 0 wrong. No byte of a held geometry was sent a second time.

**What this does not show.** The TypeScript side works everything out anew for each question, as the present path does. Two comparisons are harder:

- **Boxes:** a plain grid that is also *kept*, in TypeScript, answers in 1.83, 2.12 and 0.75 ms. The held native index needs 2.77, 3.28 and 3.03 ms. The boxes here are evenly spread, which suits a grid, and it was asked the same questions each time. So the large factors come from having an index at all, and not from Rust.
- **Meshes:** the counts of one mesh never change. Who asks the same thing twice should keep the answer. Holding the mesh helps for a *different* question about it.

**Recommendation:** do not switch it on for boxes before it beats a kept index in TypeScript on real scenes, nor for meshes near 10,000 faces. Large meshes with several different questions are the case that it is for.

### Several questions about one geometry

Milliseconds for all of them. Sent once includes the copy, sending, and letting go. The other two are the p50 of one question times their number.

| Workload | Questions | Sent once | Sent each time | TypeScript |
|---|---|---|---|---|
| `mesh-10k` | 1 | 4.25 | 2.45 | 1.84 |
| `mesh-10k` | 10 | 18.97 | 24.48 | 18.38 |
| `mesh-10k` | 100 | 167 | 245 | 184 |
| `mesh-100k` | 1 | 14.89 | 11.84 | 26.31 |
| `mesh-100k` | 10 | 58.30 | 118 | 263 |
| `mesh-100k` | 100 | 502 | 1184 | 2631 |
| `mesh-100k-mixed` | 1 | 20.00 | 18.12 | 49.37 |
| `mesh-100k-mixed` | 10 | 116 | 181 | 494 |
| `mesh-100k-mixed` | 100 | 1083 | 1812 | 4937 |
| `mesh-1m` | 1 | 140 | 148 | 454 |
| `mesh-1m` | 10 | 678 | 1481 | 4537 |
| `mesh-1m` | 100 | 5769 | 14808 | 45368 |
| `boxes-10k` | 1 | 9.60 | 6.97 | 14.72 |
| `boxes-10k` | 10 | 30.51 | 69.75 | 147 |
| `boxes-10k` | 100 | 258 | 697 | 1472 |
| `boxes-100k` | 1 | 54.89 | 50.04 | 172 |
| `boxes-100k` | 10 | 79.16 | 500 | 1716 |
| `boxes-100k` | 100 | 324 | 5004 | 17165 |
| `boxes-1m` | 1 | 666 | 608 | 354 |
| `boxes-1m` | 10 | 665 | 6084 | 3536 |
| `boxes-1m` | 100 | 888 | 60840 | 35363 |

One question alone gains nothing: it is two messages in place of one, and up to 4 ms slower for all but the largest geometries. There it is about the same.

### Where the time of one question goes when its geometry is sent along

Milliseconds, p50.

| | `mesh-10k` | `mesh-100k` | `mesh-100k-mixed` | `mesh-1m` | `boxes-10k` | `boxes-100k` | `boxes-1m` |
|---|---|---|---|---|---|---|---|
| Caller: hashing the buffers | 0.16 | 1.51 | 1.61 | 22.02 | 0.39 | 3.55 | 44.68 |
| Caller: canonical JSON | 0.02 | 0.02 | 0.02 | 0.02 | 0.03 | 0.04 | 0.02 |
| Caller: frame and its key check, JSON included | 0.13 | 0.13 | 0.11 | 0.13 | 0.15 | 0.17 | 0.17 |
| Process: reading, hashing, unpacking | 0.24 | 2.01 | 2.01 | 22.84 | 0.63 | 5.05 | 73.44 |
| – of it hashing | 0.16 | 1.58 | 1.56 | 18.48 | 0.38 | 3.67 | 46.31 |
| Process: the answer | 0.71 | 6.18 | 11.86 | 96.15 | 3.78 | 41.63 | 511 |
| – of it copying numbers out | 0.02 | 0.88 | 0.97 | 15.88 | – | – | – |
| – of it checking them | 0.02 | 0.23 | 0.28 | 5.03 | – | – | – |
| – of it the kernel, or building the index | 0.58 | 4.86 | 10.39 | 70.75 | 2.38 | 29.07 | 398 |
| Left over: pipe and waking up | 1.20 | 2.00 | 2.53 | 6.94 | 2.03 | -0.36 | -21.25 |
| Caller: reading the answer | 0.00 | 0.00 | 0.00 | 0.00 | 1.43 | 1.48 | 0.27 |
| A second question waits for the first | 1.51 | 4.25 | 9.64 | 58.07 | 2.29 | 2.47 | 1.01 |

Each part is timed alone. What is left over can be below zero, because the caller still writes while the process already reads. Reading the answer is after the question and in no column of the first table. A held geometry saves the hashing on both sides, copying, checking and the index. What stays is the kernel, the pipe and about a millisecond of waking up. That millisecond is why 10,000 faces do not get faster.

### Memory and bytes

| Workload | Geometry, MB | Per held question, KB | Held, MB | Process empty, with it, after 100 questions, MB | Allocated per question when sent along, MB | when held, MB |
|---|---|---|---|---|---|---|
| `mesh-10k` | 0.2 | 0.0 | 0.2 | 3.3, 5.1, 5.6 | 1.0 | 0.6 |
| `mesh-100k` | 2.3 | 0.0 | 2.3 | 3.3, 13.8, 17.8 | 9.8 | 5.2 |
| `mesh-100k-mixed` | 2.3 | 0.0 | 2.3 | 3.2, 13.7, 17.7 | 9.8 | 5.2 |
| `mesh-1m` | 23.1 | 0.0 | 23.1 | 3.2, 98.8, 137.9 | 96.7 | 50.6 |
| `boxes-10k` | 0.5 | 46.9 | 1.1 | 3.3, 6.4, 8.0 | 3.4 | 1.2 |
| `boxes-100k` | 5.1 | 46.9 | 11.1 | 3.3, 22.9, 36.3 | 22.2 | 1.2 |
| `boxes-1m` | 49.6 | 9.4 | 106.8 | 3.3, 180.7, 184.6 | 202.5 | 0.3 |

Allocations are counted from outside, by a small library that stands before the one of the system. 1 MB is 1,048,576 bytes.

## What is not solved

- **The first question gains nothing.** It has to send everything. The limits for one cold question in `benchmarks/native/manifest.v4.json` stand as they were, unmet where they were unmet. This changes none of them.
- One question runs at a time in one process.
- The epoch must come from whoever knows the rights. The session believes `authorize`.
- A new session, or a program that talks to a new process itself, knows no epoch from before. It has to be given the one that counts today.
- Nobody outside this session has reviewed it.

## To see it

```bash
(cd native && cargo build --release --locked --all-targets)
```
```bash
node bin/run-tests.mjs tests/native/buffer-session/session.test.ts tests/bench/native/buffer-reuse.test.ts
```
```bash
node bin/run.mjs scripts/native-buffer-bench.ts receipt.json
```

To undo it, revert the pull request. Nothing calls it, and version 1 of every operation is untouched.


### Session bounds and acknowledgments

The TypeScript session keeps at most 256 frozen inputs and 256 MiB of source columns. Either limit can be set lower. Empty columns also count towards the input limit. The worker's separate bound is 64 retained entries and 256 MiB. Its eviction remains least recently used.

A release or withdrawal requires a completed reply with the recorded release count. A refusal or invalid reply closes the worker before the session sends another question. A release during startup prevents intake. A release during intake waits for the worker's handle and frees its geometry before returning. The next worker receives source columns from the session only after current authorization. The current grant provider still owns authorization across a complete session restart.

### Session 13 paired IPC replay

The selected implementation is the one from #356, with the epoch controls from #413. Its current parent is #320 at `858aa72f558c613913e316db825606d739f484b6`. The alternate #353 lifecycle suite passed 12 tests in a separate checkout. The selected session suite retains its alternative's worker-loss and unconfirmed-withdrawal controls, plus scenes and the higher-epoch history. Both new regressions first failed on #413's original head and passed with the session repair. The corrected focused native, service and benchmark suites passed 50 Node tests and 26 Rust tests per profile.

The [raw paired profile](../../benchmarks/native/buffer-reuse-profile/session13-profile.json) used `33c0f78a5f1d46b9cff6204d5cf3b5cf8c0641bf`, Node 22.18.0, Rust 1.97.0 and an AMD EPYC 9V74 cloud CPU. The 483 checked answers were all correct. Each warm query reused the held geometry without retransmitting it. The [alternate replay](../../benchmarks/native/buffer-reuse-profile/session13-alternate.json) ran separately on `334e774c182498991f2ee1e0069e5a2d61b1e111`. Its separate workload definitions and shared-host scheduling preclude a head-to-head speed claim.

| Frozen workload | Native resend p50 / p95 | Held p50 / p95 | TypeScript p50 / p95 | Held speedup vs incumbent |
|---|---:|---:|---:|---:|
| 10,416 mesh faces | 4.27 / 12.08 ms | 2.69 / 11.71 ms | 2.52 / 8.06 ms | 0.93× |
| 101,376 mesh faces | 16.32 / 36.33 ms | 6.95 / 28.31 ms | 62.31 / 101 ms | 8.96× |
| 101,376 mixed mesh faces | 25.12 / 53.12 ms | 12.17 / 48.84 ms | 48.75 / 138 ms | 4.00× |
| 1,008,016 mesh faces | 151 / 260 ms | 52.07 / 77.70 ms | 642 / 1,093 ms | 12.33× |

At 101,376 faces, the sender's descriptor/hash stage was 1.45/4.27 ms, one payload copy 0.87/3.45 ms, control parse and validation 0.14/0.31 ms, native frame read and unpack 1.76/2.19 ms, and the topology kernel 4.38/9.29 ms. A measured pair of serialized held requests had p95 32.55 ms. These stage measurements include nested components. The receipt labels the remaining p50 residual for pipe and wake-up work. Cold and held native allocations averaged 569 and 426 calls, and 10,280,354 and 5,410,350 requested bytes per query. Retained checked geometry was 2,433,024 bytes and measured worker peak RSS was 17,358,848 bytes.

The [cold topology replay](../../benchmarks/native/buffer-reuse-profile/session13-cold-topology.json) runs the existing #227 measurement path for both frozen topology inputs. The 10k p95 was 12.17 ms with 0.62× median speedup against a 1× requirement. The 100k p95 was 23.60 ms with 2.15× against 3× and a reported worker peak of 14,340,096 bytes. Both missed their speed requirement. The cold manifest and limits stayed unchanged. Held performance at 10k also missed the independent #326 requirement of 3×. These results leave the current route as the fallback. On an eviction, a scoped session can resend once after current authorization. An authority loss prevents publication and the session does not respond through another path.

For the paired profile and controls, build the exact candidate using `(cd native && cargo build --release --locked -p sceno-ffi --all-targets)`, run `node bin/run.mjs scripts/native-buffer-bench.ts receipt.json`, and run `node bin/run-tests.mjs tests/native/buffer-session/session.test.ts tests/bench/native/buffer-reuse.test.ts tests/native/{worker,protocol}.test.ts tests/service/native.test.ts` with the supported product checkout. See #391 for the measured whole-sequence comparison.
