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

The recipe claims its attempt directory once before starting the native process. The agent gives a retry a fresh directory. A repeated invocation in the same directory fails, even if the earlier process left an unknown outcome. The recipe rejects changed inputs and hits past the declared ray end. It hashes the exact validated bytes it writes, creates outputs exclusively, and removes any output it created if writing the pair fails. The agent still owns artifact acceptance, publication and retry.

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
SCENO_JOB_GPU=/tmp/sceno-job-gpu node --import tsx --test <model>/gpu/worker/fleet.test.mjs
node --import tsx <model>/gpu/worker/bundle.mjs /tmp/sceno-job-cpu cpu <revision> /tmp/worker-cpu.tar
```

`worker.test.mjs` copies the product to a temporary folder, unpacks the bundle into it, and runs the product's own agent against the product's stand-in for the control plane. Seen on 27 December 2026, 10 of 10:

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

### Against the real job service

`fleet.test.mjs` runs the same bundle against the product's own service (its Worker, database and storage in local emulation, no account), and breaks one thing at a time. Seen with the product at `fe546ba4`, 7 of 7. What counts is what the service accepted. On 28 December 2026 both tests were run again with product `main` at `5cdf6cce`: 10 of 10 and 7 of 7. That product also needs its `scripts` folder, which the test now copies.

| Asked for | What happens |
| --- | --- |
| Signed manifest | The service leases a job by the digest of its text, and the agent refuses another text. The node signs its receipt with Ed25519: job digest, program bundle, node, result and every file. Another job, bundle, file or attempt under the same signature is found. |
| Digests of program and input | The service takes results only from an approved bundle. The recipe's receipt names the program and the input by digest. |
| Host checks | Work for a GPU is not given to a node that only claims one |
| Memory and time | A program over the memory limit is stopped, and the attempt recorded as `memory`. Time and disk are in the first list. |
| Cancelled, lease over | The program is gone, no file is left, and a late answer from that node is refused |
| Tried again | Every request twice, or one of each kind lost after it arrived: one accepted result, and the same receipt from the recipe |
| Agent killed | In the product's isolation the native program ends too. The next node finishes the job. |
| Answer changed on its way | Refused. The next attempt delivers the right one. |

**The job itself carries no signature.** It is protected by its digest and by the connection to the service. A signature by whoever asks for the work would be a change to the product's contract.

**A job for a GPU waits when there is none.** Run directly, the recipe refuses it at once. In the service it stays `queued`, and nothing tells the person who asked. It is never done by the CPU instead. The product should refuse it, or say so, when no node could take it.

## Bundles

[The record](evidence/worker-bundles.json) names each file by digest. The program came out the same, byte for byte, from two folders with two package caches, and in a second cloud container, where another session built both and ran the 17 tests with them. It needs the same Rust version and the same C linker.

A bundle holds the program, the two recipe files and a list of its crates: 6 in the CPU bundle and 70 in the GPU bundle, besides `sceno-job` itself. The list comes from the source and its lock file. Nothing in the program proves it. It has no model weights, credentials or addresses. The licences are what the crates state. Nobody has reviewed them.

## Limits

- **The product does not list these recipes yet.** Someone has to add `recipes.mjs` to `native/agent/recipes.ts` and the folder to `native/cloud/bundle-pack.ts` there. This repository may not change the product.
- The job service was run in local emulation only. It has not run in a real cloud.
- The agent offers GPU work only where the kernel enforces limits. That was not tried here.
- `sceno-job` is started without a sandbox of its own. It relies on the agent's isolation, which the operator has to switch on.
- A killed build leaves `/tmp/sceno-job-build`, and the next build says so.

To take this back, delete `gpu/worker` and `native/crates/sceno-job`. The product is untouched.
