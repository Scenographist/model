# llama.cpp adapter

`src/runtime/backends/llama-cpp/` lets the [gateway](runtime-gateway.md) talk to a llama-server that somebody else installed and started. Today it runs against a fake server only. Issue #41.

```bash
npm run --silent cli -- runtime-llama-cpp --offline --fixture
```

This replays a good answer, a malformed one and a timeout. It then shows that the same server is refused when nobody vouches for its files.

## Profile

The runtime profile names the server's `build_info`, the model id, all digests, the context, limits, memory and endpoint. Three more settings live in `settings.ts`: a digest of the server's launch arguments, an optional grammar and the tokenizer probes. The profile carries their digest in `backendDigest`, so one grant covers both documents.

## Handshake

No prompt is sent until all of this holds.

| Fact | Where it comes from |
| --- | --- |
| Server ready, model awake | `GET /health`, `GET /props` |
| Exactly one model, with the expected id | `GET /v1/models` |
| Build, chat template, context size, one slot | `GET /props` |
| No LoRA adapter, at any scale | `GET /lora-adapters` |
| Token ids for fixed public text | `POST /tokenize` |
| Digests of the executable, launch arguments, model file and tokenizer, and the quantization | A host attestation |

llama-server reports no digest of its executable or model file. Its model id is a path or an alias that anyone can choose. So the server alone can never prove its identity, and without an attestation the load ends in `IDENTITY_UNVERIFIED`. Nothing in this repository produces a real attestation yet.

The facts from `/props`, `/v1/models` and `/lora-adapters` are checked again before every prompt. If an earlier prompt was sent, the adapter first waits until the slot is idle.

## Requests

One non-streaming chat completion at a time. The prompt is first counted by the server with its chat template applied, and the answer must report that same count. A schema is sent as `response_format`; without one, the grammar is sent if there is one. The gateway then checks the answer itself, because a server-side constraint proves nothing.

`stop` and `length` are the only accepted finish reasons. A native tool call, hidden reasoning or more than one choice is a protocol error.

## Release

Unloading ends our session. It is confirmed when `GET /slots` shows the one slot idle or the server is asleep, and otherwise the gateway is quarantined. `/props` is read first, so that asking does not wake a sleeping server.

**Nothing here removes the weights from the server's memory, or our prompts from its caches.** The server keeps earlier prompts in RAM by default, and can be configured to keep them on disk, where they survive a restart. Clearing them is up to whoever runs the server.

## Compatibility

Taken from the [upstream server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) at commit `3eb48dc7`, read on 24 December 2026. Nothing has been tried against a running server of any version.

| Server feature | Here |
| --- | --- |
| One model, `--parallel 1` | Required |
| `/slots` (on by default) | Required; without it a release cannot be confirmed |
| JSON schema and grammar constraints | Used, never trusted |
| Router mode, several models or slots | Refused |
| Sleeping on idle | Refused while asleep |
| Streaming | Not implemented |
| Native tool calls | Not implemented; a tool call is JSON in the text |
| Images, audio, embeddings, reranking | Not implemented |
| API keys and TLS | Not implemented |

## Why no real server can be used

Every method refuses a transport that is not a fake. Activation refuses the backend as well, and refuses any profile whose format is `gguf`. Having a server on loopback changes nothing, and there is no flag. Real use needs all of these first:

1. A product contract that can approve a checkpoint and a runtime binary (product #614 and #615).
2. A signed grant for this purpose and the current generation.
3. A trusted way to measure the files behind the running process.
4. A host with measured, sufficient memory.
5. Explicit permission from the operator for that run.

## Limits

- The attestation is not tied to a process. The server could be replaced between the check and the request. The per-request check only catches a replacement that reports itself differently.
- The probes catch a wrong tokenizer only where it differs on the probe text.
- Closing the connection should stop the server's work. That is checked through `/slots` before the next prompt and at release, not at the moment of cancelling.
- Apart from 503, every error status is reported as `PROTOCOL_ERROR`, including lack of memory.
