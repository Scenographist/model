# llama.cpp adapter

`src/runtime/backends/llama-cpp/` lets the [gateway](runtime-gateway.md) use llama-server. Issues #41 and #232. There are two ways, and they cannot be mixed up:

| | Fake server | Supervised server |
| --- | --- | --- |
| What answers | A function in this process | A process that [the supervisor](native-supervisor.md) starts, confines and ends |
| Profile format | `fixture` | `gguf` |
| State today | Runs in every test | **Refused: `REAL_MODEL_DISABLED` or `AUTHORITY_UNREVIEWED`.** The same path runs with a contract server that holds no model |

A server that somebody else started is always refused with `LIVE_BACKEND_DISABLED`.

```bash
npm run --silent cli -- runtime-llama-cpp --offline --fixture
npm run --silent cli -- runtime-llama-cpp --offline --probe /path/to/llama-server
```

The first replays a good answer, a malformed one and a timeout. The second asks a real binary for its version and devices, in the sandbox and with no model.

## From a file to an answer

1. [Admission](native-admission.md) allows this file, this build, this launch and this purpose.
2. The supervisor proves the sandbox, then opens and hashes the GGUF file.
3. `gguf.ts` reads the header from the open file. The quantization, context, chat template and tokenizer must be the ones in the profile, and the quantization must also agree with the types of the tensors. The architecture must be one of those below; the profile does not name it, and the profile must declare enough memory for the weights and the cache.
4. llama-server starts with the one argument list in `launch.ts`. The grant names its digest.
5. The handshake below. No prompt was sent until now.
6. The prompt is counted by the server, then sent. The answer streams.
7. The end of the session is the end of the process.

## Handshake

| Fact | Where it comes from |
| --- | --- |
| Server ready, model awake | `GET /health`, `GET /props` |
| Exactly one model, with the expected id | `GET /v1/models` |
| Build, chat template, context size, one slot | `GET /props` |
| No LoRA adapter, at any scale | `GET /lora-adapters` |
| Token ids for fixed public text | `POST /tokenize` |
| Digests of the program, launch, model file and tokenizer, and the quantization | The supervisor and `gguf.ts`; for the fake server, a made-up attestation |

llama-server reports no digest of anything, so it can never prove its identity alone. The facts from `/props`, `/v1/models` and `/lora-adapters` are checked again before every prompt.

## GGUF header

Our own reader, limited to version 3, 64 MiB of header, 4096 entries and 65536 tensors. It reads no weights. It accepts one whole model with:

- an architecture with plain full attention: `llama`, `qwen2`, `qwen2moe`, `qwen3`, `qwen3moe`;
- one chat template, and a tokenizer. The tokenizer digest covers every entry below `tokenizer.` but the template;
- tensors that lie one after the other and end where the file ends.

Split files, adapters, vision parts, sliding windows, several templates and unknown tensor types are refused, not guessed.

The cache needs `layers x kv heads x (key length + value length) x 2 bytes` for each token, at F16. Weights plus cache is a **lower bound**: compute buffers come on top and are only known once somebody measures them.

## Requests

One streamed chat completion at a time. A schema is sent as `response_format`; without one, the grammar of the settings is sent if there is one. The gateway checks the answer itself, because a constraint in the server proves nothing.

These end the session: a prompt count that differs from the one checked before, reused tokens of an earlier prompt, a native tool call, hidden reasoning, more than one choice, a finish reason other than `stop` or `length`, a part after the end, or no end.

A cancelled request closes the connection. The next prompt waits until `/slots` shows the slot idle.

## Runtime build

`runtimes/llama-cpp/runtime.v1.json` pins the source, and `runtimes/llama-cpp/build.sh` builds it from a clone:

```bash
git clone --depth 1 --branch v1.2.0 https://github.com/ggml-org/llama.cpp /tmp/llama.cpp
```

```bash
runtimes/llama-cpp/build.sh /tmp/llama.cpp /tmp/llama-build cpu
```

Two CPU builds of one clone into two folders of one machine had the same digest, `d0f3aeb5…`. A clone in another folder was not tried. Another compiler gives another digest, so the digest is taken on the machine that builds. Metal and CUDA were not built.

It is built without TLS, downloads, a web page or subprocesses. It cannot fetch a model or become a router: without a model file it ends.

## Devices

| Device | Arguments | State |
| --- | --- | --- |
| CPU, Linux x86-64 | `--device none` | The real binary was built, and it answered with a file of random numbers. No model was run |
| Apple Metal | `--device MTL0`, all layers on the GPU | Written from the source. Never built or run |
| NVIDIA CUDA | `--device CUDA0`, one card visible | Written from the source. Never built or run |

## Tested and simulated

| | |
| --- | --- |
| Real llama-server v1.2.0, CPU | Version, device list, every argument, a missing model file, in the sandbox |
| The same, with random numbers | Load, identity, token count, repeat, schema, cancel, full context, times, end. See below |
| Contract server, a real process | Start, handshake, streaming, schema, cancel, crash, memory limit, redirect, wrong template, end |
| Fake server | All other answers and failures |
| **Never tested** | Any model, its quality, speed or memory. Metal and CUDA. Running out of memory with real weights |

## Random numbers in the real server

```bash
node bin/run.mjs scripts/llama-random-run.ts /tmp/llama-build/bin/llama-server
```

`src/testing/random-gguf.ts` writes a 5.6 MB file in the shape of a small llama, filled with random numbers. The script runs it on the CPU, in the sandbox, and ends with 1 when any check fails. It is not part of the test suite, because CI has no llama-server.

- It is no way to run a model. It takes no model file and runs only bytes with the digest in the code.
- It first asks the gateway, which must refuse the file with `REAL_MODEL_DISABLED`. Then it uses the supervisor and the adapter directly, so **the approval path is not shown by it**.
- The owner approved this run for this file on the CPU of the development machine on 2026-12-27. A run on other hardware or with other weights needs its own approval.

Seen on 2026-12-27 with the pinned CPU build `d0f3aeb5…`, 4 threads of a Xeon at 2.10 GHz, the middle of 10 requests. **These times are those of a tiny file and say nothing about a real model:**

| Prompt | First text | Input | Output |
| --- | --- | --- | --- |
| 81 tokens | 4.6 ms | 22 041 tokens/s | 3 349 tokens/s |
| 1821 tokens | 143.8 ms | 12 774 tokens/s | 1 599 tokens/s |

Start 331 ms with the sandbox proof, peak 44 MiB, and the process was gone 13 ms after the end was asked for.

## Limits

- The probes catch a wrong tokenizer only where it differs on the probe text. The digest catches the rest.
- Error statuses other than 503 are all reported as `PROTOCOL_ERROR`.
- On CUDA, GPU memory is not watched by the supervisor. The server fails to start when the model does not fit, because `--fit off` forbids it to shrink anything.
- Images, audio, embeddings, tool calls in the server's own form, and more than one request at a time are not implemented.

## Undo

Revert the commit. The fake replay of #41 used the non-streaming route; nothing else depended on it.
