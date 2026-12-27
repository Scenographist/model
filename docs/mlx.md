# MLX on Apple silicon

Issue #234. A model on MLX runs in its own process, which [the supervisor](native-supervisor.md) starts, confines and ends.

> **State: never run on a Mac.** The worker, its protocol and all refusals are tested on Linux with a stand-in for the MLX library. There is no measurement. Real models are refused, as everywhere here.

```sh
python3 -I ml/src/scenographist_ml/runtime/mlx_backend.py --probe
npm run --silent cli -- native --offline
```

Both say whether this machine can run MLX. On anything but macOS with Apple silicon the answer is no, with the reason. MLX has builds for Linux too; they are not accepted here. Nothing falls back to the CPU, to another runtime or to a hosted service.

## Parts

| File | What it does |
| --- | --- |
| `ml/src/scenographist_ml/runtime/mlx_backend.py` | The worker. It needs only Python 3.11; MLX is imported when a model is loaded |
| `src/runtime/backends/mlx/native.ts` | Checks the settings beside the weights, builds the launch, refuses other machines |
| `src/runtime/backends/worker/backend.ts` | The protocol between the two |
| `runtimes/mlx/runtime.v1.json`, `requirements.lock` | The pinned versions, and every package with its digests |

## Before a model is loaded

- The model folder holds only `config.json`, `tokenizer.json`, `tokenizer_config.json`, `chat_template.jinja`, the weights and three optional files. Any other file refuses.
- The architecture is `llama`, `qwen2` or `qwen3`, with full attention. Vision parts, sliding windows, foreign quantizations and settings that differ by layer are refused.
- The names, types and shapes of the tensors must say the same as the settings: every weight has the stated bits and group size, or the stated 16-bit type. MLX-LM takes the bits from the shapes, so a mixed model would otherwise run under a wrong name.
- `head_dim` is needed for `qwen3` and refused for `qwen2` when it differs, because MLX-LM ignores it there.
- Quantized weights need a conversion in the grant, made by the same MLX-LM version. An older conversion is stale and refused.
- The chat template is in one place. After loading, the worker compares the template that MLX-LM will really use with the profile.
- Weights and cache must fit in the memory that the profile declares, and that must fit in the working set that Metal recommends.

The cache needs `layers x kv heads x head size x 4 bytes` for each token. It is new for each request, so nothing of an earlier prompt can be in it. It never forgets tokens: MLX-LM's rotating cache is refused.

## Answers

- One at a time, streamed, at temperature 0.
- **MLX-LM cannot force an answer into a schema.** The worker says so (`structuredOutput: false`), and the gateway checks each answer against the schema.
- A stop text is cut off, also when it arrives in pieces.
- A cancelled request ends within one token, or within 512 tokens while the prompt is read.
- Lack of memory is reported as `OUT_OF_MEMORY`. No error text leaves the worker, because it can hold a prompt or a path.
- Each answer carries its times and its peak memory. The first load of a file is a cold start, and a second start soon after is a warm one, because the system still has the file in memory. The [benchmark](hardware-benchmarks.md) records them apart.

## Tested and simulated

| | |
| --- | --- |
| The worker on Linux, in the sandbox, over a stand-in | Tested: protocol, streaming, stop, cancel, wrong template, wrong version, lack of memory, revoked permission |
| Import and probe with no MLX installed | Tested |
| The functions of MLX 0.33.0 and MLX-LM 0.32.2 that the worker calls | Their names and arguments were compared with the installed packages, on Linux, with no model |
| Metal, the macOS sandbox, unified memory, any speed | **Not tested.** This needs a Mac, and an approved model |

## To run it on a Mac

1. Take a whole Python 3.13 for Apple silicon in a folder of its own, and run `bash runtimes/python-tree.sh <python folder> <new folder> runtimes/mlx/requirements.lock`. The last line is the digest for the grant. The lock file was resolved for macOS 15 and later, and never installed.
2. `native --offline` must show the Apple chip and the sandbox. The no-weight worker (`--fixture`) must run: this is the first test of the macOS sandbox rules.
3. All steps in [native admission](native-admission.md).

## Undo

Revert the commit. Nothing else imports the worker.
