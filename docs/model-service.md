# Model service

The one contract between the product and the models Scenographist runs itself, and a service that keeps it. It answers from fixtures only. Product issue #1169.

## The contract

`contracts/model-service/contract.v1.json` holds three closed schemas: a request, a response and a cancellation. `cases.v1.json` holds a valid request and response, changes that must be accepted or refused with a named code, exact answers for the scene tools, and a signature example.

The product keeps the same two files. Both repositories pin the same two SHA-256 values and run the same cases, so neither can change the contract alone. To change it, open one pull request in each repository with the same bytes. A change that an older reader would refuse needs a `v2`.

| Part of a request | Holds |
| --- | --- |
| Identity | `requestId`, `cancellationId`, issue and expiry time |
| Who | Account, project and session. The product authorised them before it signed |
| Scene | Scene id, base revision and digest of the frozen scene |
| Context | Every text the model may see, each with its kind and digest |
| Task | A category and which context item is the instruction |
| Model | Id and exact revision. There is no "latest" |
| Budget | Input and output tokens, time, memory and tool calls |
| Tools | Which read-only scene questions may be asked |
| Output | A closed JSON schema, as text, with its digest |

A response repeats the request id and the digest of the exact bytes received. It has a status, the output or a named error, usage, and evidence: whether a fixture or a model answered, the runtime, the profile digest, the digests of the context, and one receipt for each scene question. The product can work out each receipt again from its own scene.

## Who does what

| This service | The product |
| --- | --- |
| Checks the signature, lifetime, digests and budgets | Decides who may ask, and what it costs |
| Answers scene questions from the frozen scene in the request | Reads the live scene and freezes it |
| Returns a proposal | Checks the proposal against the current revision, validates the geometry, and commits it |

No field says "apply". The service has no address, key or binding for the product, so it cannot write to a scene.

## Rules worth knowing

- **Signature.** HMAC-SHA256 over the contract, direction, path, key id, time, nonce and body digest. A bad key, time, nonce or signature all give the same `401`. The response is signed with the request's nonce.
- **Replay.** A nonce works once. The same request with a new nonce returns the first answer without running again. The same id with other bytes is `REQUEST_ID_REUSED`.
- **Cancelling.** Only the account that asked can cancel. A cancellation that arrives before its request still counts. When every caller has hung up, the run stops, and the request may be sent again.
- **One at a time.** A second request gets `BUSY`. Queues belong to the product.
- **No fallback.** Another model or revision is `MODEL_NOT_SERVED`. After a protocol error or a timeout the runtime stays down until it is started again: `RUNTIME_DOWN`.
- **Text is data.** The prompt is one canonical JSON document. Text in a scene cannot add a tool, change the schema or raise a budget, because the service enforces those itself.

## Try it

```bash
node bin/run-tests.mjs tests/service/*.test.ts
```

## Limits

- No model runs. `evidence.kind` is always `fixture`, because the [gateway](runtime-gateway.md) refuses everything else.
- `server.ts` listens on a Unix socket or loopback only. A product Worker cannot reach it until an owner approves a deployment with a program beside it that carries the connection. That program is not written.
- Answers, nonces and cancellations are remembered in memory. After a restart, a request that is still in date could run a second time. It would only make a second proposal: the product commits one.
- Whether a model resists misleading text in a scene is not measured here. The tests show that it gains nothing if it does not.
- `scene.distance` is centre to centre. It is not a clearance or a safety check.
