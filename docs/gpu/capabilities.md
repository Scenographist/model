# GPU capabilities (#216)

`native/crates/sceno-gpu` finds compute devices, says what they are, and runs bounded WGSL kernels on them. It uses `wgpu` and `naga` at the versions of the product's `scripts/backend-spike`, and takes over its rule that a software device never stands in for a real one. It does not copy the spike.

**No GPU has been used. Every device result below comes from a program on a CPU that behaves like a GPU. It shows whether the arithmetic is right, and nothing about speed.**

## Run it

Needs Rust 1.97.0. The device tests also need a Vulkan driver; on Ubuntu 24.04 the packages `libvulkan1` and `mesa-vulkan-drivers` bring a software one.

```bash
cd native/crates/sceno-gpu && cargo test --locked && cargo clippy --locked --all-targets -- -D warnings
```

```bash
cd native/crates/sceno-gpu && cargo test --locked --features device-tests
```

```bash
cd native/crates/sceno-gpu && cargo run --locked --release -- probe
```

Without `device-tests` nothing touches a device. With it, a missing device makes the tests fail. They are never skipped quietly.

## What the probe says

| Fact | Where it comes from |
| --- | --- |
| CPU model, threads, memory, AVX2, FMA, AVX-512 | the operating system and the processor |
| Adapters: name, type, driver, version, features, limits | the driver, through `wgpu` (Vulkan, and Metal on Apple systems) |
| Kind: `software`, `reported-hardware`, `unknown` | the reported type and the name rules of the product's `shared/device-class.ts` |
| Class: `software-vulkan`, `nvidia-gpu`, `apple-gpu`, `other-gpu`, `unknown` | the kind, then the maker by vendor number, name and backend. If they contradict each other, `unknown` |
| Budget of one job | 1 GiB here, less if a device limit is lower |
| Precision | measured: 4,096 pairs through add, subtract, multiply, divide and square root, compared bit by bit with this CPU |
| Status: `ready`, `inexact`, `failed` | whether that run worked |
| Device memory | `unavailable`: `wgpu` does not report it |
| CUDA | the same `nvidia-smi` query as the product's node agent. It lists devices only. No CUDA kernel exists |

`reported-hardware` is what the driver says. It is not proof of a GPU. A remote or shared adapter is `unknown`, because the device behind it is hidden. Whatever cannot be read is `unavailable` with its reason.

## Seen on 27 December 2026

The records for [llvmpipe](evidence/capabilities.json) and [SwiftShader](evidence/capabilities-swiftshader.json), from a container with an Intel Xeon at 2.10 GHz and 4 threads. It has no GPU, no CUDA and no Metal.

| | llvmpipe, Mesa 25.2.8 | SwiftShader, from Chromium |
| --- | --- | --- |
| Kind | software | software |
| Largest error of the five operations | 0 | 0 |
| Keeps numbers below the smallest normal f32 | yes | no |
| Invocations per workgroup | 1,024 | 256 |
| The product's twelve kernels, 27 cases, 7,550 scored records | 27 pass, two identical runs | 27 pass, two identical runs |
| The same, asked for on hardware | refused, `WRONG_DEVICE_KIND` | refused |

The kernel cases, shader and limits are read from a product checkout, and the product's own code judges them. Product commit `fc301ba1`:

```bash
cd <product> && node --import tsx <model>/gpu/product-kernels.mjs <sceno-gpu binary>
```

## What a job may do

| Case | Answer |
| --- | --- |
| No adapter | `NO_ADAPTER` |
| Only another kind of device | `WRONG_DEVICE_KIND`. Nothing takes its place. A caller asks for `software`, `hardware` (any maker), `nvidia` or `apple` |
| Empty buffer or one that is not whole words, no batches, a batch of zero | `BAD_INPUT` |
| Over a device limit, or over 1 GiB in one job, with each buffer counted twice because it is held twice | `OVER_LIMIT`, before anything reaches the device |
| The memory is not there | `OUT_OF_MEMORY` or `DEVICE_LOST`, and never an output. For a software device this is checked against the free memory of the machine first. **llvmpipe can end the whole process here**, so a worker needs a process of its own |
| Shader does not compile or does not fit | `INVALID_SHADER`, and the device still works |
| Device lost | `DEVICE_LOST`, also for every later job |
| Not finished at the deadline | `TIMED_OUT`. A submitted job that fails to finish polling in time also makes that device unavailable for reuse. |
| Cancelled | `CANCELLED`, at the next batch |

Every refusal means that there is no output. A batch that has started runs to its end, so callers keep batches short.

The ray query uses one deadline for input preparation, device execution, readback and f64 correction. The empty batch path checks cancellation, device loss and the deadline too. The device test induces a loss on the software adapter and verifies that the timed-out, cancelled and lost queries return no answer. A CPU unit test fixes the clock at the deadline during correction and before publication, so it can check both boundaries without estimating them from a previous run.

## Which device to use

`select.rs` moves a workload off the CPU only if the device reports hardware, every result equals the reference, and the time from call to result is at least 1.5 times shorter than the best CPU version. That includes upload and readback. Every CPU version there is has to be measured on the same workload. If one is missing, the work stays on the CPU, because beating a slow method shows nothing. The number was written before any measurement.

A result names the class of its device. Time is given by stage: preparing, uploading, handing over the batches, waiting for them, reading back.

## Dependencies

70 crates on Linux, 62 of them under MIT, Apache-2.0 or a choice between the two. The rest offer Zlib, BSD-2-Clause, ISC or Unlicense, alone or as a choice. `unicode-ident` adds Unicode-3.0 and is used only while building; the product has it as not yet on its approved list. These are the licences the crates state. Nobody has reviewed them for this repository.

The lock file has the versions of the product's spike, plus four crates that only Apple systems use.

## Limits

- Metal is compiled in and has never run. DirectX and OpenGL are left out.
- An adapter can report a false name or type. Only a run on known hardware can settle that.
- A device that hangs is noticed at the deadline. The program cannot stop the driver's work, so the worker process has to end.
- `cargo test` and the device lane are not in CI yet. That is #220.

To take this back, delete `native/crates/sceno-gpu`, `gpu/product-kernels.mjs` and `docs/gpu`. Nothing else uses them.
