# Geometry that a process keeps between questions (#326)

A question about 100,000 faces spends more time on moving and checking the faces than on counting them. So `sceno-native` can keep geometry that it has checked, and later questions name it.

**Nothing uses this by default.** `NativeRoute` and the stages in `contracts/native-compute/stages.v1.json` are as they were. The caller of `BufferSession` decides.

## How it works

1. `new Geometry(kind, sections)` copies the numbers of a mesh or of boxes. Nobody can change them afterwards. Changed geometry is a new `Geometry`.
2. The first question sends them with `buffer.keep`. The program checks them as for any question, keeps the checked form, and gives a name.
3. Every later question carries `held: {id, content, epoch, purpose}` in its text and no geometry. The frames, their MAC, the sequence and the digests of protocol v1 are the same. Whatever goes over is still hashed on both sides.
4. For another revision with the same content the program gives a second name, and nothing is sent.

`content` is a SHA-256 over the kind and the digests of the buffers. The caller and the program each work it out, and the two have to agree.

`mesh.digest`, `mesh.topology`, `mesh.solid` and `boxes.ask` take a name. For boxes the program also keeps its index. `scene.ask`, `layout.solve` and `glb.read` do not take one.

## Who may use a name

A name is not a right. It belongs to one account, project, scene, revision, snapshot, purpose, content and epoch. Each use says all of them again, and all have to fit.

| What is different | Answer |
|---|---|
| Account, project, scene or purpose; a name that was dropped, made up, or from another process | `NOT_FOUND`. The answer does not tell which |
| Revision, snapshot, content, or an older epoch | `STALE` |
| Content that was withdrawn | `WITHHELD` |
| A newer epoch | everything of that project is dropped first, so `NOT_FOUND` |
| Geometry and a name in one request, or a field that is not known | `MALFORMED_INPUT` |

- `BufferSession` asks the caller's `Rights` before each use, and again before it gives out the answer. If the epoch changed meanwhile, there is no answer (`STALE_RIGHTS`).
- `withdraw` holds from the call on. It stops the running question of that project, tells the program, and ends the program if that is not confirmed. It is remembered for the next process too.
- Names are for one process. They start with random digits that are new with each start. They are no paths, and nothing is written to a disk.

## When there is no room

At most 256 MiB, 64 names and 4,096 projects. What was not used for the longest time goes first. What a question is using stays until it is answered.

- If something was dropped, the session sends it again, once. A second `NOT_FOUND` goes to the caller.
- One geometry above 256 MiB is refused with `LIMIT_EXCEEDED`. Then ask with the whole geometry, as before.
- After a crash or a cancel that the program did not follow, the next question starts a new process and sends the geometry again.

The session never falls back to TypeScript by itself. A refusal is the answer, and the caller sees it.

## What it brings

Limits, inputs and seed are in [manifest.v1.json](../../benchmarks/native/buffers/manifest.v1.json), committed before the first measurement. TypeScript here is the fastest version that we have, not the reference: `fastTopology`, and a plain loop over the boxes. Each row has 20 rounds in random order after 3 to warm up, on a shared Xeon at 2.10 GHz with 4 cores. Milliseconds, p50 / p95. [Receipt](../../benchmarks/native/buffers/receipts/2026-12-28-shared-xeon.v1.json) with every single time.

| Row | TypeScript | Native, geometry sent | Native, geometry held | Times as fast as TypeScript | Limit: 3 | Bytes sent before | Bytes sent now |
|---|---|---|---|---|---|---|---|
| `topology-10k` | 1.87 / 4.70 | 2.19 / 5.18 | 1.60 / 2.00 | 1.17 | **not met** | 249,984 | 0 |
| `topology-100k` | 23.77 / 41.38 | 10.03 / 11.81 | 5.00 / 7.79 | 4.76 | met | 2,433,024 | 0 |
| `topology-1m` | 373.18 / 394.98 | 136.52 / 143.34 | 56.94 / 70.05 | 6.55 | met | 23,952,384 | 0 |
| `boxes-10648-ask-1` | 0.04 / 3.38 | 5.46 / 6.16 | 1.17 / 4.06 | 0.03 | **not met** | 553,792 | 96 |
| `boxes-10648-ask-10` | 0.35 / 0.59 | 5.67 / 36.89 | 1.28 / 4.57 | 0.27 | **not met** | 554,656 | 960 |
| `boxes-10648-ask-100` | 3.19 / 5.70 | 6.19 / 18.17 | 1.79 / 2.34 | 1.78 | **not met** | 563,296 | 9,600 |
| `boxes-97336-ask-1` | 0.69 / 1.01 | 47.05 / 93.55 | 1.61 / 2.86 | 0.43 | **not met** | 5,061,568 | 96 |
| `boxes-97336-ask-10` | 4.20 / 6.55 | 47.38 / 83.11 | 1.60 / 10.28 | 2.62 | **not met** | 5,062,432 | 960 |
| `boxes-97336-ask-100` | 33.30 / 67.63 | 49.38 / 75.37 | 2.31 / 5.42 | 14.41 | met | 5,071,072 | 9,600 |
| `boxes-1000000-ask-1` | 5.41 / 7.92 | 587.16 / 606.54 | 1.61 / 7.53 | 3.36 | met | 52,000,096 | 96 |
| `boxes-1000000-ask-10` | 38.45 / 48.00 | 557.30 / 577.99 | 1.67 / 2.64 | 23.03 | met | 52,000,960 | 960 |
| `boxes-1000000-ask-100` | 332.48 / 356.05 | 554.91 / 576.22 | 2.70 / 4.88 | 123.23 | met | 52,009,600 | 9,600 |

