# Hardware benchmarks

`src/bench/hardware/` plans benchmarks, reads four runtimes' output and writes receipts. The plan and receipt described here read the output of other tools and start nothing. [runtime-comparison.md](runtime-comparison.md) describes the driver that starts a runtime and measures it. No hardware has been measured. Issue #13. Whole tasks, with tokens, tool calls, cost and failures, are in [run-usage.md](run-usage.md).

## Try it

```bash
npm run --silent cli -- bench-hardware --offline --fixture
```

Without `--fixture` the command is refused with `LIVE_BENCHMARK_DISABLED` and shows only what the operating system reports about this machine.

## The plan

A plan is fixed before anything runs, and its digest is in the receipt. It names the exact runtime build, artifact, conversion and tokenizer for each subject, the host, the prompts and the pass thresholds. The matrix is 4,096, 16,384 and 32,768 input tokens at one and then two requests at once, with one output length, at least one warm-up and at least five repetitions. Rendering at the same time is not allowed.

## What each runtime can tell us

| Runtime | Input format | First token | Prefill | Decode | Memory |
| --- | --- | --- | --- | --- | --- |
| llama.cpp, one request | `llama-bench -o json` | No | Yes | Yes | No |
| llama.cpp, two requests | `timings` from llama-server responses | No | Yes, if no prompt cache was used | Yes | No |
| MLX-LM | `mlx_lm.benchmark` text | No | Yes | Yes | What MLX allocated |
| vLLM | `vllm bench serve` detailed result | Yes | No, includes queueing | Yes | No |
| Transformers | Our own closed form | Yes | No | Yes | If the harness records it |

"No" appears in a receipt as `unavailable` with the reason. It is never zero and never estimated. The formats were read from upstream source and documentation on 24 December 2026; the commits are listed in `adapters.ts`. No adapter has met output from a real run.

In every tool except llama-bench, and MLX-LM with two requests, the decode clock starts after the first token. The rate then counts one token fewer than the output has. MLX-LM times two requests as one batch, which gives one sample.

vLLM can reuse a cached prefix without saying so in its result. Use different prompts in each repetition or turn prefix caching off.

For llama-bench, the generation test must use `-d <context>`. Generating from an empty cache would overstate the rate.

## Memory

The estimate adds resident weights, KV cache, vision encoder, temporary buffers and other loads, then keeps 20% of the device free. If any part is unknown, the total is unknown: the known parts can rule a device out, never in. The full-attention KV formula does not apply to hybrid, sliding-window or latent attention, so those need figures declared for the exact file.

## Receipts

- Percentiles use the nearest rank. The 95th needs 20 samples.
- A counter that goes backwards was reset, and its growth is unavailable.
- A run is marked as slowing down when the last third decodes at under 85% of the first third's rate.
- Failed and untested cases stay in the receipt with their reason.
- A verdict uses only the plan's thresholds. It cannot be `pass` yet, because quality is scored elsewhere.
- Rates are compared with thresholds before any rounding.
- Each candidate is set beside the reference for the same model, context and load. The row says whether the runtime differs too.
- `evidence` is always `synthetic` and `decision` is always `none`. A measured kind needs an authorized run and its own review.

## Limits

- The machines named in issue #13 are listed with their capacity unavailable, because Apple and NVIDIA specification pages were not reachable from this session. The round sizes beside them are hypothetical.
- No tool reports the digest of the model it ran. Only llama-bench names its build, and that must match the plan.
- Out-of-memory, unsupported-operator and device-lost failures are recorded as the driver labels them. The harness detects timeouts, short output and failed requests itself.
- Rates for MLX come from printed values rounded to three decimals.
- Power and swap come from a driver's telemetry. No driver exists yet.
