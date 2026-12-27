# Native work under the product's agent (#244)

The product already has an agent with leases, limits, retries, cancelling and signed receipts (`native/agent`). This adds what that agent can start: four recipes that run a Rust program, `sceno-job`. **There is no second job system, and nothing here talks to a network.**

| Recipe | Runs on | Evidence in the receipt | Bundle |
| --- | --- | --- | --- |
| `native.light` | CPU | `cpu-reference` | CPU, GPU |
| `native.rays` | CPU | `cpu-reference` | GPU |
| `native.rays.simulated` | software Vulkan device | `simulated-gpu` | GPU |
| `native.rays.gpu` | hardware only | `unqualified-gpu-report` | GPU |

**`native.rays.gpu` has never run.** There is no GPU here. Without one it is refused, and it never falls back to the CPU.

## Who does what

| Part | Does |
| --- | --- |
| The agent | takes the lease and renews it, checks the digests of the input, sets the limits, kills the process group, uploads, retries, signs |
| `recipe.mjs` | accepts one parameter (`threads`, 1 to 64), starts `sceno-job`, checks the answer, writes the receipt |
| `sceno-job` | reads one file, computes, writes one file |

A job succeeds only if the program ended with 0, ran on the kind of device that was asked for, and gave a finite number wherever the question needs one. Its assignment has to ask for the result and the receipt, both. Everything else is a failure.

The receipt holds the digests of the program, the input and the output, the device and its driver, and the parameters. It holds no time, so a second attempt has the same digests as the first. Times and peak use are in the agent's own log.

## Input and output

JSON with rows of numbers, up to 64 MiB, in metres and candela. Points times lights is at most 4,194,304.

- Light: `points` [x, y, z], `normals` [x, y, z], `lights` [x, y, z, candela], `triangles` [nine numbers]. Out: `lux`, one row per point with one number per light.
- Rays: `rays` [origin, direction, end or null], `boxes` [low corner, high corner]. Out: `hits`, for each ray `[box, t]` or null.

## Build and test

Rust 1.97.0 and a product checkout at `fc301ba1` or later. The version this repository is pinned to has no bundle code yet.

```bash
gpu/worker/build.sh cpu /tmp/sceno-job-cpu
gpu/worker/build.sh gpu /tmp/sceno-job-gpu
cd <product>
SCENO_JOB_CPU=/tmp/sceno-job-cpu SCENO_JOB_GPU=/tmp/sceno-job-gpu node --import tsx --test <model>/gpu/worker/worker.test.mjs
node --import tsx <model>/gpu/worker/bundle.mjs /tmp/sceno-job-cpu cpu <revision> /tmp/worker-cpu.tar
```

The tests copy the product to a temporary folder, unpack the bundle into it, and run the product's own agent against the product's stand-in for the control plane. Seen on 27 December 2026, 10 of 10:

- A leased job runs, and its files, receipt and result name each other by digest. Expected light and hits are worked out by hand.
- Cancelled while computing: the program is gone, nothing is uploaded, no file is left.
- Taken from one node and given to the next: one result, with the digests of an undisturbed run.
- A broken download, a failed upload and a lost reply: one result.
- Bad input, a level or distance too large for a number, unknown parameters, a missing output, a wrong digest, time over and output too large: failures with a reason.
- A program that is silent, writes half a file, rows of the wrong length or null for a number, claims another device, or is killed after writing everything: failures.
- The service's own schema accepts a job for each recipe.
- Without a network, in the product's isolation: works.

Eight faults were put into the recipes one at a time. The tests found all eight. **A review then found more that they missed, now fixed:** a level that overflowed was written as `null` and reported as success, a job could succeed without its receipt, a GPU program could be packed with the crate list of the CPU one, and any local user could change the build through a settings file in `/tmp`.

`build.sh` refuses to run where Cargo's own settings would change the result, and ignores such settings from the environment.

## Bundles

[The record](evidence/worker-bundles.json) names each file by digest. The program came out the same, byte for byte, from two folders with two package caches **on this one machine**. Another machine has not been tried. It needs the same Rust version and the same C linker.

A bundle holds the program, the two recipe files and a list of its crates: 6 in the CPU bundle and 70 in the GPU bundle, besides `sceno-job` itself. The list comes from the source and its lock file. Nothing in the program proves it. It has no model weights, credentials or addresses. The licences are what the crates state. Nobody has reviewed them.

## Limits

- **The product does not list these recipes yet.** Someone has to add `recipes.mjs` to `native/agent/recipes.ts` and the folder to `native/cloud/bundle-pack.ts` there. This repository may not change the product.
- Not run against the real fleet service, on another machine, or in a cloud.
- The agent offers GPU work only where the kernel enforces limits. That was not tried here.
- `sceno-job` is started without a sandbox of its own. It relies on the agent's isolation, which the operator has to switch on.
- A killed build leaves `/tmp/sceno-job-build`, and the next build says so.

To take this back, delete `gpu/worker` and `native/crates/sceno-job`. The product is untouched.
