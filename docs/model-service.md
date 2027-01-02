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
- **Replay.** A nonce works once. The same request with a new nonce returns the first answer without running again while the process, request and runtime grant remain current. A cancellation also withholds an already completed answer. The service checks after recording the nonce and before signing, so a refusal contains no proposal or tool evidence. The same id with other bytes is `REQUEST_ID_REUSED`.
- **Cancelling.** Only the account that asked can cancel. A cancellation that arrives before its request still counts. When every caller has hung up, the service asks the runtime to stop. With a durable claim, reconcile the outcome before submitting new work.
- **One at a time.** A second request gets `BUSY`. Queues belong to the product.
- **No fallback.** Another model or revision is `MODEL_NOT_SERVED`. After a protocol error or a timeout the runtime stays down until it is started again: `RUNTIME_DOWN`.
- **Text is data.** The prompt is one canonical JSON document. Text in a scene cannot add a tool, change the schema or raise a budget, because the service enforces those itself.

## After a restart

A service with a `replay` store writes each step to one private file before it goes on. Only a fixture may run without one: everything else refuses to start with `STORE_REQUIRED`.

| Step | On disk before |
| --- | --- |
| The nonce and the claim, in one line | the runtime is asked |
| How the run ended | the answer is sent |
| A cancellation | it is accepted |

The product then gets one of these, signed, with status 409. Its adapter treats every one as unavailable, so nothing is committed.

| Code | Meaning | What to do |
| --- | --- | --- |
| `OUTCOME_UNKNOWN` | The service ended while it ran | Never repeat it by itself. A person or the product decides on a new request |
| `ALREADY_COMPLETED` | It was answered. The answer is not kept | If the product has no result, send a new request |
| `ALREADY_FAILED`, `ALREADY_CANCELLED` | It ended without a result | The same |

A durable claim survives caller disconnect. If the run was cancelled after the caller left, a retry with a fresh nonce returns `OUTCOME_UNKNOWN` and the operator can reconcile it. A completed outcome stays completed if settlement succeeded. The in-memory development fixture still allows a disconnected request to be sent again.

`503 STORE_DOWN` means that a line could not be written, for example because the disk is full. From then on the service takes no work and its health is `down`. If settlement could not be confirmed, the service withholds the answer. Reopen the store and reconcile the recorded claim before submitting new work.

**What is in the file.** SHA-256 digests of ids and requests, times and states. No account, id, prompt, scene, answer or key. A digest of an account with a request id can be looked up by somebody who knows both.

**How long.** A nonce for two minutes, a request until one minute after it expires, a cancellation for twelve minutes. The file is shortened by itself, and only what has expired is dropped.

**The clock.** Time never goes back here. If the clock of the machine does, by more than a minute, all messages get `401` and health is `down` until it has caught up. Otherwise an old signature would look fresh again.

**What it costs.** Measured with a fixture and no model, 2,000 requests one after the other, on a 4-core Xeon virtual machine at 2.1 GHz with ext4 and Node 22.24. Another disk gives other numbers: `node bin/run.mjs scripts/service-replay-bench.ts 2000 <folder>`.

| | p50 | p95 | File |
| --- | --- | --- | --- |
| In memory | 0.77 ms | 1.31 ms | none |
| With the store | 1.76 ms | 2.94 ms | 863 bytes for each request, read again in 144 ms |

### Recovery

1. Look at the file. This changes nothing: `npm run --silent cli -- service-replay --offline --file <path>`. `unresolved` names what to compare with the product. `key` is the SHA-256 of `["<account>","<request id>"]`.
2. After a crash, make sure that the old process has ended. Then open the store with `takeOver: true`. An old process that still lives stops at its next write.
3. `STORE_DAMAGED` or `STORE_MISSING`: keep the file, wait 13 minutes from the last request, then start with a new file (`create: true`). By then every request of the old one has expired.

An older copy of the file must not be put back. It would verify, and what it lacks could run again within those 13 minutes.

## Try it

```bash
node bin/run-tests.mjs tests/service/*.test.ts tests/service/replay/*.test.ts
```

## Limits

- No model runs. `evidence.kind` is always `fixture`, because the [gateway](runtime-gateway.md) refuses everything else.
- `server.ts` listens on a Unix socket or loopback only. A product Worker cannot reach it until an owner approves a deployment with a program beside it that carries the connection. That program is not written.
- Answers are kept in memory only. After a restart the product gets a refusal for a request that ran before, and has to look at its own records or send a new request.
- One host and one process. Two hosts with two files can each run the same request once. That needs a shared store, which nobody has decided on.
- Whether a model resists misleading text in a scene is not measured here. The tests show that it gains nothing if it does not.
- `scene.distance` is centre to centre. It is not a clearance or a safety check.
