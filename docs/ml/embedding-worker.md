# Offline embedding channel (#336)

The opt-in Python factory `scenographist_ml.retrieval.worker.hash_worker` binds one account, one project and a host-owned projection store to `retrieval.embed` v1. Use a fresh store per scope. The profile is `sceno-hash` revision 1 with 64 dimensions. Its digest is the encoder identity including NumPy version. The build field here identifies that baseline configuration only. It is insufficient for program attestation. Evidence is computed. No weights, learned rankings, agent registration or service configuration are involved.

The caller supplies canonical schema digests for `embed.request.v1` and `embed.reply.v1` from the request and reply objects in `contracts/native-compute/capabilities/retrieval-embed.v1.json`. Projection bytes travel in a single flat u8 buffer. A zero-row question still has a named tensor and an empty payload. The caller must validate identity, scope, shape, dtype, digests and current permission before releasing any results.

## Reproduce

From the repository root with the approved Python environment available and outbound networking denied, run

```sh
(cd ml && PYTHONPATH=src python3 -m unittest tests.retrieval.test_worker tests.retrieval.test_release tests.protocol.test_serve tests.protocol.test_vectors)
export SCENO_EMBED_PYTHON="$(python3 -c 'import sys; print(sys.executable)')"
export SCENO_EMBED_NUMPY="$(python3 -c 'import numpy; print(numpy.__version__)')"
node --test tests/retrieval/worker.integration.ts tests/retrieval/embedding.test.ts
```

The integration file is explicit so a Node-only environment does not appear to have verified a Python child. The fixture launcher in the test package fixes time to 1000 ms for the historical examples. Never use that clock for a live request. The case matrix covers both dtypes, an empty vector, cancellation before dispatch, a dropped source, malformed buffers, output bounds, profile and account isolation. Synthetic size checks use repeated text with different subjects and 1, 32 and 128 rows. They only exercise transport and shape.

## Deployment boundary

The host must handle scope, process confinement, memory limits, revocation delivery, worker disposal and a final release check. This fixture child has no live withdrawal control channel. Keep agent registration off until the separate #293 integration runs with those controls. To remove this experiment stop the child and revert this change. Preserve the release checks in #335.
