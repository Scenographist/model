# The channel between the control plane and native processes

Issue #222. The contract is `contracts/native-compute/protocol.v1.json`. This page explains it.

It is **not** the contract with the product. `contracts/model-service/contract.v1.json` is that one, and stays byte for byte as it is. The product never sees the frames described here.

| Part | TypeScript | Python | Rust |
| --- | --- | --- | --- |
| Frames and documents | `src/native/` | `ml/src/scenographist_ml/protocol/` | `native/crates/sceno-protocol/` |
| Role | Starts and stops the process, asks | Answers | Answers |
| Same vectors | `tests/native/protocol.test.ts` | `ml/tests/protocol/test_vectors.py` | `native/crates/sceno-protocol/tests/vectors.rs` |

## One conversation

1. The control plane starts the process with an empty environment (`sceno-native` gets one value, which tells glibc to keep up to 64 MB between requests) and writes a random 32-byte key to its input.
2. The process answers `ready`: its name, version, build, capabilities in order of name, and devices. If that is not what was expected, it is ended.
3. The control plane sends a `request`. The process sends one `response`. One request at a time; a second one gets `BUSY`.
4. A `cancel` may be sent at any moment, also before its request.
5. When its input ends, the process stops. Nothing outlives the control plane.

The process logs to stderr only. In Python, `print` goes there as well. In Rust, a handler must not write to stdout: it would break the frame, and the control plane would end the process.

## A frame

| Bytes | What |
| --- | --- |
| 0–3 | `SNC1` |
| 4, 5 | Type (1 request, 2 response, 3 cancel, 4 ready), then zero |
| 6–7 | Version, 1 |
| 8–11 | Length of the control document, at most 2 MiB |
| 12–15 | Number of buffers, at most 64 |
| 16–23 | Length of all buffers together, at most 1 GiB |
| 24–31 | Sequence number, from 1, one count for each direction |
| 32–63 | HMAC-SHA256 with the key over bytes 0–31 and the control document |

Numbers are little-endian. The control document follows, padded with zeros to a multiple of 64. Then come the buffers, each starting at a multiple of 64.

**The control document** is canonical JSON: sorted keys, no spaces, numbers as JavaScript writes them. Any other spelling is refused. It names the request, caller, scene revision, capability, profile, budgets, schemas and buffers. Unknown fields are refused.

**Large numbers are never JSON.** A buffer has a name, type (`u8` to `f64`), shape, strides, byte order, offset, length and SHA-256. Only tightly packed row-major buffers are allowed. The strides are there to be checked, not to be chosen.

**The MAC does not stop an attacker** who can already read the memory of the process. It finds damage, and a process that writes something else to its output.

## Who owns the bytes

| | |
| --- | --- |
| Request | The control plane keeps its buffers. The process gets its own copy, and may change it |
| Response | The process may forget its buffers once they are written. The control plane gets views of the bytes it received |
| Shared memory | None. See below |

## Errors

| Kind | Examples | What happens |
| --- | --- | --- |
| The channel is broken | `MAC_MISMATCH`, `TRUNCATED_FRAME`, `NOT_CANONICAL`, `BUFFER_DIGEST_MISMATCH` | The process is ended and never used again |
| The request has no result | `BUSY`, `CANCELLED`, `DEADLINE_EXCEEDED`, `INPUT_REFUSED`, `OUTPUT_TOO_LARGE` | A signed response with the code. The process goes on |
| The answer is not the one for this request | `RESPONSE_FOR_ANOTHER_REQUEST`, `PROFILE_MISMATCH`, a second answer, more than the budget | The process is ended. This is decided from the document, before memory is taken for its buffers |
| The process is gone or deaf | `WORKER_ENDED`, `WORKER_UNRESPONSIVE` | It is killed after a grace period. Nobody gets half an answer |

