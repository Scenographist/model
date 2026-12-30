# Offline embedding channel (#336)

The opt-in Python factory `scenographist_ml.retrieval.worker.hash_worker` binds one account, one project and a host-owned projection store to `retrieval.embed` v1. Use a fresh store per scope. The profile is `sceno-hash` revision 1 with 64 dimensions. Its digest is the encoder identity including NumPy version. The build field here identifies that baseline configuration only. It is insufficient for program attestation. Evidence is computed. No weights, learned rankings, agent registration or service configuration are involved.

The caller supplies canonical schema digests for `embed.request.v1` and `embed.reply.v1` from the request and reply objects in `contracts/native-compute/capabilities/retrieval-embed.v1.json`. Projection bytes travel in a single flat u8 buffer. A zero-row question still has a named tensor and an empty payload. The caller must validate identity, scope, shape, dtype, digests and current permission before releasing any results.

## Reproduce

From the repository root with the approved Python environment available and outbound networking denied, run

```sh
(cd ml && PYTHONPATH=src python3 -m unittest tests.retrieval.test_worker tests.retrieval.test_release tests.protocol.test_serve tests.protocol.test_vectors)
export SCENO_EMBED_PYTHON="$(python3 -c 'import sys; print(sys.executable)')"
export SCENO_EMBED_NUMPY="$(python3 -c 'import numpy; print(numpy.__version__)')"
node --test tests/retrieval/worker.integration.ts tests/retrieval/embedding.test.ts tests/retrieval/embed-worker.test.ts
```

The integration file is explicit so a Node-only environment does not appear to have verified a Python child. The fixture launcher in the test package fixes time to 1000 ms for the historical examples. Never use that clock for a live request. The case matrix covers both dtypes, an empty vector, cancellation before dispatch, a dropped source, malformed buffers, output bounds, profile and account isolation. Synthetic size checks use repeated text with different subjects and 1, 32 and 128 rows. They only exercise transport and shape.

## What stays in memory

Texts stay only while they are worked on. After each answer, refusal or cancellation the worker keeps vectors and no text, under the digest, epoch and end of the projection they came from. The request loop also lets go of the last question and answer before it waits. Kept vectors take at most 256 MB. Python doesn't overwrite freed memory, so this says what the process holds on to and not what a memory dump could still show.

A withdrawal reaches a warm worker in one of three ways: a request with a higher epoch (a question alone is enough), a new projection without the record, or the end of the process. `src/retrieval/embed-worker.ts` (#285) uses the last one, which leaves nothing. A request that is refused because its rights ran out removes the vectors as well. While no request comes, nothing is swept, so the host ends an idle worker.

## Deployment boundary

The host must handle scope, process confinement, memory limits, revocation delivery, worker disposal and a final release check. The fixture child has no channel for news of a withdrawal. `EmbedProcess` in `src/retrieval/embed-worker.ts` does without one: it ends the process.

## The consumer

`EmbedProcess` holds one process for one project and is off until somebody makes one. For each request it

1. checks permission at enqueue, remembers the withdrawal generation and rights epoch, then checks them again before reading the texts;
2. asks again before anything is sent, and twice before a vector is given out;
3. refuses the result if rights, epoch or time changed meanwhile, or if the answer is not exactly what was asked for.

`withdraw()` counts at once: nothing that began before it is given out. It resolves when the process is gone. The process also ends when a right to its vectors runs out, after 5 minutes without work, and after any answer that was wrong. `start` is given by the host, which chooses the confinement. The integration test uses bubblewrap: no network, no capabilities and nothing to write to. It could still read other files, so a real host has to show it less.

Measured on 28 December 2026 with Node 22.24, Python 3.13.18 and NumPy 2.5.5 on a shared machine with 4 cores: 0.14 s until the first answer. With records of 60 words each, all different:

| Records | Vectors | Computed | Reused, middle of 20 | Reused, 95% |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 256 B | 6 ms | 3 ms | 7 ms |
| 32 | 8 KB | 12 ms | 7 ms | 8 ms |
| 128 | 33 KB | 45 ms | 23 ms | 31 ms |

This is transport and arithmetic. It says nothing about a trained encoder, and none is admitted (#219). `model.embed` stays unavailable to agents. To remove the experiment, stop using `EmbedProcess` and revert this change. Keep the release checks of #335.