All answers were right. No geometry went over again, and the text of a request had at most 1,452 bytes.

**Decision: go for large geometry, no-go for small.** Six of twelve rows meet the limit, and the limit stays 3.

- An empty question takes 1.34 / 2.85 ms here. A question that TypeScript answers in less than about 4 ms can't be 3 times as fast in another process.
- `boxes-1000000-ask-1` is close to the limit. A trial run before gave 3.03.
- The bytes sent for boxes now are the questions themselves.
- For boxes TypeScript has no index. An index that is kept in TypeScript would answer small questions faster than any call to another process.
- The first question of all is slower than before, since keeping comes on top. Reuse pays from the second or third question on:

| Faces | Questions | Held, with the first transfer | Each with its geometry | TypeScript |
|---|---|---|---|---|
| 10,416 | 1 | 3.7 | 2.2 | 1.9 |
| 10,416 | 10 | 15.9 | 21.9 | 18.7 |
| 10,416 | 100 | 146.3 | 218.7 | 187.1 |
| 101,376 | 1 | 14.9 | 10.0 | 23.8 |
| 101,376 | 10 | 55.8 | 100.3 | 237.7 |
| 101,376 | 100 | 474.9 | 1,002.9 | 2,377.1 |
| 998,016 | 1 | 145.4 | 136.5 | 373.2 |
| 998,016 | 10 | 575.7 | 1,365.2 | 3,731.8 |
| 998,016 | 100 | 5,101.9 | 13,652.4 | 37,317.8 |

The last two columns are the median of one question times their number. The most memory of the process grew by at most 1.045 times between 1 and 100 questions; the limit is 1.1.

This does not change the result of #308 and #320. Their limit is for a question that brings its geometry, and it is still missed.

## Where the time of a first question goes

Each part timed alone with the same bytes, for 10,416, 101,376 and 998,016 faces. The parts overlap a little and do not add up to a question.

| Part | 10k | 100k | 1M | Still there with held geometry |
|---|---|---|---|---|
| SHA-256 of the caller | 0.16 / 0.23 | 1.52 / 1.68 | 16.06 / 20.38 | no |
| Document and MAC of the caller, with its digests again | 0.17 / 1.09 | 0.16 / 1.99 | 0.20 / 0.30 | smaller |
| One copy of the bytes, as the pipe makes several | 0.22 / 0.34 | 1.19 / 4.52 | 3.13 / 3.90 | no |
| Reading and SHA-256 in the program | 0.20 / 0.33 | 2.16 / 2.43 | 21.99 / 28.07 | no |
| Copy into numbers, and each one checked | 0.02 / 0.04 | 0.61 / 0.70 | 8.25 / 8.81 | no |
| Corners checked | 0.01 / 0.02 | 0.26 / 0.31 | 5.38 / 5.97 | no |
| The kernel | 0.41 / 0.45 | 3.67 / 4.49 | 61.57 / 66.38 | yes |
| Writing the answer | 0.01 / 0.01 | 0.01 / 0.02 | 0.01 / 0.01 | yes |

## Run it again

```bash
(cd native && cargo build --release --locked --all-targets)
```

```bash
cargo test --locked --manifest-path native/Cargo.toml -p sceno-ffi --test buffers
```

```bash
node bin/run-tests.mjs tests/native/buffer-session/session.test.ts
```

```bash
node bin/run.mjs scripts/native-buffers.ts
```

```bash
python3 scripts/native-mutants.py buffers/store.rs
```

The last one puts 19 faults into the store, one at a time. The tests notice each of them.

## Limits

- One machine, made-up meshes and boxes. Allocations were not counted; the memory of the process was.
- A cancel that comes just when the program keeps something can leave a copy that the session does not know of. It can't be used, and it goes when room is needed.
- A project that nobody asks about again keeps its geometry until room is needed, or until `withdraw` or `close`. Withdraw when a project is closed.
- Rights are only as current as `Rights` says.
- There is no shared memory, as [protocol.md](protocol.md) explains.
- No independent review yet.

## To go back

Do not use `BufferSession`. To remove it, revert the commits: the other operations and the frames did not change.