A request id stands for one request. The same id again gets `REQUEST_ID_REUSED`; the model service in front keeps answers for repeats. `maxMemoryBytes` is passed on and the peak is reported, but this channel does not enforce it. The sandbox does (#225).

Each response says what made it: `fixture`, `computed` or `model`. The control plane refuses a kind that it did not allow for this process. A software renderer is `software-gpu`, never `gpu`.

## Adding a capability

Write `contracts/native-compute/capabilities/<name>.v1.json` with the closed input and output schemas and the buffers. The owner of the capability owns the file. Kernels do not import the protocol: a small program connects the two.

```python
serve(Worker("sceno-planner", "0.1.0", build, "computed", {("scene.rank", 1): rank}))
```

```rust
serve_stdio(&Worker::cpu("sceno-geometry", "0.1.0", build).with("mesh.topology", 1, topology))
```

## The programs that do not use it

Three programs have a channel of their own. `tests/native/side-protocols.test.ts` asks all three the questions that the one protocol answers.

| | `sceno-index` and `sceno-retrieval` | `sceno-job` |
| --- | --- | --- |
| Form | One line of JSON in, one out. Raw bytes follow a line that announces them | One file in, one file out, then it ends |
| Caller | `NativeIndexProcess` in `src/index/native.ts`, one class for both | The product's agent, which takes jobs from its queue |
| Strict schema | Yes. An unknown operation or field ends the program | Yes. Exit code 2 and a code |
| Another version | The control side compares the contract in the greeting, and the digest of the program | The agent pins the digest of the bundle |
| Bytes | The index checks each file against its Git id. The search checks a SHA-256 of all vectors | The input has no digest here. The agent checks it |
| Too much | 16 or 64 MB a line, 1 MB a file, 512 MB of vectors, 64 MB an answer | 64 MB, 4 million numbers, 256 threads |
| Stopping | Only by ending the program. The next caller starts a new one and sends everything again | The same. A stopped job leaves no answer |
| Deadline | On the control side only | The agent's |
| Old rights | Each question names project, reader, commit and epoch, and all have to fit | It sees no rights. The agent decides |
| Canonical form, MAC, sequence | None | Not needed: one input, one answer |

**They stay apart for now.** The one protocol carries a question and forgets it. `sceno-native` can keep geometry between questions ([buffer-reuse.md](buffer-reuse.md)), but each question still says whose it is and in which revision. The index and the search hold a scope between questions, and that is why they are fast. Moving them would mean a new kind of state in the protocol, and it would repair nothing that a test shows broken. The job worker has to fit the product's agent, which starts programs with files.

A move becomes worth it when one of these is true: a search has to be stopped without losing its scope, another process than ours writes to the pipe, or a fourth program needs a scope.

The audit found three gaps, and their owner closed all of them: changed vectors are now refused, a program that greets with something else is ended, and a last line without its end is no request. The same file tests the first and the last. `tests/index/native.test.ts` tests the second.

## What it costs

Measured on 26 December 2026 with `node bin/run.mjs scripts/native-protocol-cost.ts`: 4 cores of an Intel Xeon at 2.1 GHz, Linux, Node 22.24.0. Median and 95th percentile of 20 runs, in milliseconds. The numbers are positions, three `f32` for each vertex.

| Vertices | JSON, write | JSON, read | Frame, write | Frame, read | One copy | There and back through Python |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | | | 0.3 / 0.8 | 0.3 / 3.7 | | 1.4 / 4.3 |
| 1,000 | 0.5 / 1.6 | 0.2 / 0.3 | 0.1 / 0.3 | 0.2 / 1.0 | 0.0 / 0.0 | 1.4 / 1.7 |
| 100,000 | 70 / 91 | 27 / 30 | 1.5 / 1.6 | 1.3 / 1.4 | 0.1 / 0.6 | 6.5 / 10.7 |
| 1,000,000 | 894 / 1,025 | 367 / 386 | 9.6 / 10.4 | 9.7 / 10.1 | 1.5 / 2.3 | 55 / 65 |

- A million vertices are 12 MB in a frame and 57 MB as JSON.
- Most of a frame's cost is SHA-256: 7.7 ms of 9.6 ms. A copy is 1.5 ms.
- So shared memory would save little, and it would let one side change what the other has already checked. **It is not used.** Look at it again only if a profile shows that copies are the limit.
- A call costs at least about 1.4 ms. Work that takes less in TypeScript should stay there.

These are times of the channel on one machine. They say nothing about how fast a kernel is.

## Tests

```bash
node bin/run-tests.mjs tests/native/protocol.test.ts tests/native/worker.test.ts
```

```bash
cd ml && PYTHONPATH=src python3 -W error -m unittest tests.protocol.test_vectors tests.protocol.test_serve
```

`SCENO_NATIVE_FIXTURE=<program>` runs the process tests against another program, for example the Rust one from `cargo build --example fixture`.

The vectors hold good frames, damaged frames, wrong shapes, overflows, bad UTF-8, wrong MACs and sequence numbers. Each language also flips every bit of one frame and has to notice each time. The canonical text and signatures of the product's own contract cases are among them. The process tests cover a crash, a deaf process, rubbish on the output, cancelling during work, and a parent that goes away.

`scripts/native-vectors.ts` compares the vectors with what TypeScript makes now. With `--write` it makes them again; that is a change of the contract.

## Limits

- One request at a time for each process. More at once means more processes.
- Not tested on macOS or Windows.
- A change of the frame or of a field needs version 2. Both sides then have to know both versions for a while.

## Rollback

The service reaches native programs only through `src/native/route.ts`. Set a capability to `off` in `contracts/native-compute/stages.v1.json` and nothing uses the channel for it. Then the commit can be reverted.
