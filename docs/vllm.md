# vLLM on an NVIDIA card

Issue #235. vLLM runs in its own process on one card, which [the supervisor](native-supervisor.md) starts, confines and ends. It can answer several requests at once.

> **State: never run on a card, and vLLM itself was never installed here.** The starter, the adapter and all refusals are tested with a stand-in for vLLM. Every option, and vLLM's checks at the start of `serve`, were compared with the source of the pinned version by reading it. There is no measurement. Real models are refused, as everywhere here.

```sh
python3 -I ml/src/scenographist_ml/runtime/vllm_backend.py --probe
npm run --silent cli -- native --offline
```

The first says whether vLLM is installed, the second lists the cards, their drivers and memory.

## What can run it

| | Accepted |
| --- | --- |
| System | Linux on x86-64 |
| Card | One, `cuda:<number>`, compute capability 7.5 or later |
| Driver | 580 or later, which NVIDIA requires for CUDA 13 |
| Architecture | `llama`, `qwen2`, `qwen3`, text only, full attention |
| Weights | safetensors, 16-bit (`bf16`, `f16`) or 4-bit AWQ (`awq-4bit-g<group>`). The types and shapes of the tensors must match that name |

Anything else is refused with `HARDWARE_UNSUPPORTED` before a process starts. NVIDIA's compatibility packages for older drivers are not accepted.

## Limits

- **Memory of the card.** The cache has a fixed size: `(context x answers at once + 16 x (answers + 1)) x bytes per token`. Weights and cache must fit in what the profile declares, and that in the free memory of the card. vLLM needs some memory beyond this for its work, and nothing here can stop it from taking more: the profile must leave room, which only a measurement can show.
- **Start.** The type, the batch, the context and the cache size in the approved start must be the ones that the files and the profile need.
- **Batch.** Each answer has a lane, at most 64. A lane takes one request at a time. `stepTokens` limits the work of one step, and vLLM refuses requests beyond its queue. That limit counts a cancelled answer until vLLM has dropped it, so there is one more place for each lane.
- **Life.** The process starts with the first lane and ends with the last. A failure in one lane does not start another process.

## How the pinned version shares the card

Read in `vllm/v1/core/sched/scheduler.py`, `kv_cache_manager.py` and `block_pool.py` at the commit in `runtime.v1.json`. None of it was seen running.

| Question | What vLLM does | What follows here |
| --- | --- | --- |
| Batching | Each step first gives tokens to the answers that run, then lets waiting requests in while `stepTokens` and lanes are left. A long prompt is read over several steps | A long prompt slows other answers but does not stop them. Smaller steps help them and make the prompt slower |
| Paged cache | The cache is cut into blocks of 16 tokens when vLLM starts. Any free block fits any answer | A freed block is never too small, so the cache does not fragment. PyTorch's own memory for the work of a step can, and only a measurement shows that |
| Too little cache | vLLM takes the newest answer, frees all its blocks and later computes it again from the start | The cache holds every lane at full context, so by this reading it never comes to that. If it did, an answer would be slow, not wrong |
| Fairness | First come, first served. One answer never yields to another | Order is by arrival, inside one project. Between projects there is nothing to be fair about: they never share a process |
| Cancelling | The answer leaves the running list and its blocks are freed. A step already on the card is finished first | One step is the least a cancellation can take. The benchmark measures the real time |

## Nothing is shared between projects

- One process has one grant, and a grant has one project. Two projects never share a process.
- Prefix caching is off, also between requests of one project. The server reports how many tokens came from a cache, and any number but zero ends the request.
- Each request carries a salt from the project and the grant, in case caching is ever turned on.

## Other rules of the start

No code from a model folder, no plugins, no adapters, no download, no usage reports, no request logs, no TCP port. vLLM does log its statistics, which are totals without text, because it gives no timings without them. vLLM's internal connections stay inside the sandbox, which has no network. The settings beside the model cannot change how an answer is chosen. JSON answers are forced into the schema by xgrammar and checked again by the gateway.

A message with an unexpected id, a redirect, an error inside the stream or a second model in the list ends the request. A cancelled request closes its connection, and vLLM then stops working on it.

## Build the folder

It needs a whole Python 3.13 in a folder of its own, such as one from python-build-standalone.

```sh
bash runtimes/python-tree.sh <python folder> <new folder> runtimes/vllm/requirements.lock
```

Each package is fetched by its digest, none is built from source, and no index, token or option of the user is read. The last line is the digest for the grant. Two folders built with this script from a small lock file had the same digest. The full lock file was resolved but never installed.

vLLM also needs kernels from NVIDIA's FlashInfer. Without them it tries to fetch or build them at the start, which the sandbox prevents. They are fetched once, with `vllm download-kernels`, into the finished folder. They have no digest beforehand; the digest of the whole folder must be taken again after that step (`node runtimes/tree-digest.mjs <folder>`), and reviewed.

There is no container image. The folder and the sandbox take its place, and the folder holds no weights and no credential.

## Before it can run

1. A machine with a card that fits, and the approval to use it.
2. The no-weight worker with the device files of that card, to see that the sandbox lets CUDA work. The limit of 64 MiB for `/dev/shm` and `/tmp` may be too small for vLLM.
3. A review of the packages in the lock file.
4. All steps in [native admission](native-admission.md).

## Undo

Revert the commit. Nothing else uses these files, except that llama.cpp and MLX read their answers and settings through `chat-stream.ts` and `model-folder.ts`.
