# Native geometry transfer across a sequence

[#391](https://github.com/Scenographist/model/issues/391) compares complete sequences of 1, 10 and 100 read-only queries after the [buffer lifecycle repair](buffer-reuse.md). The existing service route remains the default. The experiments use an unmodified release worker and synthetic geometry on a shared CPU host.

## Replay and gate

The [frozen manifest](../../benchmarks/native/buffer-sequences.v1.json) records the cases, thresholds and seeds. Each round measures each applicable path in a seeded randomized order. It times program verification, cold worker start, permission checks, serialization, geometry intake, queries, witness decoding and release. The existing TypeScript box grid includes construction. The suite compares complete native topology fields with the counted frame geometry, box overlap IDs and contact against a separate flat scan, and revision-bound scene results with the existing direct worker. Each case and seed also withdraws the old revision at an epoch change, demands a refusal from its handle, and checks the new revision. Mesh topology supports one question per native request. Box and scene requests can carry a compatible group. A batch-shaped single request appears in the receipt as a timing control.

Development seed `391` chooses the lowest measured median among eligible paths, including the direct baseline. Verification seed `1391` can veto that choice. Both seeds must have sufficient samples and zero wrong or stale answers. A single query may add up to 5% to direct p95. A repeated sequence must save at least 5% of the paired median wall time. The 10k and 100k cases, the two extra box distributions and the scene case use 20 rounds per seed. The million-element cases use three rounds and their p95 is unavailable. The [#326 warm and #227 cold limits](buffer-reuse.md#session-13-paired-ipc-replay) apply independently.

## Dispatch boundary

`dispatchReadOnly` accepts an explicit group of at most 100 compatible questions within 128 MiB of tensor input for coalescing. A compatible group shares its account, project, scene, revision, snapshot, purpose, epoch, capability and canonical geometry digest. The group uses the earliest deadline. Each answer goes back to its original position after another authorization and cancellation check. Mixed, unreviewed and single-item batch groups use the direct path. A lost worker or wrong witness count rejects the affected group. The approved callback can be built with `measuredApproval` from a table reviewed for the exact workload, geometry size, capability and group length. The caller classifies each question from checked geometry and query semantics. A group of more than one question against the same immutable binding provides the observed reuse for this policy. No service entry point installs that callback.

## Session 13 results

Across 54 rows on both seeds, the replay checked 106,116 answers with zero mismatches. All 18 workload-and-seed churn controls refused the old revision and checked its replacement. The 100k mesh at 100 queries saved 42.8% in the verification seed's paired median. The middle 90% of observed paired ratios ranged from 0.40 to 0.81. At 10k and 100 queries the held p50 improved while p95 rose from 379 to 511 ms. This row meets the frozen repeated-query criterion and carries substantial tail uncertainty. Batching cut the 100k box sequence to 75 ms p50 and the scene sequence to 17 ms p50. The TypeScript grid was faster than every native overlap path in these synthetic box cases. Million-element sequences completed on both seeds, with p95 unavailable and direct remaining the review outcome for those rows.

For 100 queries on the verification seed, 100k topology sent 243,302,400 tensor bytes by resend and 2,433,024 by holding. Peak worker RSS was 14,438,400 and 13,209,600 bytes, respectively. The 100k box paths sent 539,889,200 bytes by resend and 5,408,396 in either one batch or a held sequence. Resend spent 534,480,804 bytes on repeated geometry. The held caller retained 5,398,796 bytes and the worker held 11,628,176 bytes including its prepared representation. One million boxes sent 5,200,009,600 aggregate tensor bytes by resend and 52,009,600 by batch. Peak worker RSS was 239,620,096 and 187,580,416 bytes. The paired profile in [#326](buffer-reuse.md#session-13-paired-ipc-replay) separately reports allocator counts and stage costs.

The [nine raw receipts and detailed summary](../../benchmarks/native/buffer-sequences/) preserve both seeds, the scope fixtures' digests, the complete timing distribution, the observed 5th–95th percentile range of paired ratios where available, and separate transport, caller and worker memory measurements. Boxes and scenes ran from clean source `40f923deda99d1601cc0e198812c2f179fb3e91d`. The final mesh replay ran from clean source `d371eb420f7d6a1c160bd9a9006ae2813d7549bb` with the full topology field oracle. Both used worker SHA-256 `a8b49d5305f3e499c91c5879cf4fb67b930967a4c720555e31753eef7e8d6027`, manifest digest `810a32613e59cdcbef30e1bba251eef5b09add4b021703ef80b13e30ad529efa` and locked Rust dependency SHA-256 `652167bac4a89191e29807721e34d66531cdd17ffcdcfff49deedca7ac3480e7`. The manifest was frozen in `f6a54356d30388f4bc7677530c7e1a07db770025` with file SHA-256 `9e9f0e7dfce4fe1a17e68e62a9b938eb5b1d822f95d19629c02b2c5d4721f8d0`.

The table gives verification-seed sequence latency in milliseconds. Review candidates also cleared development. Any change to the default requires a separate review and main verification.

| Workload | Count | Verify direct p50 / p95 (ms) | Verify held p50 / p95 (ms) | Verify batch p50 / p95 (ms) | Verify indexed p50 / p95 (ms) | Candidate for review |
|---|---:|---:|---:|---:|---:|---|
| mesh-10k | 1 | 11.89 / 19.14 | 13.97 / 20.00 | — | — | direct |
| mesh-10k | 10 | 39.05 / 72.21 | 34.31 / 45.45 | — | — | held |
| mesh-10k | 100 | 252.94 / 378.81 | 183.10 / 510.90 | — | — | held |
| mesh-100k | 1 | 28.26 / 59.00 | 36.42 / 98.97 | — | — | direct |
| mesh-100k | 10 | 148.65 / 256.36 | 104.10 / 164.19 | — | — | held |
| mesh-100k | 100 | 1285.43 / 1599.29 | 769.41 / 1016.22 | — | — | held |
| mesh-1m | 1 | 185.42 / — | 205.82 / — | — | — | direct |
| mesh-1m | 10 | 1409.93 / — | 699.71 / — | — | — | direct |
| mesh-1m | 100 | 15885.65 / — | 6500.83 / — | — | — | direct |
| boxes-10k | 1 | 100.21 / 210.31 | 71.63 / 193.41 | 74.12 / 166.24 | 1.08 / 2.21 | held |
| boxes-10k | 10 | 284.17 / 500.77 | 156.69 / 358.34 | 59.90 / 196.42 | 1.53 / 8.96 | batch |
| boxes-10k | 100 | 2080.51 / 3160.04 | 807.55 / 1246.38 | 63.61 / 196.35 | 2.29 / 8.65 | batch |
| boxes-100k | 1 | 110.75 / 217.14 | 162.31 / 275.30 | 118.20 / 271.62 | 14.68 / 41.11 | direct |
| boxes-100k | 10 | 619.27 / 843.43 | 126.43 / 203.42 | 90.82 / 257.80 | 14.66 / 42.33 | batch |
| boxes-100k | 100 | 4863.72 / 5833.04 | 261.99 / 368.86 | 74.88 / 107.43 | 12.68 / 59.99 | batch |
| boxes-1m | 1 | 837.93 / — | 875.10 / — | 938.88 / — | 182.75 / — | direct |
| boxes-1m | 10 | 5767.66 / — | 885.96 / — | 591.65 / — | 125.78 / — | direct |
| boxes-1m | 100 | 69425.19 / — | 1085.99 / — | 749.57 / — | 304.16 / — | direct |
| boxes-clustered | 1 | 24.13 / 44.94 | 28.52 / 57.62 | 28.06 / 44.33 | 0.84 / 1.73 | direct |
| boxes-clustered | 10 | 81.74 / 107.96 | 40.26 / 62.49 | 29.65 / 49.16 | 0.89 / 2.23 | batch |
| boxes-clustered | 100 | 639.67 / 825.29 | 136.84 / 181.98 | 23.32 / 43.25 | 0.96 / 1.72 | batch |
| boxes-rails | 1 | 24.28 / 53.56 | 29.40 / 47.56 | 24.80 / 42.59 | 1.09 / 1.96 | direct |
| boxes-rails | 10 | 85.46 / 154.88 | 39.95 / 73.23 | 29.23 / 51.07 | 1.30 / 2.29 | batch |
| boxes-rails | 100 | 630.58 / 750.50 | 154.94 / 181.91 | 25.30 / 38.53 | 1.76 / 3.20 | batch |
| scene-revision | 1 | 17.17 / 41.38 | 23.16 / 42.42 | 19.92 / 36.18 | — | direct |
| scene-revision | 10 | 46.43 / 115.06 | 31.62 / 66.33 | 17.11 / 37.37 | — | batch |
| scene-revision | 100 | 246.82 / 673.55 | 144.60 / 340.28 | 16.98 / 27.48 | — | batch |

## Reproduce offline

Use the supported product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` with its locked dependencies and the repository's Node and Rust toolchains. The tested host was a shared AMD EPYC 9V74 cloud CPU, with four logical CPUs visible to Node, Linux `6.18.64`, 35,743,723,520 bytes of host memory, Node `22.18.0` and Rust `1.97.0`.

```sh
npm run check
node bin/run-tests.mjs tests/native/buffer-dispatch.test.ts tests/native/buffer-session/session.test.ts
(cd native && cargo build --locked --release -p sceno-ffi)
(cd native && cargo test --locked -p sceno-ffi)
node bin/run.mjs scripts/bench-buffer-sequences.ts --offline --out=/tmp/native-buffer-sequences.json
node bin/run.mjs scripts/buffer-sequence-report.ts /tmp/native-buffer-sequences.json
```

Use `--only=mesh-10k,mesh-100k,mesh-1m` to repeat only the mesh families. The report can also read multiple files from the same manifest with disjoint rows. Its final JSON line contains per-seed setup, release, first and later query p50/p95. Whole-sequence time includes teardown. The held path starts the worker and loads its geometry on the first query. Tensor bytes exclude control framing. Repeated geometry bytes count the full geometry tensor intake after the first one. Frozen caller source bytes and retained worker tensor bytes describe separate copies. Child RSS is the Linux process high-water mark. Caller RSS is sampled after the sequence and includes the ongoing benchmark process and fixtures. Times from this shared host are screening evidence for further review.

To roll back an opt-in caller, withdraw its approved table or omit its approval callback. The benchmark and helper may also be reverted together without changing native buffer or scene contracts.
