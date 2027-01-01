# Comparing and choosing runtimes

Issue #247. Which runtime should answer a request, and what was measured to know that.

> **State: nothing real was measured.** The driver, the selection and the pool of loaded models are tested with stand-ins that hold no model. On the machine used for this work, every real cell is `unsupported` or `blocked`.

```sh
npm run --silent cli -- runtime-bench --offline            # what could be measured here
npm run --silent cli -- runtime-bench --offline --fixture  # the driver, over stand-ins (about 15 seconds)
```

## Devices and formats

| Runtime | Device | Weights | Answers at once | Forced JSON | Run so far |
| --- | --- | --- | --- | --- | --- |
| [llama.cpp](llama-cpp.md) | CPU | GGUF | 1 | Yes | The real program, with random numbers instead of a model |
| llama.cpp | Apple Metal, NVIDIA | GGUF | 1 | Yes | Never |
| [MLX-LM](mlx.md) | Apple Metal | safetensors, 16-bit or MLX quantized | 1 | No, checked afterwards | Stand-in only |
| [vLLM](vllm.md) | One NVIDIA card | safetensors, 16-bit or 4-bit AWQ | Up to 64 | Yes | Stand-in only |

## What is measured

The matrix is 4,096, 16,384 and 32,768 tokens, prompt and answer together, with one and two requests at once. The driver uses the same gateway that would serve the model, so every runtime is timed by the same clock, from outside.

| Measured | How |
| --- | --- |
| First and repeated start | Time until all lanes are ready. The files may still be in the memory of the system, so the first one is not proven to be cold |
| First text | Until the first piece of text arrives |
| Reading rate | Prompt tokens over the time to the first text. This is lower than the runtime's own figure |
| Writing rate | Answer tokens after the first, over the rest of the time |
| Cancelling | From the request to stop until the runtime confirmed that it did |
| Memory | The most that the process and its children held. The memory of a separate graphics card is not in it |
| Failures | Every attempt that gave no answer, by code |

The 50th and 95th percentile are given, the latter from 20 samples on. No prompt is used twice in a cell. A prompt that turns out too long is made shorter, and the smallest one is in the receipt. Heat, power and quality are not measured here.

Each cell has one state, and a reason unless it finished:

| State | Meaning |
| --- | --- |
| `measured` | A real, admitted model on real hardware |
| `synthetic` | It ran, but something was a stand-in |
| `unsupported` | This machine or runtime cannot do it |
| `blocked` | It might, but nobody allowed it, or a smaller size ran out of memory |
| `failed` | It was allowed and did not finish |

Two runtimes are compared only when weights, tokenizer, template, quantization, device, context, concurrency and the effective output cap are the same. A GGUF file and an MLX conversion of one model are different weights, so they are listed side by side with no ratio.

## How a runtime is chosen

`selectRuntime` first removes every option that has any of these problems, and names them all:

- no valid grant for this project, purpose and machine, or a real model while no authority is reviewed;
- the profile is not the build that the [model router](model-registry.md) judged, or the router refuses it for quality, licence or integrity;
- too little context, output, lanes or free memory, or no forced JSON where that is needed;
- no measurement of this exact grant, profile, start, device and context, with at least the requested output cap and concurrency, on this machine, from the last 30 days;
- a receipt with missing scope fields, incomplete metrics, a changed digest, a failed request or an evidence class that disagrees with the profile. Older receipts that omit the grant digest or effective output cap need a new run to qualify;
- too slow to start, to write or to stop, too large, or over the time for the task. The slow end counts for starting and stopping: the 95th percentile, or the slowest of fewer than 20.

Among eligible options, the lowest estimated completion time wins. The estimate adds first-load time for a cold runtime, median time to first text and the requested output budget at the measured median decode rate. When times tie, lower observed process RSS wins, followed by option ID to make the decision reproducible. Verified model size remains an input to admission and memory fit. If no option qualifies, selection abstains.

The estimate covers latency and process memory observations. Monetary cost, energy and accelerator memory need separate measurements. Available timing values must be nonnegative and decode rate and peak process RSS must be positive.

## Reproduce the current qualification checks

```bash
npm run --silent cli -- runtime-llama-cpp --offline --probe /path/to/llama-server
python3 -I ml/src/scenographist_ml/runtime/mlx_backend.py --probe
python3 -I ml/src/scenographist_ml/runtime/vllm_backend.py --probe
npm run --silent cli -- runtime-bench --offline
npm run --silent cli -- runtime-bench --offline --fixture
```

On the Linux x86-64 Cloud host, the confined llama-server CPU probe returned build `b1-7b923e6`, an empty accelerator list and no model. CPU model evaluation is blocked by the Product pin and unreviewed admission authority. Metal is unavailable on this host for both llama.cpp and MLX. CUDA is unavailable for both llama.cpp and vLLM. The MLX and vLLM stand-ins exercise the Python worker and starter protocols through actual confined subprocesses. Device behavior, model load, inference throughput, model-quality outcomes and accelerator memory remain unmeasured.

## Loaded models

- A loaded model belongs to one grant, and so to one project. Another project gets its own process or a refusal.
- There is a memory budget for each device. Room is made by unloading what nobody uses, the oldest first. Nothing in use is stopped for another request.
- A model that does not confirm that it let go keeps its place in the budget.
- One model is loaded or unloaded at a time. Until that is done, new requests wait, also those for a model that is already loaded.
- Each lane has one request, and a limited number may wait.
- Permission is checked again at every request, for the loaded model and for the grant of whoever asks. After a revocation the model is unloaded and those who wait are refused. That happens at the next request, when somebody calls `recheck`, or at the latest when the model has been idle for its time.
- A time limit that a caller chose ends only that request, because the pool takes only gateways made with `shared`. At the limit of the profile the runtime itself counts as failed.
- When the requests of a grant are spent, the answers that were already paid for may finish. Whoever waits is refused, and the model is unloaded when the last one is back.
- **When a runtime fails, nothing else takes over.** It is not started again until there is a new grant. The same grant signed again does not count.

## Limits

- Nothing in the product calls this yet.
- The memory reserve of 20% and the age of 30 days are choices, not measurements.
- The budget counts the limit in the profile, which can be more than the model uses.

## Undo

Revert the commit. The gateway keeps `onFirstText`, which nothing else uses.
